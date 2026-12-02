//! A stand-in for the crate `brotli-decompressor`, with the one thing the PDF library uses of it:
//! `Decompressor::new(reader, buffer_size)`, read as a stream of decoded bytes.
//!
//! It has no decoder of its own. A decoder is registered at run time (`set_decoder`); until then,
//! reading fails and it is remembered that a decoder was wanted (`take_wanted`). The browser build
//! of the engine looks at that after a job, fetches the decoder module and runs the job again.

use std::io::{Error, Read, Result};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// Decodes Brotli data, giving up with an error once the result would be longer than `limit` bytes.
pub type Decoder = fn(input: &[u8], limit: usize) -> Result<Vec<u8>>;

/// No stream of a PDF may decode to more than this (the PDF library's own limit is the same);
/// it keeps a small file that was made to exhaust memory from doing so.
pub const MAX_OUTPUT: usize = 256 * 1024 * 1024;

static DECODER: Mutex<Option<Decoder>> = Mutex::new(None);
static WANTED: AtomicBool = AtomicBool::new(false);

/// Register the decoder. From then on Brotli data is decoded.
pub fn set_decoder(decoder: Decoder) {
    *DECODER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(decoder);
}

/// True when a decoder has been registered.
pub fn has_decoder() -> bool {
    DECODER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some()
}

/// True when Brotli data could not be decoded since this was last asked, because no decoder was
/// registered. Whatever was read in that time is not to be trusted.
pub fn take_wanted() -> bool {
    WANTED.swap(false, Ordering::SeqCst)
}

pub struct Decompressor<R: Read> {
    source: Option<R>,
    decoded: Vec<u8>,
    position: usize,
}

impl<R: Read> Decompressor<R> {
    /// `_buffer_size` is what the real crate reads at a time; it means nothing here.
    pub fn new(reader: R, _buffer_size: usize) -> Self {
        Self { source: Some(reader), decoded: Vec::new(), position: 0 }
    }
}

impl<R: Read> Read for Decompressor<R> {
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize> {
        if let Some(mut source) = self.source.take() {
            let decoder = *DECODER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(decoder) = decoder else {
                WANTED.store(true, Ordering::SeqCst);
                return Err(Error::other("the Brotli decoder has not been loaded"));
            };
            let mut input = Vec::new();
            source.read_to_end(&mut input)?;
            self.decoded = decoder(&input, MAX_OUTPUT)?;
        }
        let rest = &self.decoded[self.position..];
        let count = rest.len().min(buffer.len());
        buffer[..count].copy_from_slice(&rest[..count]);
        self.position += count;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doubled(input: &[u8], limit: usize) -> Result<Vec<u8>> {
        let output: Vec<u8> = input.iter().flat_map(|byte| [*byte, *byte]).collect();
        if output.len() > limit {
            return Err(Error::other("too long"));
        }
        Ok(output)
    }

    #[test]
    fn data_is_refused_and_remembered_until_a_decoder_is_there() {
        let mut output = Vec::new();
        assert!(Decompressor::new(&b"abc"[..], 4096).read_to_end(&mut output).is_err());
        assert!(take_wanted());
        assert!(!take_wanted(), "asking resets it");

        set_decoder(doubled);
        assert!(has_decoder());
        let mut output = Vec::new();
        Decompressor::new(&b"abc"[..], 4096).read_to_end(&mut output).unwrap();
        assert_eq!(output, b"aabbcc");
        assert!(!take_wanted());

        // Read in small pieces, as a reader with a size limit does.
        let mut reader = Decompressor::new(&b"xyz"[..], 4096);
        let mut piece = [0u8; 4];
        assert_eq!(reader.read(&mut piece).unwrap(), 4);
        assert_eq!(&piece, b"xxyy");
        assert_eq!(reader.read(&mut piece).unwrap(), 2);
        assert_eq!(reader.read(&mut piece).unwrap(), 0);
    }
}
