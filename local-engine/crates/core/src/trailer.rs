//! A protected file whose protection is described inside its trailer.
//!
//! A PDF says how it is protected in a dictionary that its trailer names with `/Encrypt`. Most
//! programs write that dictionary as an object of its own and let the trailer point at it
//! (`/Encrypt 22 0 R`). MuPDF - and with it everything built on MuPDF - writes it into the trailer
//! itself (`/Encrypt << ... >>`). Both are allowed. The PDF library used here only reads the
//! first form: a file of the second kind looked empty without a password and refused the right
//! password with one.
//!
//! So such a file is brought into the first form before it is read, without moving a byte of it:
//!
//! - where the trailer holds the dictionary, a reference is written in its place, filled up with
//!   spaces to the same length, so that every position in the file stays what it was;
//! - the dictionary is added at the end as a new object, with a cross-reference section and a
//!   trailer that lead to it - an addition of the kind every PDF reader knows as an update.
//!
//! The file itself is not changed for anybody: this happens to the copy in the engine's memory.

use std::ops::Range;

/// Sections of the cross-reference chain that are followed at most.
const SECTIONS: usize = 64;
/// How deep dictionaries and arrays may be nested in what is read here.
const DEPTH: usize = 24;

fn is_space(byte: u8) -> bool {
    matches!(byte, 0 | 9 | 10 | 12 | 13 | 32)
}

fn is_delimiter(byte: u8) -> bool {
    matches!(byte, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

/// The first position at or after `at` that is neither white space nor inside a comment.
fn skip_space(bytes: &[u8], mut at: usize) -> usize {
    while let Some(&byte) = bytes.get(at) {
        if is_space(byte) {
            at += 1;
        } else if byte == b'%' {
            while bytes.get(at).is_some_and(|&byte| byte != b'\n' && byte != b'\r') {
                at += 1;
            }
        } else {
            break;
        }
    }
    at
}

/// Where the word that starts at `at` ends: a number, a keyword, or a name after its slash.
fn word_end(bytes: &[u8], mut at: usize) -> usize {
    while bytes.get(at).is_some_and(|&byte| !is_space(byte) && !is_delimiter(byte)) {
        at += 1;
    }
    at
}

/// The whole number that starts at `at`, and where it ends.
fn number(bytes: &[u8], at: usize) -> Option<(u64, usize)> {
    let end = word_end(bytes, at);
    let digits = bytes.get(at..end)?;
    if digits.is_empty() || digits.len() > 15 || !digits.iter().all(u8::is_ascii_digit) {
        return None;
    }
    Some((digits.iter().fold(0u64, |value, digit| value * 10 + u64::from(digit - b'0')), end))
}

/// Where the object that starts at `at` ends. A reference (`12 0 R`) is one object.
fn object_end(bytes: &[u8], at: usize, depth: usize) -> Option<usize> {
    if depth > DEPTH {
        return None;
    }
    match *bytes.get(at)? {
        b'<' if bytes.get(at + 1) == Some(&b'<') => {
            let mut at = at + 2;
            loop {
                at = skip_space(bytes, at);
                if bytes.get(at..at + 2)? == b">>" {
                    return Some(at + 2);
                }
                // A name, then its value.
                if bytes[at] != b'/' {
                    return None;
                }
                at = skip_space(bytes, word_end(bytes, at + 1));
                at = object_end(bytes, at, depth + 1)?;
            }
        }
        b'<' => bytes[at..].iter().position(|&byte| byte == b'>').map(|length| at + length + 1),
        b'(' => {
            let mut open = 1;
            let mut at = at + 1;
            while open > 0 {
                match *bytes.get(at)? {
                    b'\\' => at += 1,
                    b'(' => open += 1,
                    b')' => open -= 1,
                    _ => {}
                }
                at += 1;
            }
            Some(at)
        }
        b'[' => {
            let mut at = at + 1;
            loop {
                at = skip_space(bytes, at);
                if *bytes.get(at)? == b']' {
                    return Some(at + 1);
                }
                at = object_end(bytes, at, depth + 1)?;
            }
        }
        b'/' => Some(word_end(bytes, at + 1)),
        b')' | b'>' | b']' | b'{' | b'}' => None,
        _ => {
            let end = word_end(bytes, at);
            if end == at {
                return None;
            }
            // Two whole numbers and an R are a reference.
            if number(bytes, at).is_some() {
                let second = skip_space(bytes, end);
                if let Some((_, after)) = number(bytes, second) {
                    let letter = skip_space(bytes, after);
                    if bytes.get(letter) == Some(&b'R') && bytes.get(letter + 1).is_none_or(|&byte| is_space(byte) || is_delimiter(byte)) {
                        return Some(letter + 1);
                    }
                }
            }
            Some(end)
        }
    }
}

/// The entries of the dictionary that starts at `at`: the name of each without its slash, and
/// where its value stands.
fn dictionary(bytes: &[u8], at: usize) -> Option<Vec<(&[u8], Range<usize>)>> {
    if bytes.get(at..at + 2)? != b"<<" {
        return None;
    }
    let mut entries = Vec::new();
    let mut at = at + 2;
    loop {
        at = skip_space(bytes, at);
        if bytes.get(at..at + 2)? == b">>" {
            return Some(entries);
        }
        if bytes[at] != b'/' {
            return None;
        }
        let name_end = word_end(bytes, at + 1);
        let value = skip_space(bytes, name_end);
        let value_end = object_end(bytes, value, 1)?;
        entries.push((&bytes[at + 1..name_end], value..value_end));
        at = value_end;
    }
}

fn find(bytes: &[u8], word: &[u8], from: usize) -> Option<usize> {
    bytes.get(from..)?.windows(word.len()).position(|window| window == word).map(|position| from + position)
}

fn find_last(bytes: &[u8], word: &[u8]) -> Option<usize> {
    bytes.windows(word.len()).rposition(|window| window == word)
}

/// The position the file names as the start of its newest cross-reference section.
fn start_of_chain(bytes: &[u8]) -> Option<usize> {
    let tail = bytes.len().saturating_sub(4096);
    let keyword = tail + find_last(&bytes[tail..], b"startxref")?;
    number(bytes, skip_space(bytes, keyword + 9)).map(|(position, _)| position as usize)
}

/// Where the dictionary of the cross-reference section at `position` starts: after the keyword
/// `trailer` of a table, or at the beginning of an object that is a cross-reference stream.
fn section_dictionary(bytes: &[u8], position: usize) -> Option<usize> {
    let at = skip_space(bytes, position);
    if bytes.get(at..at + 4)? == b"xref" {
        return Some(skip_space(bytes, find(bytes, b"trailer", at)? + 7));
    }
    let (_, after) = number(bytes, at)?;
    let (_, after) = number(bytes, skip_space(bytes, after))?;
    let keyword = skip_space(bytes, after);
    (bytes.get(keyword..keyword + 3)? == b"obj").then(|| skip_space(bytes, keyword + 3))
}

/// What has to be done to a file that keeps its protection inside its trailer.
struct Plan {
    /// Where such dictionaries stand, newest section first.
    places: Vec<Range<usize>>,
    /// The number the new object gets: the first one the file does not use.
    object: u64,
    /// Where the newest cross-reference section starts.
    previous: usize,
    /// The entries the new trailer repeats, as they stand in the file: /Root, /Info and /ID.
    kept: Vec<(&'static str, Range<usize>)>,
}

fn plan(bytes: &[u8]) -> Option<Plan> {
    let previous = start_of_chain(bytes)?;
    let mut places = Vec::new();
    let mut size = None;
    let mut kept: Vec<(&'static str, Range<usize>)> = Vec::new();
    let mut visited: Vec<usize> = Vec::new();
    let mut position = previous;
    while visited.len() < SECTIONS && !visited.contains(&position) {
        visited.push(position);
        let Some(entries) = section_dictionary(bytes, position).and_then(|at| dictionary(bytes, at)) else { break };
        let mut earlier = None;
        for (name, value) in entries {
            match name {
                b"Encrypt" if bytes[value.clone()].starts_with(b"<<") => places.push(value),
                b"Size" if size.is_none() => size = number(bytes, value.start).map(|(count, _)| count),
                b"Prev" => earlier = number(bytes, value.start).map(|(position, _)| position as usize),
                // The newest section that has an entry decides.
                b"Root" | b"Info" | b"ID" => {
                    let name = if name == b"Root" { "Root" } else if name == b"Info" { "Info" } else { "ID" };
                    if !kept.iter().any(|(known, _)| *known == name) {
                        kept.push((name, value));
                    }
                }
                _ => {}
            }
        }
        match earlier {
            Some(earlier) => position = earlier,
            None => break,
        }
    }
    if places.is_empty() || !kept.iter().any(|(name, _)| *name == "Root") {
        return None;
    }
    Some(Plan { places, object: size?, previous, kept })
}

/// True for a file that describes its protection inside its trailer.
pub fn keeps_protection_in_trailer(bytes: &[u8]) -> bool {
    plan(bytes).is_some()
}

/// Bring a file that describes its protection inside its trailer into the form with an object of
/// its own (see the top of this file). Nothing happens to any other file. Answers whether the
/// file was such a file.
pub fn give_protection_an_object(bytes: &mut Vec<u8>) -> bool {
    let Some(plan) = plan(bytes) else { return false };
    let reference = format!(" {} 0 R", plan.object).into_bytes();
    if plan.places.iter().any(|place| place.len() < reference.len()) {
        return false;
    }
    // What is added is put together first, from the file as it still is.
    let entries = bytes[plan.places[0].clone()].to_vec();
    let mut trailer = format!("<</Size {}/Prev {}", plan.object + 1, plan.previous).into_bytes();
    for (name, value) in &plan.kept {
        trailer.extend_from_slice(format!("/{name} ").as_bytes());
        trailer.extend_from_slice(&bytes[value.clone()]);
    }
    trailer.extend_from_slice(format!("/Encrypt{}>>", String::from_utf8_lossy(&reference)).as_bytes());

    for place in &plan.places {
        let (head, rest) = bytes[place.clone()].split_at_mut(reference.len());
        head.copy_from_slice(&reference);
        rest.fill(b' ');
    }
    bytes.push(b'\n');
    let object_at = bytes.len();
    bytes.extend_from_slice(format!("{} 0 obj\n", plan.object).as_bytes());
    bytes.extend_from_slice(&entries);
    bytes.extend_from_slice(b"\nendobj\n");
    let section_at = bytes.len();
    bytes.extend_from_slice(format!("xref\n{} 1\n{object_at:010} 00000 n \ntrailer\n", plan.object).as_bytes());
    bytes.extend_from_slice(&trailer);
    bytes.extend_from_slice(format!("\nstartxref\n{section_at}\n%%EOF\n").as_bytes());
    true
}

/// How many bytes `give_protection_an_object` adds at most to a usual file: whoever makes room
/// for a file can make room for this too, and the file then never has to move.
pub const ROOM_FOR_PROTECTION: usize = 2048;

#[cfg(test)]
mod tests {
    use super::*;

    /// A small file as MuPDF writes it: the protection inside the trailer.
    fn inside_trailer(entries: &str) -> Vec<u8> {
        let mut file = b"%PDF-1.7\n".to_vec();
        let first = file.len();
        file.extend_from_slice(b"1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n");
        let second = file.len();
        file.extend_from_slice(b"2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\n");
        let table = file.len();
        file.extend_from_slice(format!("xref\n0 3\n0000000000 65535 f \n{first:010} 00000 n \n{second:010} 00000 n \n").as_bytes());
        file.extend_from_slice(format!("trailer\n<</Size 3/Root 1 0 R/ID[<AB><CD>]/Encrypt{entries}>>\nstartxref\n{table}\n%%EOF\n").as_bytes());
        file
    }

    const ENTRIES: &str = "<</Filter/Standard/R 6/V 5/Length 256/P -4/EncryptMetadata true/StmF/StdCF/StrF/StdCF/CF<</StdCF<</AuthEvent/DocOpen/CFM/AESV3/Length 32>>>>/O<0A0B>/U<0C0D>/OE<0E>/UE<0F>/Perms<1011>>>";

    #[test]
    fn finds_its_way_in_the_syntax() {
        let text = b"<< /A 1 /B 12 0 R /C [1 2 (a \\) b) <</D /E>> <AB>] /F (x(y)z) /G<</H null>>/I true >> rest";
        let entries = dictionary(text, 0).unwrap();
        let read = |name: &[u8]| entries.iter().find(|(known, _)| *known == name).map(|(_, value)| std::str::from_utf8(&text[value.clone()]).unwrap());
        assert_eq!(read(b"A"), Some("1"));
        assert_eq!(read(b"B"), Some("12 0 R"));
        assert_eq!(read(b"C"), Some("[1 2 (a \\) b) <</D /E>> <AB>]"));
        assert_eq!(read(b"F"), Some("(x(y)z)"));
        assert_eq!(read(b"G"), Some("<</H null>>"));
        assert_eq!(read(b"I"), Some("true"));
        // Two numbers that are not followed by an R are two numbers.
        assert_eq!(object_end(b"12 0 obj", 0, 0), Some(2));
        assert_eq!(object_end(b"12 0 R", 0, 0), Some(6));
        assert_eq!(object_end(b"12 0 Rx", 0, 0), Some(2));
        // What is cut off or not closed gives nothing instead of reading on.
        assert_eq!(dictionary(b"<< /A (never closed", 0), None);
        assert_eq!(dictionary(b"<< /A << /B 1 >>", 0), None);
        assert_eq!(object_end(&[b'['; 4000], 0, 0), None);
    }

    #[test]
    fn a_file_with_its_protection_in_an_object_is_left_alone() {
        let mut file = inside_trailer(" 9 0 R");
        let before = file.clone();
        assert!(!keeps_protection_in_trailer(&file));
        assert!(!give_protection_an_object(&mut file));
        assert_eq!(file, before);
        let mut plain = b"%PDF-1.4\nnothing of use\nstartxref\n7\n%%EOF".to_vec();
        assert!(!give_protection_an_object(&mut plain));
        let mut empty = Vec::new();
        assert!(!give_protection_an_object(&mut empty));
    }

    #[test]
    fn the_protection_gets_an_object_and_nothing_moves() {
        let original = inside_trailer(ENTRIES);
        let mut file = original.clone();
        assert!(keeps_protection_in_trailer(&file));
        assert!(give_protection_an_object(&mut file));
        assert!(file.len() - original.len() < ROOM_FOR_PROTECTION);

        // Up to its old end the file has its old length, and differs only where the dictionary stood.
        let place = find(&original, b"/Encrypt<<", 0).unwrap() + 8;
        assert_eq!(file[..place], original[..place]);
        assert!(file[place..].starts_with(b" 3 0 R "));
        let after = place + ENTRIES.len();
        assert!(file[place + 7..after].iter().all(|&byte| byte == b' '));
        assert_eq!(file[after..original.len()], original[after..]);

        // The addition: the dictionary as object 3, and a section that leads to it and back.
        let added = String::from_utf8_lossy(&file[original.len()..]).to_string();
        let old_table = find(&original, b"xref", 0).unwrap();
        assert!(added.starts_with(&format!("\n3 0 obj\n{ENTRIES}\nendobj\nxref\n3 1\n{:010} 00000 n \ntrailer\n", original.len() + 1)), "{added}");
        assert!(added.contains(&format!("<</Size 4/Prev {old_table}/Root 1 0 R/ID [<AB><CD>]/Encrypt 3 0 R>>")), "{added}");
        let section = original.len() + added.find("xref\n3 1").unwrap();
        assert!(added.ends_with(&format!("startxref\n{section}\n%%EOF\n")));

        // Done once, it is not done again.
        let once = file.clone();
        assert!(!give_protection_an_object(&mut file));
        assert_eq!(file, once);
    }

    #[test]
    fn the_library_reads_the_file_afterwards() {
        let mut file = inside_trailer(ENTRIES);
        // Before: the library sees a file without anything in it.
        assert_eq!(lopdf::Document::load_mem(&file).map(|document| document.is_encrypted()).ok(), Some(false));
        assert!(give_protection_an_object(&mut file));
        let document = lopdf::Document::load_mem(&file).unwrap();
        assert!(document.is_encrypted(), "the library now knows that the file is protected");
        assert_eq!(document.trailer.get(b"Encrypt").and_then(lopdf::Object::as_reference).ok(), Some((3, 0)));
    }
}
