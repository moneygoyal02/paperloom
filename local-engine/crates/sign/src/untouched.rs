//! The file as it came, where the engine reads it through a changed copy.
//!
//! A file that MuPDF protected says how it is protected inside its trailer, which the PDF
//! library cannot read. Before the engine reads such a file, the trailer of its own copy is made
//! to point at an object instead, and that object is added at the end
//! (`paperloom_core::trailer`): not a byte moves, but the bytes of the trailer are not the
//! file's any more. For every other tool that is of no consequence - they write the file anew.
//! A signature that is added to the file as it came is another matter: what was there has to
//! stay byte for byte, and a signature the file already carries covers that trailer.
//!
//! So the change is taken back here: the trailer gets its words again. The object that was
//! added stays where it is, as an addition of its own, and what the signature adds comes after
//! it and points at it - the file is then the one that came, followed by two additions.

use paperloom_core::trailer::{give_protection_an_object, keeps_protection_in_trailer};

/// What was found out about a copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Copy {
    /// The copy is the file: nothing was changed in it.
    AsItCame,
    /// The trailer was changed, and has its words again.
    Restored,
    /// The trailer was changed, and what it said cannot be put back with certainty.
    Changed,
}

fn find(bytes: &[u8], word: &[u8], from: usize) -> Option<usize> {
    bytes.get(from..)?.windows(word.len()).position(|window| window == word).map(|position| from + position)
}

fn number_at(bytes: &[u8], at: usize) -> Option<(usize, usize)> {
    let digits = bytes.get(at..)?.iter().take_while(|byte| byte.is_ascii_digit()).count();
    if digits == 0 || digits > 15 {
        return None;
    }
    std::str::from_utf8(&bytes[at..at + digits]).ok()?.parse().ok().map(|number| (number, at + digits))
}

/// Where the addition of the engine starts in a copy that has one, and the words of the
/// protection it carries: `(length of the file as it came, where the words stand)`.
fn addition(bytes: &[u8], object: u32) -> Option<(usize, std::ops::Range<usize>)> {
    // The copy ends with: startxref, the place of the last section, and the end mark.
    let tail = bytes.len().saturating_sub(64);
    let keyword = tail + bytes[tail..].windows(9).rposition(|window| window == b"startxref")?;
    let (section, after) = number_at(bytes, keyword + 10)?;
    if bytes.get(after..)? != b"\n%%EOF\n" {
        return None;
    }
    // That section lists one object - the one the protection was given - and says where it is.
    let head = format!("xref\n{object} 1\n");
    if !bytes.get(section..)?.starts_with(head.as_bytes()) {
        return None;
    }
    let (object_at, after) = number_at(bytes, section + head.len())?;
    if !bytes.get(after..)?.starts_with(b" 00000 n \ntrailer\n") {
        return None;
    }
    let opening = format!("{object} 0 obj\n");
    if !bytes.get(object_at..)?.starts_with(opening.as_bytes()) || object_at == 0 || bytes[object_at - 1] != b'\n' {
        return None;
    }
    let words = object_at + opening.len()..section.checked_sub(b"\nendobj\n".len())?;
    if words.start >= words.end || bytes.get(words.end..section)? != b"\nendobj\n" {
        return None;
    }
    Some((object_at - 1, words))
}

/// Take back what the engine changed in its copy of a file whose protection has the object
/// with this number. Nothing happens to a copy that was not changed.
pub fn restore(bytes: &mut [u8], object: u32) -> Copy {
    let Some((came, words)) = addition(bytes, object) else { return Copy::AsItCame };
    let reference = format!(" {object} 0 R");
    let length = words.len();
    if length < reference.len() {
        return Copy::AsItCame;
    }
    // In the file as it came, the trailer said these words where the copy now points at the object.
    let mut pointer = reference.into_bytes();
    pointer.resize(length, b' ');
    let mut places = Vec::new();
    let mut from = 0;
    while let Some(at) = find(&bytes[..came], &pointer, from) {
        places.push(at);
        from = at + length;
    }
    let place = match places[..] {
        // An addition of exactly this form that the engine did not make: the file came like this.
        [] => return Copy::AsItCame,
        [place] => place,
        // A file with several trailers, each of which was changed: the copy keeps the words of
        // the newest only, and what the older ones said - the same, perhaps, but written
        // differently - is not known any more.
        _ => return Copy::Changed,
    };
    let mut original = bytes[..came].to_vec();
    let said = bytes[words].to_vec();
    original[place..place + length].copy_from_slice(&said);
    // Certain is only what can be shown: the file that is put back has to give this very copy again.
    let mut again = original.clone();
    if !keeps_protection_in_trailer(&original) || !give_protection_an_object(&mut again) || again != bytes {
        return Copy::Changed;
    }
    bytes[..came].copy_from_slice(&original);
    Copy::Restored
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENTRIES: &str = "<</Filter/Standard/R 6/V 5/Length 256/P -4/StmF/StdCF/StrF/StdCF/CF<</StdCF<</CFM/AESV3/Length 32>>>>/O<0A0B>/U<0C0D>/OE<0E>/UE<0F>/Perms<1011>>>";

    /// A small file as MuPDF writes it, with an addition of its own that repeats the trailer.
    fn inside_trailer(first: &str, second: Option<&str>) -> Vec<u8> {
        let mut file = b"%PDF-1.7\n".to_vec();
        let one = file.len();
        file.extend_from_slice(b"1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n");
        let two = file.len();
        file.extend_from_slice(b"2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\n");
        let table = file.len();
        file.extend_from_slice(format!("xref\n0 3\n0000000000 65535 f \n{one:010} 00000 n \n{two:010} 00000 n \n").as_bytes());
        file.extend_from_slice(format!("trailer\n<</Size 3/Root 1 0 R/ID[<AB><CD>]/Encrypt{first}>>\nstartxref\n{table}\n%%EOF\n").as_bytes());
        if let Some(second) = second {
            let three = file.len();
            file.extend_from_slice(b"3 0 obj\n<</Producer(x)>>\nendobj\n");
            let added = file.len();
            file.extend_from_slice(format!("xref\n3 1\n{three:010} 00000 n \n").as_bytes());
            file.extend_from_slice(format!("trailer\n<</Size 4/Root 1 0 R/Prev {table}/ID[<AB><CD>]/Encrypt{second}>>\nstartxref\n{added}\n%%EOF\n").as_bytes());
        }
        file
    }

    #[test]
    fn what_the_engine_changed_in_its_copy_is_taken_back() {
        {
            let (came, object) = (inside_trailer(ENTRIES, None), 3);
            let mut copy = came.clone();
            assert!(give_protection_an_object(&mut copy));
            assert_ne!(copy[..came.len()], came[..], "the copy is not the file");
            let added = copy[came.len()..].to_vec();
            assert_eq!(restore(&mut copy, object), Copy::Restored);
            assert_eq!(copy[..came.len()], came[..], "the file is the one that came");
            assert_eq!(copy[came.len()..], added[..], "and what was added to it stays");
            // Asked again, there is nothing left to take back - and nothing is harmed.
            let before = copy.clone();
            assert_eq!(restore(&mut copy, object), Copy::AsItCame);
            assert_eq!(copy, before);
        }
    }

    #[test]
    fn a_copy_that_was_not_changed_is_left_alone() {
        let mut plain = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<</Size 2/Root 1 0 R>>\nstartxref\n28\n%%EOF\n".to_vec();
        let before = plain.clone();
        assert_eq!(restore(&mut plain, 1), Copy::AsItCame);
        assert_eq!(plain, before);
        let mut with_object = inside_trailer(" 9 0 R", None);
        let before = with_object.clone();
        assert_eq!(restore(&mut with_object, 9), Copy::AsItCame);
        assert_eq!(with_object, before);
        assert_eq!(restore(&mut [], 1), Copy::AsItCame);
    }

    #[test]
    fn what_an_older_trailer_said_cannot_be_put_back() {
        // Two trailers, each with the protection inside: the copy keeps the words of the newest
        // only. The older one may have said the same in other words of the same length - or in
        // the same words, which nobody can tell from the copy.
        let other = ENTRIES.replace("/P -4/", "/P -8/");
        for older in [other.as_str(), ENTRIES] {
            let came = inside_trailer(older, Some(ENTRIES));
            let mut copy = came.clone();
            assert!(give_protection_an_object(&mut copy));
            let before = copy.clone();
            assert_eq!(restore(&mut copy, 4), Copy::Changed);
            assert_eq!(copy, before, "nothing is put back that is not certain");
        }
    }
}
