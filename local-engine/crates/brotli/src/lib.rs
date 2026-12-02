//! Decodes Brotli data.
//!
//! PDF 2.0 allows streams that are compressed with Brotli, and next to no file uses it yet. The
//! decoder is therefore not part of the engine every visitor fetches; it is this module, which is
//! fetched when a file turns out to need it.

use std::io::{Error, Read, Result};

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
}
