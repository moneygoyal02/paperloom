//! ASN.1 as certificates and the files that carry them use it: reading (BER, so that a file
//! written with lengths left open is read as well) and writing (DER, the one form a signature
//! is made over).

use std::borrow::Cow;

pub const INTEGER: u8 = 0x02;
pub const BIT_STRING: u8 = 0x03;
pub const OCTET_STRING: u8 = 0x04;
pub const NULL: u8 = 0x05;
pub const OID: u8 = 0x06;
pub const UTF8_STRING: u8 = 0x0C;
pub const PRINTABLE_STRING: u8 = 0x13;
pub const T61_STRING: u8 = 0x14;
pub const IA5_STRING: u8 = 0x16;
pub const UTC_TIME: u8 = 0x17;
pub const GENERALIZED_TIME: u8 = 0x18;
pub const UNIVERSAL_STRING: u8 = 0x1C;
pub const BMP_STRING: u8 = 0x1E;
pub const SEQUENCE: u8 = 0x30;
pub const SET: u8 = 0x31;

/// The bit that says a value is made of other values.
pub const CONSTRUCTED: u8 = 0x20;

/// The tag of a value that a structure numbers itself: `[number]`, made of other values.
pub const fn context(number: u8) -> u8 {
    0xA0 | number
}

/// The same for a value that is not made of other values (`[number] IMPLICIT` of a simple type).
pub const fn context_simple(number: u8) -> u8 {
    0x80 | number
}

/// The data is not what it has to be. Nothing more is said: whoever reads a file says what the file is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Malformed;

pub type Read<T> = Result<T, Malformed>;

/// How deep values may lie inside each other.
const DEPTH: usize = 48;

/// One value: its tag, what it holds, and all of it as it stands in the data.
#[derive(Debug, Clone, Copy)]
pub struct Item<'a> {
    pub tag: u8,
    pub content: &'a [u8],
    pub whole: &'a [u8],
}

/// The value that starts at the beginning of `bytes`, and how many bytes it takes.
fn item(bytes: &[u8], depth: usize) -> Read<(Item<'_>, usize)> {
    if depth > DEPTH {
        return Err(Malformed);
    }
    let tag = *bytes.first().ok_or(Malformed)?;
    // A tag number above 30 takes more bytes; nothing that is read here has one.
    if tag & 0x1F == 0x1F {
        return Err(Malformed);
    }
    let first = *bytes.get(1).ok_or(Malformed)?;
    if first == 0x80 {
        // The length is left open: the value ends where two zero bytes stand in the place of a value.
        if tag & CONSTRUCTED == 0 {
            return Err(Malformed);
        }
        let mut at = 2;
        loop {
            if bytes.get(at..at + 2).ok_or(Malformed)? == [0, 0] {
                return Ok((Item { tag, content: &bytes[2..at], whole: &bytes[..at + 2] }, at + 2));
            }
            let (_, taken) = item(&bytes[at..], depth + 1)?;
            at += taken;
        }
    }
    let (length, header) = if first < 0x80 {
        (first as usize, 2)
    } else {
        let count = (first & 0x7F) as usize;
        if count > 4 {
            return Err(Malformed);
        }
        let digits = bytes.get(2..2 + count).ok_or(Malformed)?;
        (digits.iter().fold(0usize, |length, digit| (length << 8) | *digit as usize), 2 + count)
    };
    let end = header.checked_add(length).ok_or(Malformed)?;
    let content = bytes.get(header..end).ok_or(Malformed)?;
    Ok((Item { tag, content, whole: &bytes[..end] }, end))
}

/// Reads the values that stand one after the other in some data.
#[derive(Debug, Clone)]
pub struct Reader<'a> {
    bytes: &'a [u8],
}

impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { bytes }
    }

    pub fn done(&self) -> bool {
        self.bytes.is_empty()
    }

    /// The tag of the next value, if there is one.
    pub fn peek(&self) -> Option<u8> {
        self.bytes.first().copied()
    }

    pub fn next(&mut self) -> Read<Item<'a>> {
        let (found, taken) = item(self.bytes, 0)?;
        self.bytes = &self.bytes[taken..];
        Ok(found)
    }

    /// The next value, which has to have this tag.
    pub fn expect(&mut self, tag: u8) -> Read<Item<'a>> {
        let found = self.next()?;
        if found.tag == tag {
            Ok(found)
        } else {
            Err(Malformed)
        }
    }

    /// The next value if it has this tag; otherwise nothing is read.
    pub fn optional(&mut self, tag: u8) -> Read<Option<Item<'a>>> {
        if self.peek() == Some(tag) {
            self.next().map(Some)
        } else {
            Ok(None)
        }
    }

    /// What a sequence holds, to be read on.
    pub fn sequence(&mut self) -> Read<Reader<'a>> {
        Ok(Reader::new(self.expect(SEQUENCE)?.content))
    }

    /// What a set holds.
    pub fn set(&mut self) -> Read<Reader<'a>> {
        Ok(Reader::new(self.expect(SET)?.content))
    }

    /// What a value numbered by its structure holds: `[number] EXPLICIT`.
    pub fn explicit(&mut self, number: u8) -> Read<Reader<'a>> {
        Ok(Reader::new(self.expect(context(number))?.content))
    }

    /// An object identifier, written with dots.
    pub fn oid(&mut self) -> Read<String> {
        dotted(self.expect(OID)?.content)
    }

    /// A whole number that is not negative and fits into 64 bits.
    pub fn small_number(&mut self) -> Read<u64> {
        small_number(self.expect(INTEGER)?.content)
    }

    /// A whole number of any size, as its bytes without the zero that only says "not negative".
    pub fn big_number(&mut self) -> Read<&'a [u8]> {
        let content = self.expect(INTEGER)?.content;
        match content {
            [] => Err(Malformed),
            [first, ..] if first & 0x80 != 0 => Err(Malformed),
            [0, rest @ ..] if !rest.is_empty() => Ok(rest),
            _ => Ok(content),
        }
    }

    /// The bytes of an octet string - also of one that was written in pieces.
    pub fn octets(&mut self) -> Read<Cow<'a, [u8]>> {
        let found = self.next()?;
        if found.tag & !CONSTRUCTED != OCTET_STRING {
            return Err(Malformed);
        }
        octets(found)
    }
}

/// The bytes of an octet string, whatever tag it was given: as they are, or - where it was
/// written in pieces (BER) - the pieces one after the other.
pub fn octets(found: Item<'_>) -> Read<Cow<'_, [u8]>> {
    if found.tag & CONSTRUCTED == 0 {
        return Ok(Cow::Borrowed(found.content));
    }
    fn gather(content: &[u8], into: &mut Vec<u8>, depth: usize) -> Read<()> {
        if depth > DEPTH {
            return Err(Malformed);
        }
        let mut pieces = Reader::new(content);
        while !pieces.done() {
            let piece = pieces.next()?;
            match piece.tag {
                OCTET_STRING => into.extend_from_slice(piece.content),
                tag if tag == OCTET_STRING | CONSTRUCTED => gather(piece.content, into, depth + 1)?,
                _ => return Err(Malformed),
            }
        }
        Ok(())
    }
    let mut whole = Vec::with_capacity(found.content.len());
    gather(found.content, &mut whole, 0)?;
    Ok(Cow::Owned(whole))
}

pub fn small_number(content: &[u8]) -> Read<u64> {
    match content {
        [] => Err(Malformed),
        [first, ..] if first & 0x80 != 0 => Err(Malformed),
        _ => {
            let digits = match content {
                [0, rest @ ..] => rest,
                all => all,
            };
            if digits.len() > 8 {
                return Err(Malformed);
            }
            Ok(digits.iter().fold(0u64, |number, digit| (number << 8) | u64::from(*digit)))
        }
    }
}

/// An object identifier as it is written with dots: `1.2.840.113549.1.7.2`.
pub fn dotted(content: &[u8]) -> Read<String> {
    if content.is_empty() || content.len() > 64 || content[content.len() - 1] & 0x80 != 0 {
        return Err(Malformed);
    }
    let mut text = String::new();
    let mut number: u64 = 0;
    let mut first = true;
    for byte in content {
        if number >> 56 != 0 {
            return Err(Malformed);
        }
        number = (number << 7) | u64::from(byte & 0x7F);
        if byte & 0x80 != 0 {
            continue;
        }
        if first {
            // The first two numbers share one.
            let (arc, rest) = match number {
                0..=39 => (0, number),
                40..=79 => (1, number - 40),
                _ => (2, number - 80),
            };
            text.push_str(&format!("{arc}.{rest}"));
            first = false;
        } else {
            text.push_str(&format!(".{number}"));
        }
        number = 0;
    }
    Ok(text)
}

// --------------------------------------------------------------------------- writing

fn length(of: usize) -> Vec<u8> {
    if of < 0x80 {
        return vec![of as u8];
    }
    let digits: Vec<u8> = of.to_be_bytes().iter().copied().skip_while(|digit| *digit == 0).collect();
    let mut written = vec![0x80 | digits.len() as u8];
    written.extend_from_slice(&digits);
    written
}

/// A value with this tag and this content.
pub fn value(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut written = Vec::with_capacity(content.len() + 6);
    written.push(tag);
    written.extend_from_slice(&length(content.len()));
    written.extend_from_slice(content);
    written
}

/// A value with this tag that holds these values one after the other.
pub fn made_of(tag: u8, parts: &[&[u8]]) -> Vec<u8> {
    value(tag, &parts.concat())
}

pub fn sequence(parts: &[&[u8]]) -> Vec<u8> {
    made_of(SEQUENCE, parts)
}

/// A set of values of one kind, in the one order DER allows: by their bytes.
pub fn set_of(mut members: Vec<Vec<u8>>) -> Vec<u8> {
    members.sort();
    value(SET, &members.concat())
}

/// An object identifier, given as it is written with dots.
pub fn oid(dotted: &str) -> Vec<u8> {
    let numbers: Vec<u64> = dotted.split('.').map(|number| number.parse().expect("an object identifier is made of numbers")).collect();
    assert!(numbers.len() >= 2 && numbers[0] <= 2, "an object identifier starts with 0, 1 or 2 and has a second number");
    let mut content = Vec::new();
    let mut put = |number: u64| {
        let mut groups = vec![(number & 0x7F) as u8];
        let mut rest = number >> 7;
        while rest > 0 {
            groups.push(0x80 | (rest & 0x7F) as u8);
            rest >>= 7;
        }
        groups.reverse();
        content.extend_from_slice(&groups);
    };
    put(numbers[0] * 40 + numbers[1]);
    numbers[2..].iter().for_each(|number| put(*number));
    value(OID, &content)
}

/// A whole number that is not negative, given as its bytes (the most significant first).
pub fn number(digits: &[u8]) -> Vec<u8> {
    let significant: &[u8] = match digits.iter().position(|digit| *digit != 0) {
        Some(start) => &digits[start..],
        None => &[0],
    };
    if significant[0] & 0x80 != 0 {
        // The first bit would say "negative".
        let mut content = Vec::with_capacity(significant.len() + 1);
        content.push(0);
        content.extend_from_slice(significant);
        value(INTEGER, &content)
    } else {
        value(INTEGER, significant)
    }
}

pub fn octet_string(bytes: &[u8]) -> Vec<u8> {
    value(OCTET_STRING, bytes)
}

pub fn null() -> Vec<u8> {
    vec![NULL, 0]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn object_identifiers_are_written_and_read() {
        // Known encodings: SHA-256, and the content type "signed data".
        assert_eq!(oid("2.16.840.1.101.3.4.2.1"), [0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);
        assert_eq!(oid("1.2.840.113549.1.7.2"), [0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x02]);
        for text in ["1.2.840.113549.1.9.16.2.47", "2.5.4.3", "0.9.2342.19200300.100.1.25", "1.3.132.0.34", "2.999.3"] {
            let written = oid(text);
            assert_eq!(Reader::new(&written).oid().unwrap(), text);
        }
        assert_eq!(dotted(&[]), Err(Malformed));
        assert_eq!(dotted(&[0x2A, 0x86]), Err(Malformed), "a number that does not end");
    }

    #[test]
    fn numbers_keep_their_sign_and_lose_needless_zeros() {
        assert_eq!(number(&[0x7F]), [0x02, 0x01, 0x7F]);
        assert_eq!(number(&[0x80]), [0x02, 0x02, 0x00, 0x80]);
        assert_eq!(number(&[0x00, 0x00, 0x01, 0x00]), [0x02, 0x02, 0x01, 0x00]);
        assert_eq!(number(&[0, 0]), [0x02, 0x01, 0x00]);
        assert_eq!(Reader::new(&number(&[0x80, 0x01])).big_number().unwrap(), [0x80, 0x01]);
        assert_eq!(Reader::new(&[0x02, 0x01, 0x05]).small_number().unwrap(), 5);
        assert_eq!(Reader::new(&[0x02, 0x03, 0x01, 0x00, 0x01]).small_number().unwrap(), 65537);
        assert_eq!(Reader::new(&[0x02, 0x01, 0xFF]).small_number(), Err(Malformed), "negative");
        assert_eq!(Reader::new(&[0x02, 0x00]).small_number(), Err(Malformed));
    }

    #[test]
    fn lengths_of_every_size() {
        for size in [0usize, 1, 127, 128, 255, 256, 65_535, 65_536, 70_000] {
            let written = octet_string(&vec![7u8; size]);
            let mut reader = Reader::new(&written);
            let read = reader.octets().unwrap();
            assert_eq!(read.len(), size);
            assert!(reader.done());
        }
        assert_eq!(octet_string(&[1; 200])[..3], [0x04, 0x81, 200]);
        assert_eq!(octet_string(&[1; 300])[..4], [0x04, 0x82, 0x01, 0x2C]);
    }

    #[test]
    fn a_set_is_written_in_the_order_of_its_bytes() {
        let members = vec![vec![0x04, 0x01, 0x09], vec![0x02, 0x01, 0x05], vec![0x04, 0x01, 0x03]];
        assert_eq!(set_of(members), [0x31, 0x09, 0x02, 0x01, 0x05, 0x04, 0x01, 0x03, 0x04, 0x01, 0x09]);
    }

    #[test]
    fn values_with_open_lengths_are_read() {
        // SEQUENCE (open) { [0] (open) { OCTET STRING in two pieces (open) }, INTEGER 5 }
        let data = [
            0x30, 0x80, // sequence, length open
            0xA0, 0x80, // [0], length open
            0x24, 0x80, 0x04, 0x02, 0xAA, 0xBB, 0x04, 0x01, 0xCC, 0x00, 0x00, // an octet string in two pieces
            0x00, 0x00, // end of [0]
            0x02, 0x01, 0x05, // 5
            0x00, 0x00, // end of the sequence
        ];
        let mut outer = Reader::new(&data);
        let mut sequence = outer.sequence().unwrap();
        assert!(outer.done());
        let mut inner = sequence.explicit(0).unwrap();
        assert_eq!(inner.octets().unwrap().as_ref(), [0xAA, 0xBB, 0xCC]);
        assert!(inner.done());
        assert_eq!(sequence.small_number().unwrap(), 5);
        assert!(sequence.done());
    }

    #[test]
    fn what_is_cut_short_or_nested_without_end_is_refused() {
        assert!(Reader::new(&[0x30]).next().is_err());
        assert!(Reader::new(&[0x30, 0x05, 0x02, 0x01]).next().is_err(), "shorter than it says");
        assert!(Reader::new(&[0x30, 0x80, 0x02, 0x01, 0x05]).next().is_err(), "an open length that is never closed");
        assert!(Reader::new(&[0x04, 0x80, 0x00, 0x00]).next().is_err(), "an open length needs pieces");
        assert!(Reader::new(&[0x1F, 0x81, 0x00, 0x00]).next().is_err(), "a tag in several bytes");
        assert!(Reader::new(&[0x04, 0x85, 1, 0, 0, 0, 0]).next().is_err(), "a length beyond four bytes");
        let mut deep = Vec::new();
        for _ in 0..200 {
            deep.extend_from_slice(&[0x30, 0x80]);
        }
        assert!(Reader::new(&deep).next().is_err());
        // What follows a value is not part of it.
        let mut two = Reader::new(&[0x05, 0x00, 0x02, 0x01, 0x01]);
        assert_eq!(two.expect(NULL).unwrap().whole, [0x05, 0x00]);
        assert_eq!(two.optional(OCTET_STRING).unwrap().map(|found| found.tag), None);
        assert_eq!(two.optional(INTEGER).unwrap().map(|found| found.content.to_vec()), Some(vec![1]));
        assert!(two.done());
    }
}
