//! Turns a picture file into rows of pixels packed for a PDF.
//!
//! This is everything the engine needs a decoder for. It is a module of its own because most tools
//! never need it: JPEG files go into a PDF undecoded.

use std::io::{Cursor, Write};

use flate2::write::ZlibEncoder;
use flate2::Compression;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};

pub const IMAGES_VERSION: &str = concat!("paperloom-images ", env!("CARGO_PKG_VERSION"));

/// More pixels than this are refused, as a picture made to exhaust memory would have.
pub const MAX_PIXELS: u64 = 500_000_000;
/// A multi-page TIFF gives at most this many pages.
pub const MAX_FRAMES: usize = 500;

/// One decoded picture.
pub struct Frame {
    pub width: u32,
    pub height: u32,
    /// 1 for grey, 3 for red, green and blue.
    pub components: u8,
    /// The pixels, 8 bits per component, compressed with zlib.
    pub samples: Vec<u8>,
    /// The transparency of each pixel, compressed with zlib; absent when the picture is opaque.
    pub alpha: Option<Vec<u8>>,
    pub dpi: (f64, f64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodeError {
    /// Not a picture this module reads, or a damaged one.
    Unreadable,
    TooManyPixels,
}

fn deflate(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = ZlibEncoder::new(Vec::with_capacity(bytes.len() / 4 + 64), Compression::new(6));
    encoder.write_all(bytes).expect("writing to memory cannot fail");
    encoder.finish().expect("writing to memory cannot fail")
}

/// Split interleaved pixels into colour and transparency, and pack both.
fn frame_from_pixels(width: u32, height: u32, components: u8, pixels: &[u8], has_alpha: bool, dpi: (f64, f64)) -> Frame {
    if !has_alpha {
        return Frame { width, height, components, samples: deflate(pixels), alpha: None, dpi };
    }
    let stride = components as usize + 1;
    let count = pixels.len() / stride;
    let mut colour = Vec::with_capacity(count * components as usize);
    let mut alpha = Vec::with_capacity(count);
    for pixel in pixels.chunks_exact(stride) {
        colour.extend_from_slice(&pixel[..components as usize]);
        alpha.push(pixel[components as usize]);
    }
    let opaque = alpha.iter().all(|value| *value == 255);
    Frame { width, height, components, samples: deflate(&colour), alpha: (!opaque).then(|| deflate(&alpha)), dpi }
}

fn frame_from_image(image: &DynamicImage, dpi: (f64, f64)) -> Frame {
    let (width, height) = (image.width(), image.height());
    let colour = image.color();
    match (colour.has_color(), colour.has_alpha()) {
        (false, false) => frame_from_pixels(width, height, 1, image.to_luma8().as_raw(), false, dpi),
        (false, true) => frame_from_pixels(width, height, 1, image.to_luma_alpha8().as_raw(), true, dpi),
        (true, false) => frame_from_pixels(width, height, 3, image.to_rgb8().as_raw(), false, dpi),
        (true, true) => frame_from_pixels(width, height, 3, image.to_rgba8().as_raw(), true, dpi),
    }
}

fn check_size(width: u32, height: u32) -> Result<(), DecodeError> {
    if width == 0 || height == 0 {
        return Err(DecodeError::Unreadable);
    }
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(DecodeError::TooManyPixels);
    }
    Ok(())
}

/// Decode a picture file. A multi-page TIFF gives one frame per page; everything else gives one.
pub fn decode(bytes: &[u8]) -> Result<Vec<Frame>, DecodeError> {
    let format = image::guess_format(bytes).map_err(|_| DecodeError::Unreadable)?;
    match format {
        ImageFormat::Tiff => decode_tiff(bytes),
        ImageFormat::Png | ImageFormat::WebP | ImageFormat::Gif | ImageFormat::Bmp => {
            let dpi = match format {
                ImageFormat::Png => png_dpi(bytes),
                ImageFormat::Bmp => bmp_dpi(bytes),
                _ => None,
            }
            .unwrap_or((72.0, 72.0));
            let mut decoder = ImageReader::with_format(Cursor::new(bytes), format).into_decoder().map_err(|_| DecodeError::Unreadable)?;
            let (width, height) = decoder.dimensions();
            check_size(width, height)?;
            // A picture may carry the way it is to be turned, as a photo from a camera does.
            let orientation = decoder.orientation().ok();
            let mut image = DynamicImage::from_decoder(decoder).map_err(|_| DecodeError::Unreadable)?;
            if let Some(orientation) = orientation {
                image.apply_orientation(orientation);
            }
            Ok(vec![frame_from_image(&image, dpi)])
        }
        _ => Err(DecodeError::Unreadable),
    }
}

/// The resolution a PNG file states in its pHYs chunk, when it is given per metre.
fn png_dpi(bytes: &[u8]) -> Option<(f64, f64)> {
    let mut position = 8;
    while position + 12 <= bytes.len() {
        let length = u32::from_be_bytes(bytes[position..position + 4].try_into().ok()?) as usize;
        let kind = &bytes[position + 4..position + 8];
        let data = bytes.get(position + 8..position + 8 + length)?;
        match kind {
            b"pHYs" if data.len() == 9 && data[8] == 1 => {
                let x = u32::from_be_bytes(data[0..4].try_into().ok()?);
                let y = u32::from_be_bytes(data[4..8].try_into().ok()?);
                return Some((f64::from(x) * 0.0254, f64::from(y) * 0.0254));
            }
            b"IDAT" | b"IEND" => return None,
            _ => {}
        }
        position += 12 + length;
    }
    None
}

/// The resolution in the header of a BMP file, which is given per metre.
fn bmp_dpi(bytes: &[u8]) -> Option<(f64, f64)> {
    let header_size = u32::from_le_bytes(bytes.get(14..18)?.try_into().ok()?);
    if header_size < 40 {
        return None;
    }
    let x = i32::from_le_bytes(bytes.get(38..42)?.try_into().ok()?);
    let y = i32::from_le_bytes(bytes.get(42..46)?.try_into().ok()?);
    (x > 0 && y > 0).then(|| (f64::from(x) / 39.3701, f64::from(y) / 39.3701))
}

fn decode_tiff(bytes: &[u8]) -> Result<Vec<Frame>, DecodeError> {
    use tiff::decoder::{Decoder, DecodingResult};
    use tiff::tags::Tag;
    use tiff::ColorType;

    let mut decoder = Decoder::new(Cursor::new(bytes)).map_err(|_| DecodeError::Unreadable)?;
    let mut frames = Vec::new();
    loop {
        let (width, height) = decoder.dimensions().map_err(|_| DecodeError::Unreadable)?;
        check_size(width, height)?;
        let colour = decoder.colortype().map_err(|_| DecodeError::Unreadable)?;

        let unit = decoder.find_tag_unsigned::<u32>(Tag::ResolutionUnit).ok().flatten().unwrap_or(2);
        let per_inch = |value: f32| f64::from(value) * if unit == 3 { 2.54 } else { 1.0 };
        let dpi = match (decoder.get_tag_f32(Tag::XResolution), decoder.get_tag_f32(Tag::YResolution)) {
            (Ok(x), Ok(y)) if unit != 1 => (per_inch(x), per_inch(y)),
            _ => (72.0, 72.0),
        };

        // Every sample as 8 bits, in the order the file has them.
        let samples: Vec<u8> = match decoder.read_image().map_err(|_| DecodeError::Unreadable)? {
            DecodingResult::U8(values) => values,
            DecodingResult::U16(values) => values.into_iter().map(|value| (value >> 8) as u8).collect(),
            _ => return Err(DecodeError::Unreadable),
        };
        let pixel_count = width as usize * height as usize;
        let frame = match colour {
            ColorType::Gray(8 | 16) if samples.len() == pixel_count => frame_from_pixels(width, height, 1, &samples, false, dpi),
            ColorType::GrayA(8 | 16) if samples.len() == pixel_count * 2 => frame_from_pixels(width, height, 1, &samples, true, dpi),
            ColorType::RGB(8 | 16) if samples.len() == pixel_count * 3 => frame_from_pixels(width, height, 3, &samples, false, dpi),
            ColorType::RGBA(8 | 16) if samples.len() == pixel_count * 4 => frame_from_pixels(width, height, 3, &samples, true, dpi),
            ColorType::Gray(1) => {
                // One bit per pixel, each row starting on a new byte: the usual form of a fax.
                let row_bytes = (width as usize).div_ceil(8);
                if samples.len() < row_bytes * height as usize {
                    return Err(DecodeError::Unreadable);
                }
                let mut pixels = Vec::with_capacity(pixel_count);
                for row in samples.chunks_exact(row_bytes).take(height as usize) {
                    for column in 0..width as usize {
                        let bit = row[column / 8] >> (7 - column % 8) & 1;
                        pixels.push(if bit == 1 { 255 } else { 0 });
                    }
                }
                frame_from_pixels(width, height, 1, &pixels, false, dpi)
            }
            _ => return Err(DecodeError::Unreadable),
        };
        frames.push(frame);

        if frames.len() >= MAX_FRAMES || !decoder.more_images() {
            break;
        }
        decoder.next_image().map_err(|_| DecodeError::Unreadable)?;
    }
    Ok(frames)
}

// --------------------------------------------------------------------------- browser interface

#[cfg(target_arch = "wasm32")]
mod browser {
    use wasm_bindgen::prelude::*;

    use super::{DecodeError, Frame};

    /// The frames of one picture file. Pixel data is handed over once and then let go.
    #[wasm_bindgen]
    pub struct Decoded {
        frames: Vec<Frame>,
    }

    #[wasm_bindgen]
    impl Decoded {
        #[wasm_bindgen(js_name = frameCount)]
        pub fn frame_count(&self) -> usize {
            self.frames.len()
        }

        pub fn width(&self, index: usize) -> u32 {
            self.frames[index].width
        }

        pub fn height(&self, index: usize) -> u32 {
            self.frames[index].height
        }

        pub fn components(&self, index: usize) -> u8 {
            self.frames[index].components
        }

        #[wasm_bindgen(js_name = dpiX)]
        pub fn dpi_x(&self, index: usize) -> f64 {
            self.frames[index].dpi.0
        }

        #[wasm_bindgen(js_name = dpiY)]
        pub fn dpi_y(&self, index: usize) -> f64 {
            self.frames[index].dpi.1
        }

        #[wasm_bindgen(js_name = takeSamples)]
        pub fn take_samples(&mut self, index: usize) -> Vec<u8> {
            std::mem::take(&mut self.frames[index].samples)
        }

        #[wasm_bindgen(js_name = takeAlpha)]
        pub fn take_alpha(&mut self, index: usize) -> Option<Vec<u8>> {
            self.frames[index].alpha.take()
        }
    }

    /// Decode a picture file. Fails with the text `unreadable` or `too-many-pixels`.
    #[wasm_bindgen(js_name = decodeImage)]
    pub fn decode_image(bytes: &[u8]) -> Result<Decoded, JsValue> {
        match super::decode(bytes) {
            Ok(frames) => Ok(Decoded { frames }),
            Err(DecodeError::Unreadable) => Err(JsValue::from_str("unreadable")),
            Err(DecodeError::TooManyPixels) => Err(JsValue::from_str("too-many-pixels")),
        }
    }

    #[wasm_bindgen(js_name = imagesVersion)]
    pub fn images_version() -> String {
        super::IMAGES_VERSION.to_string()
    }
}
