//! Writing a signature into a file as an addition at its end: what was there stays, byte for
//! byte, and after it come the objects that are new or changed, a table that says where they
//! are, and the way back to the table before (ISO 32000-1, section 7.5.6).
//!
//! The dictionary that carries the signature is written by hand, because two places in it have
//! to be known to the byte: the room that is kept for the signature, and the four numbers that
//! say which bytes of the file the signature covers - all of them but that room.

use std::collections::BTreeMap;
use std::io::Write;
use std::ops::Range;

use paperloom_core::crypt;
use paperloom_core::lopdf::xref::XrefType;
use paperloom_core::lopdf::{Dictionary, Document, EncryptionState, Object, ObjectId, StringFormat, Writer};
use paperloom_core::{EngineError, Env, Outcome};
use sha2::{Digest, Sha256};

use crate::field::Changes;

/// The four numbers of the range are written into room for numbers of ten digits.
const RANGE_ROOM: usize = "0 9999999999 9999999999 9999999999".len();

/// A file with a signature that is still to be put into the room kept for it.
pub struct Unsigned {
    bytes: Vec<u8>,
    /// Where the signature goes, from its opening bracket to after its closing one.
    room: Range<usize>,
}

fn failed(error: impl std::fmt::Display) -> EngineError {
    EngineError::internal(format!("signing: {error}"))
}

/// Encrypt the strings of an object that is added to a protected file, as that file encrypts
/// its strings. The vectors come from the engine's own source of random bytes.
fn encrypt(object: &mut Object, id: ObjectId, state: &EncryptionState, env: &mut Env) -> Outcome<()> {
    let filter = state.get_string_filter();
    let method = filter.method().to_vec();
    if method == b"Identity" || method == b"None" {
        return Ok(());
    }
    let key = filter.compute_key(state.file_encryption_key(), id).map_err(failed)?;
    fn walk(object: &mut Object, method: &[u8], key: &[u8], filter: &dyn paperloom_core::lopdf::encryption::crypt_filters::CryptFilter, env: &mut Env) -> Outcome<()> {
        match object {
            Object::String(bytes, _) => match method {
                b"AESV2" | b"AESV3" if matches!(key.len(), 16 | 32) => crypt::encrypt_string(bytes, key, env),
                b"V2" => *bytes = filter.encrypt(key, bytes).map_err(failed)?,
                _ => return Err(failed("the file is protected in a way that cannot be added to")),
            },
            Object::Array(items) => {
                for item in items.iter_mut() {
                    walk(item, method, key, filter, env)?;
                }
            }
            Object::Dictionary(dictionary) => {
                for (_, value) in dictionary.iter_mut() {
                    walk(value, method, key, filter, env)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    walk(object, &method, &key, &*filter, env)
}

/// Where each object of the addition starts.
type Places = BTreeMap<u32, (usize, u16)>;

/// The lines of a table of objects: runs of numbers that follow each other, each with its start and its count.
fn runs(places: &Places) -> Vec<(u32, Vec<(usize, u16)>)> {
    let mut runs: Vec<(u32, Vec<(usize, u16)>)> = Vec::new();
    for (&number, &place) in places {
        match runs.last_mut() {
            Some((start, members)) if *start + members.len() as u32 == number => members.push(place),
            _ => runs.push((number, vec![place])),
        }
    }
    runs
}

/// What an addition has to know of the file it is added to - and nothing more, so that the
/// document itself can be let go before the file grows.
pub struct Shape {
    /// How the file is protected, if it is.
    state: Option<EncryptionState>,
    /// What every table of the file names: its catalog, what it says of itself, and the first part of its identifier.
    root: Option<Object>,
    info: Option<Object>,
    identifier: Option<Object>,
    /// Where the newest table of objects of the file starts.
    previous: usize,
    /// That table is an object of the file (a stream) and not a table written out.
    as_stream: bool,
}

impl Shape {
    pub fn of(document: &Document) -> Outcome<Shape> {
        if document.xref_start == 0 {
            return Err(failed("the table of objects of the file was not found where the file says"));
        }
        let state = document.encryption_state.clone();
        if state.as_ref().is_some_and(|state| state.encrypt_object_id().is_none()) {
            return Err(failed("the protection of the file has no object of its own"));
        }
        let identifier = match document.trailer.get(b"ID") {
            Ok(Object::Array(parts)) => parts.first().cloned(),
            _ => None,
        };
        Ok(Shape {
            state,
            root: document.trailer.get(b"Root").ok().cloned(),
            info: document.trailer.get(b"Info").ok().cloned(),
            identifier,
            previous: document.xref_start,
            as_stream: matches!(document.reference_table.cross_reference_type, XrefType::CrossReferenceStream),
        })
    }
}

/// Write the changes after `base` - a file of this shape - and keep `room` bytes for the signature.
pub fn add(mut base: Vec<u8>, shape: &Shape, changes: Changes, room: usize, env: &mut Env) -> Outcome<Unsigned> {
    let state = shape.state.as_ref();
    let Changes { objects, signature, mut about, free, .. } = changes;
    // The addition is put together on its own and joined to the file at the end: the file then
    // grows once, by exactly what is added. Every place in it is counted from where it will stand.
    let starts_on_a_new_line = base.last() != Some(&b'\n');
    let start = base.len() + usize::from(starts_on_a_new_line);
    let mut tail: Vec<u8> = Vec::with_capacity(room * 2 + 4096);
    let out = &mut tail;

    let mut places = Places::new();
    let mut signature_room = None;
    let mut range_at = None;
    let mut numbers: Vec<ObjectId> = objects.keys().copied().collect();
    numbers.push(signature);
    numbers.sort();
    for id in numbers {
        places.insert(id.0, (start + out.len(), id.1));
        write!(out, "{} {} obj\n", id.0, id.1).map_err(failed)?;
        if id == signature {
            // What the dictionary says about the signature is encrypted like any text of the
            // file; the signature itself never is.
            let mut words = Object::Dictionary(std::mem::take(&mut about));
            if let Some(state) = state {
                encrypt(&mut words, id, state, env)?;
            }
            out.extend_from_slice(b"<<");
            for (key, value) in words.as_dict().map_err(failed)?.iter() {
                out.push(b'/');
                out.extend_from_slice(key);
                out.push(b' ');
                Writer::write_object(out, value).map_err(failed)?;
            }
            out.extend_from_slice(b"/ByteRange [");
            range_at = Some(out.len());
            out.extend(std::iter::repeat_n(b' ', RANGE_ROOM));
            out.extend_from_slice(b"]/Contents ");
            let opening = out.len();
            out.push(b'<');
            out.extend(std::iter::repeat_n(b'0', room * 2));
            out.push(b'>');
            signature_room = Some(opening..out.len());
            out.extend_from_slice(b">>");
        } else {
            let mut object = objects[&id].clone();
            if let Some(state) = state {
                encrypt(&mut object, id, state, env)?;
            }
            Writer::write_object(out, &object).map_err(failed)?;
        }
        out.extend_from_slice(b"\nendobj\n");
    }

    // What every table of the file says: where the catalog is, and how the file is protected.
    let mut trailer = Dictionary::new();
    if let Some(root) = &shape.root {
        trailer.set("Root", root.clone());
    }
    if let Some(info) = &shape.info {
        trailer.set("Info", info.clone());
    }
    if let Some(first) = &shape.identifier {
        // The first part names the document and stays; the second names this state of it.
        let second: [u8; 16] = env.random_bytes();
        trailer.set("ID", vec![first.clone(), Object::String(second.to_vec(), StringFormat::Hexadecimal)]);
    }
    if let Some(protection) = state.and_then(EncryptionState::encrypt_object_id) {
        trailer.set("Encrypt", protection);
    }
    trailer.set("Prev", shape.previous as i64);

    let table = start + out.len();
    if shape.as_stream {
        // The table is an object itself, and lists itself.
        places.insert(free, (table, 0));
        let mut index = Vec::new();
        let mut lines = Vec::new();
        for (first, members) in runs(&places) {
            index.push(Object::Integer(i64::from(first)));
            index.push(Object::Integer(members.len() as i64));
            for (place, generation) in members {
                let place = u32::try_from(place).map_err(|_| failed("the file is too large for its table of objects"))?;
                lines.push(1);
                lines.extend_from_slice(&place.to_be_bytes());
                lines.extend_from_slice(&generation.to_be_bytes());
            }
        }
        trailer.set("Type", "XRef");
        trailer.set("Size", i64::from(free) + 1);
        trailer.set("W", vec![1.into(), 4.into(), 2.into()]);
        trailer.set("Index", index);
        trailer.set("Length", lines.len() as i64);
        write!(out, "{free} 0 obj\n").map_err(failed)?;
        Writer::write_object(out, &Object::Dictionary(trailer)).map_err(failed)?;
        out.extend_from_slice(b"\nstream\n");
        out.extend_from_slice(&lines);
        out.extend_from_slice(b"\nendstream\nendobj\n");
    } else {
        out.extend_from_slice(b"xref\n");
        for (first, members) in runs(&places) {
            write!(out, "{first} {}\n", members.len()).map_err(failed)?;
            for (place, generation) in members {
                write!(out, "{place:010} {generation:05} n \n").map_err(failed)?;
            }
        }
        trailer.set("Size", i64::from(free));
        out.extend_from_slice(b"trailer\n");
        Writer::write_object(out, &Object::Dictionary(trailer)).map_err(failed)?;
        out.push(b'\n');
    }
    write!(out, "startxref\n{table}\n%%EOF\n").map_err(failed)?;

    // Now the length of the file is known, and with it what the signature covers: everything
    // before the room that was kept, and everything after it.
    let room = signature_room.ok_or_else(|| failed("no room was kept for the signature"))?;
    let range_at = range_at.ok_or_else(|| failed("the range of the signature has no place"))?;
    let whole = start + tail.len();
    let room = start + room.start..start + room.end;
    let range = format!("0 {} {} {}", room.start, room.end, whole - room.end);
    if range.len() > RANGE_ROOM {
        return Err(failed("the file is too large to be signed"));
    }
    tail[range_at..range_at + range.len()].copy_from_slice(range.as_bytes());

    base.reserve_exact(tail.len() + 1);
    if starts_on_a_new_line {
        base.push(b'\n');
    }
    base.extend_from_slice(&tail);
    Ok(Unsigned { bytes: base, room })
}

impl Unsigned {
    /// The SHA-256 digest of what the signature covers.
    pub fn digest(&self) -> [u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(&self.bytes[..self.room.start]);
        hasher.update(&self.bytes[self.room.end..]);
        hasher.finalize().into()
    }

    /// How many bytes of signature there is room for.
    pub fn room(&self) -> usize {
        (self.room.len() - 2) / 2
    }

    /// Put the signature into its room. The file is complete then.
    pub fn sign(mut self, signature: &[u8]) -> Outcome<Vec<u8>> {
        if signature.len() > self.room() {
            return Err(failed("the signature is larger than the room kept for it"));
        }
        const DIGITS: &[u8; 16] = b"0123456789ABCDEF";
        let mut at = self.room.start + 1;
        for byte in signature {
            self.bytes[at] = DIGITS[(byte >> 4) as usize];
            self.bytes[at + 1] = DIGITS[(byte & 15) as usize];
            at += 2;
        }
        Ok(self.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_that_follow_each_other_share_a_line_of_the_table() {
        let places: Places = [(1, (10, 0)), (4, (40, 0)), (5, (50, 0)), (6, (60, 1)), (9, (90, 0))].into_iter().collect();
        let found = runs(&places);
        assert_eq!(found.iter().map(|(start, members)| (*start, members.len())).collect::<Vec<_>>(), vec![(1, 1), (4, 3), (9, 1)]);
        assert_eq!(found[1].1, vec![(40, 0), (50, 0), (60, 1)]);
    }
}
