//! Decodes Brotli data.
//!
//! PDF 2.0 allows streams that are compressed with Brotli, and next to no file uses it yet. The
//! decoder is therefore not part of the engine every visitor fetches; it is this module, which is
//! fetched when a file turns out to need it.
//!
//! It has a second use: the Office module - by far the largest file of the application - is
//! published compressed with Brotli, in parts (scripts/office-files.mjs), and a worker unpacks
//! it with this decoder. For that, data is decoded piece by piece (`Reader`): a part of 16 MB
//! is never held here whole, and what this module keeps of the browser's memory afterwards is
//! the part as it arrived, the decoder's window and one piece.

use std::io::{Cursor, Error, Read, Result};

pub const BROTLI_VERSION: &str = concat!("paperloom-brotli ", env!("CARGO_PKG_VERSION"));

/// Decode `input`. Fails for data that is not Brotli, and for data that decodes to more than
/// `limit` bytes - before that much memory is used.
pub fn decode(input: &[u8], limit: usize) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    let reader = brotli_decompressor::Decompressor::new(input, 4096);
    reader.take(limit as u64 + 1).read_to_end(&mut output)?;
    if output.len() > limit {
        return Err(Error::other("the data decodes to more than is allowed"));
    }
    Ok(output)
}

/// Decodes Brotli data piece by piece: for data too large to be held decoded beside its source.
pub struct Reader {
    decoder: brotli_decompressor::Decompressor<Cursor<Vec<u8>>>,
}

impl Reader {
    pub fn new(input: Vec<u8>) -> Reader {
        Reader { decoder: brotli_decompressor::Decompressor::new(Cursor::new(input), 64 * 1024) }
    }

    /// The next piece, of at most `most` bytes. Shorter than that at the end of the data, and
    /// empty once all of it was read. Fails for data that is not Brotli.
    pub fn read(&mut self, most: usize) -> Result<Vec<u8>> {
        let mut piece = vec![0u8; most];
        let mut filled = 0;
        while filled < most {
            let count = self.decoder.read(&mut piece[filled..])?;
            if count == 0 {
                break;
            }
            filled += count;
        }
        piece.truncate(filled);
        Ok(piece)
    }
}

// --------------------------------------------------------------------------- browser interface

#[cfg(target_arch = "wasm32")]
mod browser {
    use wasm_bindgen::prelude::*;

    /// Decode Brotli data of at most `limit` decoded bytes. Fails with the text `undecodable`.
    #[wasm_bindgen(js_name = brotliDecode)]
    pub fn brotli_decode(input: &[u8], limit: usize) -> Result<Vec<u8>, JsValue> {
        super::decode(input, limit).map_err(|_| JsValue::from_str("undecodable"))
    }

    #[wasm_bindgen(js_name = brotliVersion)]
    pub fn brotli_version() -> String {
        super::BROTLI_VERSION.to_string()
    }

    /// Brotli data that is decoded piece by piece (`read`), for data too large to be held
    /// decoded beside its source. Given back with `free` when it is done with.
    #[wasm_bindgen]
    pub struct BrotliReader {
        reader: super::Reader,
    }

    #[wasm_bindgen]
    impl BrotliReader {
        #[wasm_bindgen(constructor)]
        pub fn new(input: Vec<u8>) -> BrotliReader {
            BrotliReader { reader: super::Reader::new(input) }
        }

        /// The next piece, of at most `most` bytes; empty once all of the data was read. Fails
        /// with the text `undecodable`.
        pub fn read(&mut self, most: usize) -> Result<Vec<u8>, JsValue> {
            self.reader.read(most).map_err(|_| JsValue::from_str("undecodable"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// "Paperloom " forty times, compressed with Brotli by Node.js (quality 11).
    const SAMPLE: [u8; 29] = [
        0x1B, 0x8F, 0x01, 0xF8, 0x1D, 0xA9, 0x53, 0x9F, 0x3B, 0x5E, 0x42, 0x85, 0xC1, 0x65, 0xDB, 0x9B, 0x5C, 0x83, 0x94, 0xB1, 0xBD, 0x09, 0x02, 0x43, 0x01, 0x80, 0xB4, 0x77,
        0x00,
    ];

    #[test]
    fn brotli_data_is_decoded_within_its_limit() {
        assert_eq!(decode(&SAMPLE, 1 << 20).unwrap(), "Paperloom ".repeat(40).into_bytes());
        assert!(decode(&SAMPLE, 100).is_err(), "400 bytes are more than 100");
        assert!(decode(b"this is not brotli data at all", 1 << 20).is_err());
    }

    #[test]
    fn brotli_data_is_decoded_piece_by_piece() {
        let expected = "Paperloom ".repeat(40).into_bytes();
        for most in [1, 7, 64, 399, 400, 401, 4096] {
            let mut reader = Reader::new(SAMPLE.to_vec());
            let mut decoded = Vec::new();
            let mut pieces = 0;
            loop {
                let piece = reader.read(most).unwrap();
                if piece.is_empty() {
                    break;
                }
                assert!(piece.len() <= most);
                // Every piece but the last is as long as was asked for.
                assert!(piece.len() == most || decoded.len() + piece.len() == expected.len());
                decoded.extend_from_slice(&piece);
                pieces += 1;
            }
            assert_eq!(decoded, expected, "pieces of {most}");
            assert_eq!(pieces, expected.len().div_ceil(most));
            // Asked again after the end, it stays at the end.
            assert!(reader.read(most).unwrap().is_empty());
        }
        let mut broken = Reader::new(b"this is not brotli data at all".to_vec());
        assert!(broken.read(64).is_err());
    }
}
