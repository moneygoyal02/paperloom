//! What a job keeps from one file to the next: the name and the facts of every result, the notes
//! for the visitor, and what a tool wants to say at the end.
//!
//! All of it lives in one list of bytes that is made when the job starts, instead of in a string
//! here and a vector there. That is not for speed. A WebAssembly memory only grows, and a tool
//! that works on one file at a time promises to need no more than its largest file does. A small
//! string that is made while a file is in memory lies just behind that file. When the file is let
//! go, the string stays where it is - an island in the middle of what is free - and after a few
//! files of different sizes no free stretch is long enough for the next large file, although far
//! more than enough is free in all. Eight files of 8 to 32 MB once took 104 MB that way, where the
//! largest one alone takes 68 MB.
//!
//! So nothing that outlives a file is made while a file is in memory: it is written into this
//! list, which already has room for it. The list only gets more room when nothing else is held
//! (`make_room`), and then it sits in front of everything that follows.
//!
//! `cargo test -p paperloom-core --features trace-alloc --test keeps_nothing` checks that a job
//! holds exactly the same blocks after its tenth file as after its first.

use crate::value::Value;

/// Room that is there before every file: more than one file can leave behind.
const ROOM: usize = 4096;
/// What a result usually needs: its name and a few facts.
const USUAL_RECORD: usize = 192;

/// What a record is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A result that was written: its name, its size and the facts about it.
    Output = 1,
    /// Something the visitor should know about the result.
    Note = 2,
    /// The name of a file that was repaired while it was read.
    Repaired = 3,
    /// A text a tool wants back when the job ends.
    Remembered = 4,
}

pub struct Kept {
    bytes: Vec<u8>,
}

impl Kept {
    /// A list with room for the records of `expected` results.
    pub fn new(expected: usize) -> Self {
        Self { bytes: Vec::with_capacity(ROOM + expected.min(10_000) * USUAL_RECORD) }
    }

    /// Make sure that the next file can leave its records without the list having to move. To be
    /// called when nothing else of a file is held any more.
    pub fn make_room(&mut self) {
        if self.bytes.capacity() - self.bytes.len() < ROOM {
            self.bytes.reserve(ROOM.max(self.bytes.len()));
        }
    }

    /// Add a record; `write` puts its content.
    pub fn put(&mut self, kind: Kind, write: impl FnOnce(&mut Vec<u8>)) {
        self.bytes.push(kind as u8);
        let length_at = self.bytes.len();
        self.bytes.extend_from_slice(&[0; 4]);
        write(&mut self.bytes);
        let length = (self.bytes.len() - length_at - 4) as u32;
        self.bytes[length_at..length_at + 4].copy_from_slice(&length.to_le_bytes());
    }

    pub fn put_text(&mut self, kind: Kind, text: &str) {
        self.put(kind, |bytes| put_text(bytes, text));
    }

    /// The content of every record of one kind, in the order they were added.
    pub fn each(&self, kind: Kind) -> impl Iterator<Item = &[u8]> {
        let mut rest: &[u8] = &self.bytes;
        std::iter::from_fn(move || {
            while rest.len() >= 5 {
                let found = rest[0];
                let length = u32::from_le_bytes([rest[1], rest[2], rest[3], rest[4]]) as usize;
                let content = rest.get(5..5 + length)?;
                rest = &rest[5 + length..];
                if found == kind as u8 {
                    return Some(content);
                }
            }
            None
        })
    }

    /// The texts of every record of a kind that holds one text.
    pub fn texts(&self, kind: Kind) -> impl Iterator<Item = &str> {
        self.each(kind).map(|mut content| take_text(&mut content))
    }

    pub fn count(&self, kind: Kind) -> usize {
        self.each(kind).count()
    }
}

// --------------------------------------------------------------------------- what a record is made of

pub fn put_number(bytes: &mut Vec<u8>, number: u64) {
    bytes.extend_from_slice(&number.to_le_bytes());
}

pub fn take_number(content: &mut &[u8]) -> u64 {
    let Some((head, rest)) = content.split_first_chunk::<8>() else {
        *content = &[];
        return 0;
    };
    *content = rest;
    u64::from_le_bytes(*head)
}

pub fn put_text(bytes: &mut Vec<u8>, text: &str) {
    bytes.extend_from_slice(&(text.len() as u32).to_le_bytes());
    bytes.extend_from_slice(text.as_bytes());
}

pub fn take_text<'a>(content: &mut &'a [u8]) -> &'a str {
    let whole: &'a [u8] = *content;
    let Some((head, rest)) = whole.split_first_chunk::<4>() else {
        *content = &[];
        return "";
    };
    let length = (u32::from_le_bytes(*head) as usize).min(rest.len());
    let (text, rest) = rest.split_at(length);
    *content = rest;
    std::str::from_utf8(text).unwrap_or("")
}

pub fn put_value(bytes: &mut Vec<u8>, value: &Value) {
    match value {
        Value::Null => bytes.push(0),
        Value::Bool(false) => bytes.push(1),
        Value::Bool(true) => bytes.push(2),
        Value::Int(number) => {
            bytes.push(3);
            bytes.extend_from_slice(&number.to_le_bytes());
        }
        Value::Float(number) => {
            bytes.push(4);
            bytes.extend_from_slice(&number.to_le_bytes());
        }
        Value::Text(text) => {
            bytes.push(5);
            put_text(bytes, text);
        }
        Value::List(items) => {
            bytes.push(6);
            bytes.extend_from_slice(&(items.len() as u32).to_le_bytes());
            for item in items {
                put_value(bytes, item);
            }
        }
        Value::Map(entries) => {
            bytes.push(7);
            put_entries(bytes, entries);
        }
    }
}

pub fn take_value(content: &mut &[u8]) -> Value {
    let Some((&kind, rest)) = content.split_first() else { return Value::Null };
    *content = rest;
    match kind {
        1 => Value::Bool(false),
        2 => Value::Bool(true),
        3 => Value::Int(take_number(content) as i64),
        4 => Value::Float(f64::from_bits(take_number(content))),
        5 => Value::Text(take_text(content).to_string()),
        6 => Value::List((0..take_count(content)).map(|_| take_value(content)).collect()),
        7 => Value::Map(take_entries(content)),
        _ => Value::Null,
    }
}

fn take_count(content: &mut &[u8]) -> usize {
    let Some((head, rest)) = content.split_first_chunk::<4>() else {
        *content = &[];
        return 0;
    };
    *content = rest;
    // Never more entries than there are bytes left: a damaged record must not ask for memory.
    (u32::from_le_bytes(*head) as usize).min(rest.len())
}

/// Named values, in their order.
pub fn put_entries(bytes: &mut Vec<u8>, entries: &[(String, Value)]) {
    bytes.extend_from_slice(&(entries.len() as u32).to_le_bytes());
    for (name, value) in entries {
        put_text(bytes, name);
        put_value(bytes, value);
    }
}

pub fn take_entries(content: &mut &[u8]) -> Vec<(String, Value)> {
    (0..take_count(content)).map(|_| (take_text(content).to_string(), take_value(content))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_goes_in_comes_out() {
        let facts = vec![
            ("pages".to_string(), Value::Int(-5)),
            ("label".to_string(), Value::Text("Résumé – 履歴書".to_string())),
            ("share".to_string(), Value::Float(0.25)),
            ("flags".to_string(), Value::List(vec![Value::Bool(true), Value::Bool(false), Value::Null])),
            ("inner".to_string(), Value::Map(vec![("empty".to_string(), Value::List(Vec::new()))])),
        ];
        let mut kept = Kept::new(2);
        kept.put_text(Kind::Note, "first note");
        kept.put(Kind::Output, |bytes| {
            put_text(bytes, "report.pdf");
            put_number(bytes, 123_456_789_012);
            put_entries(bytes, &facts);
        });
        kept.put_text(Kind::Note, "");
        kept.put_text(Kind::Repaired, "broken.pdf");

        assert_eq!(kept.texts(Kind::Note).collect::<Vec<_>>(), ["first note", ""]);
        assert_eq!(kept.texts(Kind::Repaired).collect::<Vec<_>>(), ["broken.pdf"]);
        assert_eq!(kept.count(Kind::Remembered), 0);
        let mut output = kept.each(Kind::Output).next().unwrap();
        assert_eq!(take_text(&mut output), "report.pdf");
        assert_eq!(take_number(&mut output), 123_456_789_012);
        assert_eq!(take_entries(&mut output), facts);
        assert!(output.is_empty());
    }

    #[test]
    fn records_do_not_move_the_list_while_there_is_room() {
        let mut kept = Kept::new(4);
        let before = kept.bytes.as_ptr();
        for index in 0..4 {
            kept.put_text(Kind::Note, &format!("note {index} {}", "x".repeat(150)));
        }
        assert_eq!(kept.bytes.as_ptr(), before, "the list was made with room for four records");
        kept.make_room();
        assert!(kept.bytes.capacity() - kept.bytes.len() >= ROOM);
    }

    #[test]
    fn a_cut_record_gives_nothing_instead_of_stopping() {
        let mut cut: &[u8] = &[5, 200, 0, 0, 0, b'a'];
        assert_eq!(take_value(&mut cut), Value::Text("a".to_string()));
        let mut empty: &[u8] = &[];
        assert_eq!(take_value(&mut empty), Value::Null);
        assert_eq!(take_text(&mut empty), "");
        assert_eq!(take_number(&mut empty), 0);
        let mut greedy: &[u8] = &[6, 255, 255, 255, 255];
        assert_eq!(take_value(&mut greedy), Value::List(Vec::new()));
    }
}
