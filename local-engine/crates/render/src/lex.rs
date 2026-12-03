//! The instructions of a page, with the place of each in the bytes they were read from.
//!
//! A tool that takes something out of a page changes a few instructions and has to leave all
//! the others exactly as they are. The reader of the PDF library gives the instructions, but
//! not where they stand; written out again by it, every number of the page would come back as
//! the library holds it, and what the library cannot read would be gone without a word. So the
//! instructions are read here once more, each with the stretch of bytes it was read from. Who
//! changes a page copies the bytes of what stays and writes only what it changes.
//!
//! What is read are the instructions as the PDF standard lays them down (ISO 32000-1, 7.8.2):
//! operands - numbers, names, strings, lists, dictionaries - followed by an operator. Reading
//! stops where the bytes stop making sense, and says where that was.

use paperloom_core::lopdf::content::Operation;
use paperloom_core::lopdf::{Dictionary, Object, StringFormat};

/// One instruction, and where it stands: from the first byte of its first operand to the end
/// of its operator. What lies between two instructions is white space and comments.
#[derive(Debug, Clone)]
pub struct Piece {
    pub operation: Operation,
    pub start: usize,
    pub end: usize,
}

/// The instructions that could be read.
#[derive(Debug, Default)]
pub struct Lexed {
    pub pieces: Vec<Piece>,
    /// How far the bytes were read: their length when all of them made sense. What follows was
    /// not understood - an instruction that is cut off, or bytes that are no instructions.
    pub read: usize,
}

impl Lexed {
    /// Everything was read.
    pub fn complete(&self, bytes: &[u8]) -> bool {
        self.read >= bytes.len()
    }
}

/// Lists inside lists, no deeper than this.
const DEEPEST: usize = 64;

fn is_white(byte: u8) -> bool {
    matches!(byte, 0 | 9 | 10 | 12 | 13 | 32)
}

fn is_delimiter(byte: u8) -> bool {
    matches!(byte, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

fn is_regular(byte: u8) -> bool {
    !is_white(byte) && !is_delimiter(byte)
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

/// What one token is.
enum Token {
    Operand(Object),
    Operator(String),
}

impl<'a> Reader<'a> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    /// Go past white space and comments.
    fn skip_space(&mut self) {
        while let Some(byte) = self.peek() {
            if is_white(byte) {
                self.at += 1;
            } else if byte == b'%' {
                while self.peek().is_some_and(|byte| byte != b'\n' && byte != b'\r') {
                    self.at += 1;
                }
            } else {
                break;
            }
        }
    }

    /// The run of regular characters that starts here.
    fn word(&mut self) -> &'a [u8] {
        let start = self.at;
        while self.peek().is_some_and(is_regular) {
            self.at += 1;
        }
        &self.bytes[start..self.at]
    }

    fn name(&mut self) -> Object {
        // Past the slash.
        self.at += 1;
        let raw = self.word();
        let mut name = Vec::with_capacity(raw.len());
        let mut index = 0;
        while index < raw.len() {
            let hex = |byte: u8| (byte as char).to_digit(16);
            match (raw[index], raw.get(index + 1).copied().and_then(hex), raw.get(index + 2).copied().and_then(hex)) {
                (b'#', Some(high), Some(low)) => {
                    name.push((high * 16 + low) as u8);
                    index += 3;
                }
                (byte, _, _) => {
                    name.push(byte);
                    index += 1;
                }
            }
        }
        Object::Name(name)
    }

    /// A string in round brackets, which may hold brackets that pair up, and characters that
    /// are written with a backslash.
    fn literal(&mut self) -> Option<Object> {
        self.at += 1;
        let mut text = Vec::new();
        let mut open = 1;
        loop {
            let byte = self.peek()?;
            self.at += 1;
            match byte {
                b'(' => {
                    open += 1;
                    text.push(byte);
                }
                b')' => {
                    open -= 1;
                    if open == 0 {
                        return Some(Object::String(text, StringFormat::Literal));
                    }
                    text.push(byte);
                }
                b'\\' => {
                    let next = self.peek()?;
                    self.at += 1;
                    match next {
                        b'n' => text.push(b'\n'),
                        b'r' => text.push(b'\r'),
                        b't' => text.push(b'\t'),
                        b'b' => text.push(8),
                        b'f' => text.push(12),
                        b'0'..=b'7' => {
                            let mut value = u32::from(next - b'0');
                            for _ in 0..2 {
                                match self.peek() {
                                    Some(digit @ b'0'..=b'7') => {
                                        value = value * 8 + u32::from(digit - b'0');
                                        self.at += 1;
                                    }
                                    _ => break,
                                }
                            }
                            text.push(value as u8);
                        }
                        // A backslash at the end of a line: the string goes on in the next one.
                        b'\r' => {
                            if self.peek() == Some(b'\n') {
                                self.at += 1;
                            }
                        }
                        b'\n' => {}
                        other => text.push(other),
                    }
                }
                // The end of a line inside a string is one line feed, however it is written.
                b'\r' => {
                    if self.peek() == Some(b'\n') {
                        self.at += 1;
                    }
                    text.push(b'\n');
                }
                other => text.push(other),
            }
        }
    }

    /// A string in angle brackets: two hexadecimal digits for every byte.
    fn hexadecimal(&mut self) -> Option<Object> {
        self.at += 1;
        let mut text = Vec::new();
        let mut half: Option<u8> = None;
        loop {
            let byte = self.peek()?;
            self.at += 1;
            if byte == b'>' {
                // A last digit without its partner stands for a byte that ends in zero.
                text.extend(half.map(|high| high << 4));
                return Some(Object::String(text, StringFormat::Hexadecimal));
            }
            if is_white(byte) {
                continue;
            }
            let digit = (byte as char).to_digit(16)? as u8;
            match half.take() {
                Some(high) => text.push(high << 4 | digit),
                None => half = Some(digit),
            }
        }
    }

    fn list(&mut self, depth: usize) -> Option<Object> {
        self.at += 1;
        let mut items = Vec::new();
        loop {
            self.skip_space();
            if self.peek()? == b']' {
                self.at += 1;
                return Some(Object::Array(items));
            }
            match self.token(depth + 1)? {
                Token::Operand(item) => items.push(item),
                // A word that is no value has no place in a list.
                Token::Operator(_) => return None,
            }
        }
    }

    /// The entries of a dictionary up to its end, which is `>>` - or, for the dictionary of a
    /// picture that is written out inside the instructions, the word `ID`.
    fn entries(&mut self, depth: usize, inline: bool) -> Option<Dictionary> {
        let mut entries = Dictionary::new();
        loop {
            self.skip_space();
            let byte = self.peek()?;
            if !inline && byte == b'>' && self.bytes.get(self.at + 1) == Some(&b'>') {
                self.at += 2;
                return Some(entries);
            }
            if byte != b'/' {
                if inline {
                    let before = self.at;
                    if self.word() == b"ID" {
                        return Some(entries);
                    }
                    self.at = before;
                }
                return None;
            }
            let Object::Name(key) = self.name() else { return None };
            self.skip_space();
            match self.token(depth + 1)? {
                Token::Operand(value) => entries.set(key, value),
                Token::Operator(_) => return None,
            }
        }
    }

    /// The token that starts here. Nothing for bytes that are no token.
    fn token(&mut self, depth: usize) -> Option<Token> {
        if depth > DEEPEST {
            return None;
        }
        let byte = self.peek()?;
        Some(match byte {
            b'/' => Token::Operand(self.name()),
            b'(' => Token::Operand(self.literal()?),
            b'<' if self.bytes.get(self.at + 1) == Some(&b'<') => {
                self.at += 2;
                Token::Operand(Object::Dictionary(self.entries(depth, false)?))
            }
            b'<' => Token::Operand(self.hexadecimal()?),
            b'[' => Token::Operand(self.list(depth)?),
            byte if is_regular(byte) => {
                let word = self.word();
                match number(word) {
                    Some(value) => Token::Operand(value),
                    None => match word {
                        b"true" => Token::Operand(Object::Boolean(true)),
                        b"false" => Token::Operand(Object::Boolean(false)),
                        b"null" => Token::Operand(Object::Null),
                        other => Token::Operator(String::from_utf8_lossy(other).into_owned()),
                    },
                }
            }
            // A bracket that closes nothing.
            _ => return None,
        })
    }

    /// The picture that is written out after `BI`: its dictionary, the word `ID`, its bytes and
    /// the word `EI`. The answer is the dictionary; the reader stands behind `EI`.
    fn inline_picture(&mut self) -> Option<Dictionary> {
        let entries = self.entries(0, true)?;
        // One white space character belongs to `ID`; what follows is the picture.
        match (self.peek(), self.bytes.get(self.at + 1)) {
            (Some(b'\r'), Some(b'\n')) => self.at += 2,
            (Some(byte), _) if is_white(byte) => self.at += 1,
            _ => {}
        }
        let whole = |key: &[u8], long: &[u8]| entries.get(key).or_else(|_| entries.get(long)).ok().and_then(|value| value.as_i64().ok()).and_then(|value| usize::try_from(value).ok());
        let packed = entries.has(b"F") || entries.has(b"Filter");
        // A picture that is not packed says how many bytes it has.
        let length = if packed {
            None
        } else {
            let stencil = entries.get(b"IM").or_else(|_| entries.get(b"ImageMask")).ok().and_then(|flag| flag.as_bool().ok()).unwrap_or(false);
            let bits = if stencil { Some(1) } else { whole(b"BPC", b"BitsPerComponent") };
            let numbers = if stencil {
                Some(1)
            } else {
                match entries.get(b"CS").or_else(|_| entries.get(b"ColorSpace")).ok() {
                    Some(Object::Name(space)) => match space.as_slice() {
                        b"G" | b"DeviceGray" | b"CalGray" => Some(1),
                        b"RGB" | b"DeviceRGB" | b"CalRGB" => Some(3),
                        b"CMYK" | b"DeviceCMYK" => Some(4),
                        _ => None,
                    },
                    Some(Object::Array(parts)) if matches!(parts.first(), Some(Object::Name(kind)) if kind == b"I" || kind == b"Indexed") => Some(1),
                    _ => None,
                }
            };
            match (whole(b"W", b"Width"), whole(b"H", b"Height"), bits, numbers) {
                (Some(width), Some(height), Some(bits), Some(numbers)) => width.checked_mul(bits * numbers).map(|row| row.div_ceil(8)).and_then(|row| row.checked_mul(height)),
                _ => None,
            }
        };
        let ends_here = |at: usize| self.bytes.get(at..at + 2) == Some(&b"EI"[..]) && self.bytes.get(at + 2).is_none_or(|byte| !is_regular(*byte));
        if let Some(length) = length {
            let mut at = self.at.checked_add(length)?;
            while self.bytes.get(at).copied().is_some_and(is_white) {
                at += 1;
            }
            if ends_here(at) {
                self.at = at + 2;
                return Some(entries);
            }
        }
        // Otherwise the picture ends at the first `EI` that stands by itself.
        let mut at = self.at;
        while at + 2 <= self.bytes.len() {
            if at > 0 && is_white(self.bytes[at - 1]) && ends_here(at) {
                self.at = at + 2;
                return Some(entries);
            }
            at += 1;
        }
        None
    }
}

/// A number as the library holds it: a whole number, or one with a fraction.
fn number(word: &[u8]) -> Option<Object> {
    let digits = match word.first() {
        Some(b'+' | b'-') => &word[1..],
        _ => word,
    };
    if digits.is_empty() || !digits.iter().all(|byte| byte.is_ascii_digit() || *byte == b'.') {
        return None;
    }
    let points = digits.iter().filter(|byte| **byte == b'.').count();
    if points > 1 || digits == b"." {
        return None;
    }
    let text = std::str::from_utf8(word).ok()?;
    if points == 0 {
        // A whole number too long to be held is held as a number with a fraction.
        return Some(match text.parse::<i64>() {
            Ok(value) => Object::Integer(value),
            Err(_) => Object::Real(text.parse::<f32>().ok()?),
        });
    }
    // "4." and ".5" are numbers too; the language this is written in wants a digit on each side.
    let mut spelled = String::with_capacity(text.len() + 2);
    for (index, character) in text.char_indices() {
        if character == '.' {
            if index == 0 || !text.as_bytes()[index - 1].is_ascii_digit() {
                spelled.push('0');
            }
            spelled.push('.');
            if text.as_bytes().get(index + 1).is_none_or(|next| !next.is_ascii_digit()) {
                spelled.push('0');
            }
        } else {
            spelled.push(character);
        }
    }
    spelled.parse::<f32>().ok().filter(|value| value.is_finite()).map(Object::Real)
}

/// Read instructions with their places.
pub fn lex(bytes: &[u8]) -> Lexed {
    let mut reader = Reader { bytes, at: 0 };
    let mut pieces = Vec::new();
    let mut operands: Vec<Object> = Vec::new();
    // Where the instruction that is being read began, and how far everything made sense.
    let mut began: Option<usize> = None;
    let mut read = 0;
    loop {
        reader.skip_space();
        if reader.at >= bytes.len() {
            // Operands that no operator follows are an instruction that is cut off.
            if operands.is_empty() {
                read = bytes.len();
            }
            break;
        }
        let start = reader.at;
        let Some(token) = reader.token(0) else { break };
        match token {
            Token::Operand(operand) => {
                began.get_or_insert(start);
                operands.push(operand);
            }
            Token::Operator(operator) => {
                let start = began.take().unwrap_or(start);
                let mut operands = std::mem::take(&mut operands);
                if operator == "BI" {
                    let Some(entries) = reader.inline_picture() else { break };
                    operands = vec![Object::Dictionary(entries)];
                }
                pieces.push(Piece { operation: Operation { operator, operands }, start, end: reader.at });
                read = reader.at;
            }
        }
    }
    Lexed { pieces, read }
}

#[cfg(test)]
mod tests {
    use paperloom_core::lopdf::content::Content;

    use super::*;

    fn operators(lexed: &Lexed) -> Vec<&str> {
        lexed.pieces.iter().map(|piece| piece.operation.operator.as_str()).collect()
    }

    #[test]
    fn instructions_are_read_with_their_places() {
        let bytes = b"q 1 0 0 1 72 720 cm\nBT /F1 12 Tf [(A) -120 (B)] TJ ET % done\nQ";
        let lexed = lex(bytes);
        assert!(lexed.complete(bytes));
        assert_eq!(operators(&lexed), ["q", "cm", "BT", "Tf", "TJ", "ET", "Q"]);
        let places: Vec<&[u8]> = lexed.pieces.iter().map(|piece| &bytes[piece.start..piece.end]).collect();
        assert_eq!(places[1], b"1 0 0 1 72 720 cm");
        assert_eq!(places[3], b"/F1 12 Tf");
        assert_eq!(places[4], b"[(A) -120 (B)] TJ");
        assert_eq!(places[6], b"Q");
        let Object::Array(parts) = &lexed.pieces[4].operation.operands[0] else { panic!() };
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[1], Object::Integer(-120));
    }

    #[test]
    fn numbers_names_and_strings_as_the_standard_writes_them() {
        let bytes = b"-.5 4. +17 0.0000076 1e5 /A#20B#2F (a\\(b\\)c (nested) \\101\\12\\\r\nx\r\ny) <48 656C6C6F2> <</K [1 2]/L<<>>>> true null x";
        let lexed = lex(bytes);
        assert!(lexed.complete(bytes));
        assert_eq!(lexed.pieces.len(), 2, "“1e5” is no number, so it is an operator");
        let first = &lexed.pieces[0].operation;
        assert_eq!(first.operator, "1e5");
        assert_eq!(first.operands, vec![Object::Real(-0.5), Object::Real(4.0), Object::Integer(17), Object::Real(0.0000076)]);
        let second = &lexed.pieces[1].operation;
        assert_eq!(second.operator, "x");
        assert_eq!(second.operands[0], Object::Name(b"A B/".to_vec()));
        assert_eq!(second.operands[1], Object::String(b"a(b)c (nested) A\nx\ny".to_vec(), StringFormat::Literal));
        assert_eq!(second.operands[2], Object::String(b"Hello ".to_vec(), StringFormat::Hexadecimal));
        let Object::Dictionary(entries) = &second.operands[3] else { panic!() };
        assert_eq!(entries.get(b"K").unwrap(), &Object::Array(vec![Object::Integer(1), Object::Integer(2)]));
        assert!(entries.get(b"L").unwrap().as_dict().unwrap().is_empty());
        assert_eq!(&second.operands[4..], &[Object::Boolean(true), Object::Null]);
    }

    #[test]
    fn instructions_that_stand_close_together_are_told_apart() {
        let bytes = b"q(abc)Tj[(x)]TJ/F1 5 Tf(a)' Q";
        let lexed = lex(bytes);
        assert!(lexed.complete(bytes));
        assert_eq!(operators(&lexed), ["q", "Tj", "TJ", "Tf", "'", "Q"]);
        assert_eq!(&bytes[lexed.pieces[1].start..lexed.pieces[1].end], b"(abc)Tj");
        assert_eq!(&bytes[lexed.pieces[4].start..lexed.pieces[4].end], b"(a)'");
    }

    #[test]
    fn a_picture_inside_the_instructions_is_one_instruction() {
        // Four bytes of picture, among them what looks like the end of one.
        let bytes = b"q BI /W 2 /H 2 /BPC 8 /CS /G ID \x00EI\xff\nEI Q";
        let lexed = lex(bytes);
        assert!(lexed.complete(bytes));
        assert_eq!(operators(&lexed), ["q", "BI", "Q"]);
        assert_eq!(&bytes[lexed.pieces[1].start..lexed.pieces[1].end], &bytes[2..bytes.len() - 2]);
        let Object::Dictionary(entries) = &lexed.pieces[1].operation.operands[0] else { panic!() };
        assert_eq!(entries.get(b"W").unwrap(), &Object::Integer(2));

        // A packed picture ends at the first `EI` that stands by itself.
        let packed = b"BI /W 9 /H 9 /BPC 8 /CS /RGB /F /Fl ID x\x9cEIx EI\nq";
        let lexed = lex(packed);
        assert_eq!(operators(&lexed), ["BI", "q"]);

        // Without its end, reading stops before the picture.
        let cut = b"q BI /W 2 /H 2 /BPC 8 /CS /G ID abcd";
        let lexed = lex(cut);
        assert_eq!(operators(&lexed), ["q"]);
        assert!(!lexed.complete(cut));
        assert_eq!(lexed.read, 1);
    }

    #[test]
    fn reading_stops_where_the_bytes_stop_making_sense() {
        let bytes = b"BT (text) Tj ET\n) and then nothing that can be read";
        let lexed = lex(bytes);
        assert_eq!(operators(&lexed), ["BT", "Tj", "ET"]);
        assert_eq!(lexed.read, 15);
        assert!(!lexed.complete(bytes));
        // A string that never ends, and operands without an operator.
        assert_eq!(lex(b"q (never").read, 1);
        assert_eq!(lex(b"q 1 2 3").read, 1);
        assert!(lex(b"  % only a comment\n").complete(b"  % only a comment\n"));
        assert!(lex(b"").pieces.is_empty());
    }

    /// The same instructions as the PDF library reads, wherever the library reads them.
    #[test]
    fn the_library_reads_the_same() {
        let streams: [&[u8]; 7] = [
            b"q 1 0 0 1 72 720 cm BT /F1 12 Tf [(A) -120 (B)] TJ ET Q",
            b"  % leading comment\n0 0 m 10 10 l S\n% trailing comment\n",
            b"/P <</MCID 0>> BDC BT (marked) Tj ET EMC",
            b"0.5 0 0 -0.5 10.25 20.75 cm /Im1 Do 1 0 0 RG 2 w 0 0 m 5 5 l h f* W n",
            b"BT /F2 9.96 Tf 1 0 0 1 56.8 700.1 Tm <00480065006C006C006F> Tj 0 -12 Td (\\(esc\\)\\\\) ' ET",
            b"/Span <</ActualText (fi) /Lang (en-US)>> BDC (x) Tj EMC /OC /MC0 BDC EMC",
            b"q\n0.1 w\n[3 2] 0 d\n/GS1 gs\n10 10 100 50 re\nS\nQ\nd0 d1",
        ];
        for stream in streams {
            let library = Content::decode(stream).unwrap().operations;
            let own = lex(stream);
            assert!(own.complete(stream));
            assert_eq!(own.pieces.len(), library.len(), "{}", String::from_utf8_lossy(stream));
            for (piece, operation) in own.pieces.iter().zip(&library) {
                assert_eq!(piece.operation.operator, operation.operator);
                assert_eq!(format!("{:?}", piece.operation.operands), format!("{:?}", operation.operands), "{}", String::from_utf8_lossy(stream));
            }
        }
    }
}
