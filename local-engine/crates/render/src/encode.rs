//! Pixels as files: JPEG and PNG.

use paperloom_core::{EngineError, Outcome};

use crate::draw::Pixels;
use crate::jpeg::{encode, Source, LONGEST_SIDE};

pub const JPEG_MIME: &str = "image/jpeg";
pub const PNG_MIME: &str = "image/png";

/// A JPEG file. Where pixels are not opaque, what shows through is white paper: the format has
/// no alpha. `dpi` is written into the file, so that a program that prints it knows its size.
///
/// Colour is kept at full resolution, which keeps coloured text and thin coloured lines sharp,
/// and the code tables are made for the picture (see `crate::jpeg`). Both are what the first
/// version of this application did; the files come out within a tenth of its sizes.
pub fn jpeg(pixels: &Pixels, quality: u8, dpi: Option<f64>) -> Outcome<Vec<u8>> {
    if pixels.width > LONGEST_SIDE || pixels.height > LONGEST_SIDE {
        return Err(EngineError::new("LIMIT_EXCEEDED", "This picture is too large for a JPEG file."));
    }
    let source = Source { data: &pixels.data, width: pixels.width, height: pixels.height, channels: pixels.channels, blend: !pixels.opaque };
    let density = dpi.map(|dpi| dpi.round().clamp(1.0, 65535.0) as u16);
    encode(&source, quality.clamp(1, 100), density).ok_or_else(|| EngineError::internal("the JPEG file could not be written"))
}

/// A file that is being written and whose size is not known yet. It starts with the room it
/// is expected to need and, when that is not enough, takes a quarter more - not twice as much,
/// as a list of bytes would by itself: the file of a page can be tens of megabytes.
struct Growing {
    bytes: Vec<u8>,
}

impl std::io::Write for Growing {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let free = self.bytes.capacity() - self.bytes.len();
        if data.len() > free {
            let more = (self.bytes.capacity() / 4).max(64 * 1024).max(data.len() - free);
            self.bytes.reserve_exact(free + more);
        }
        self.bytes.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// How the rows of a PNG file are prepared before they are compressed.
#[derive(Clone, Copy, PartialEq)]
pub enum Rows {
    /// As they are. For pages of text and line drawings that makes smaller files than
    /// predicting each pixel from its neighbours, in less time; for a page that is a photograph
    /// the file is about a fifth larger. The first version of this application wrote the
    /// pictures of pages the same way.
    AsTheyAre,
    /// Every row in the way that suits it best. A photograph comes out at half the size or
    /// less, for half as much time again. The first version wrote the pictures it took out of
    /// a file this way.
    Predicted,
}

/// A PNG file, with alpha when the pixels have it. `expected` is the size the file will
/// probably have - that of the page before, say - or 0.
pub fn png(pixels: &Pixels, dpi: Option<f64>, expected: usize, rows: Rows) -> Outcome<Vec<u8>> {
    let failed = |error: png::EncodingError| EngineError::internal(format!("the PNG file could not be written: {error}"));
    // Without a size to go by: a page of text is a hundredth of its pixels, a photograph half.
    let room = if expected > 0 { expected + expected / 16 + 4096 } else { pixels.data.len() / 16 + 4096 };
    let mut file = Growing { bytes: Vec::with_capacity(room) };
    {
        let mut encoder = png::Encoder::new(&mut file, pixels.width, pixels.height);
        encoder.set_color(match pixels.channels {
            1 => png::ColorType::Grayscale,
            2 => png::ColorType::GrayscaleAlpha,
            3 => png::ColorType::Rgb,
            _ => png::ColorType::Rgba,
        });
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Balanced);
        encoder.set_filter(if rows == Rows::Predicted { png::Filter::MinEntropy } else { png::Filter::NoFilter });
        if let Some(dpi) = dpi {
            // Pixels per metre.
            let density = (dpi / 0.0254).round().clamp(1.0, f64::from(u32::MAX)) as u32;
            encoder.set_pixel_dims(Some(png::PixelDimensions { xppu: density, yppu: density, unit: png::Unit::Meter }));
        }
        let mut writer = encoder.write_header().map_err(failed)?;
        writer.write_image_data(&pixels.data).map_err(failed)?;
        writer.finish().map_err(failed)?;
    }
    Ok(file.bytes)
}
