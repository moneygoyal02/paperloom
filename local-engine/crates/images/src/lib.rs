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
    pub samples: Packed,
    /// The transparency of each pixel, compressed with zlib; absent when the picture is opaque.
    pub alpha: Option<Packed>,
    pub dpi: (f64, f64),
}

/// The most one piece of packed bytes holds.
const PACKED_PIECE: usize = 1024 * 1024;

/// What pixels were packed into. It is gathered in pieces: one run of bytes has to be moved
/// whenever it outgrows its place, and while it is moved it is held twice - for a photograph
/// that is tens of megabytes more than the picture needs.
#[derive(Default)]
pub struct Packed {
    pieces: Vec<Vec<u8>>,
    length: usize,
}

impl Packed {
    pub fn len(&self) -> usize {
        self.length
    }

    pub fn is_empty(&self) -> bool {
        self.length == 0
    }

    /// The pieces in their order.
    pub fn pieces(&self) -> impl Iterator<Item = &[u8]> {
        self.pieces.iter().map(Vec::as_slice)
    }

    /// Everything as one run of bytes.
    pub fn into_bytes(mut self) -> Vec<u8> {
        if self.pieces.len() <= 1 {
            return self.pieces.pop().unwrap_or_default();
        }
        let mut bytes = Vec::with_capacity(self.length);
        for piece in self.pieces {
            bytes.extend_from_slice(&piece);
        }
        bytes
    }
}

impl Write for Packed {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        let mut rest = bytes;
        while !rest.is_empty() {
            if self.pieces.last().is_none_or(|piece| piece.len() == PACKED_PIECE) {
                self.pieces.push(Vec::new());
            }
            let piece = self.pieces.last_mut().expect("there is a piece with room");
            let (now, later) = rest.split_at(rest.len().min(PACKED_PIECE - piece.len()));
            if piece.capacity() - piece.len() < now.len() {
                // Room is doubled, as a list of bytes does it by itself - but never beyond what
                // a piece holds: left to itself, a piece that is filled in small portions ends
                // with room for nearly twice as much.
                let wanted = (piece.capacity() * 2).max(piece.len() + now.len()).max(4096).min(PACKED_PIECE);
                piece.reserve_exact(wanted - piece.len());
            }
            piece.extend_from_slice(now);
            rest = later;
        }
        self.length += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodeError {
    /// Not a picture this module reads, or a damaged one.
    Unreadable,
    TooManyPixels,
}

/// Packs what it is given, piece by piece.
struct Packer(ZlibEncoder<Packed>);

impl Packer {
    fn new() -> Self {
        Self(ZlibEncoder::new(Packed::default(), Compression::new(6)))
    }

    fn put(&mut self, bytes: &[u8]) {
        self.0.write_all(bytes).expect("writing to memory cannot fail");
    }

    fn finish(self) -> Packed {
        self.0.finish().expect("writing to memory cannot fail")
    }
}

fn deflate(bytes: &[u8]) -> Packed {
    let mut packer = Packer::new();
    packer.put(bytes);
    packer.finish()
}

/// So many pixels are taken apart at a time.
const PIECE: usize = 4096;

/// Pack one part of every pixel: `width` bytes of it, starting at `from`.
fn pack_part(pixels: &[u8], stride: usize, from: usize, width: usize) -> Packed {
    let mut packer = Packer::new();
    // The colours of a pixel are three bytes at most.
    let mut piece = [0u8; PIECE * 3];
    for several in pixels.chunks(PIECE * stride) {
        let mut length = 0;
        for pixel in several.chunks_exact(stride) {
            piece[length..length + width].copy_from_slice(&pixel[from..from + width]);
            length += width;
        }
        packer.put(&piece[..length]);
    }
    packer.finish()
}

/// Split interleaved pixels into colour and transparency, and pack both. The two are not laid
/// out side by side first: a photograph would be held a second time for it.
fn frame_from_pixels(width: u32, height: u32, components: u8, pixels: &[u8], has_alpha: bool, dpi: (f64, f64)) -> Frame {
    if !has_alpha {
        return Frame { width, height, components, samples: deflate(pixels), alpha: None, dpi };
    }
    let colours = components as usize;
    let stride = colours + 1;
    let samples = pack_part(pixels, stride, 0, colours);
    let opaque = pixels.chunks_exact(stride).all(|pixel| pixel[colours] == 255);
    Frame { width, height, components, samples, alpha: (!opaque).then(|| pack_part(pixels, stride, colours, 1)), dpi }
}

fn frame_from_image(image: &DynamicImage, dpi: (f64, f64)) -> Frame {
    let (width, height) = (image.width(), image.height());
    match image {
        // Stored the way a PDF takes it: packed from where it is, without a copy.
        DynamicImage::ImageLuma8(pixels) => frame_from_pixels(width, height, 1, pixels.as_raw(), false, dpi),
        DynamicImage::ImageLumaA8(pixels) => frame_from_pixels(width, height, 1, pixels.as_raw(), true, dpi),
        DynamicImage::ImageRgb8(pixels) => frame_from_pixels(width, height, 3, pixels.as_raw(), false, dpi),
        DynamicImage::ImageRgba8(pixels) => frame_from_pixels(width, height, 3, pixels.as_raw(), true, dpi),
        // Sixteen bits a colour, or numbers with a fraction: brought to eight bits first.
        other => {
            let colour = other.color();
            match (colour.has_color(), colour.has_alpha()) {
                (false, false) => frame_from_pixels(width, height, 1, other.to_luma8().as_raw(), false, dpi),
                (false, true) => frame_from_pixels(width, height, 1, other.to_luma_alpha8().as_raw(), true, dpi),
                (true, false) => frame_from_pixels(width, height, 3, other.to_rgb8().as_raw(), false, dpi),
                (true, true) => frame_from_pixels(width, height, 3, other.to_rgba8().as_raw(), true, dpi),
            }
        }
    }
}

fn check_size(width: u32, height: u32, most: u64) -> Result<(), DecodeError> {
    if width == 0 || height == 0 {
        return Err(DecodeError::Unreadable);
    }
    if u64::from(width) * u64::from(height) > most.min(MAX_PIXELS) {
        return Err(DecodeError::TooManyPixels);
    }
    Ok(())
}

/// Decode a picture file. A multi-page TIFF gives one frame per page; everything else gives one.
pub fn decode(bytes: &[u8]) -> Result<Vec<Frame>, DecodeError> {
    decode_within(bytes, MAX_PIXELS)
}

/// The same, for a device that can unpack `most` pixels of one picture at the most: a picture
/// with more is refused before any of it is unpacked.
pub fn decode_within(bytes: &[u8], most: u64) -> Result<Vec<Frame>, DecodeError> {
    match image::guess_format(bytes).map_err(|_| DecodeError::Unreadable)? {
        ImageFormat::Tiff => decode_tiff(bytes, most),
        format => {
            let (image, dpi) = unpack(bytes, format, most)?;
            Ok(vec![frame_from_image(&image, dpi)])
        }
    }
}

/// The same for a file that is given away: it is let go as soon as its pixels are unpacked, so
/// that it is not held while they are packed for the PDF.
pub fn decode_owned(bytes: Vec<u8>, most: u64) -> Result<Vec<Frame>, DecodeError> {
    match image::guess_format(&bytes).map_err(|_| DecodeError::Unreadable)? {
        // The pages of a TIFF are read one after the other, each from the file.
        ImageFormat::Tiff => decode_tiff(&bytes, most),
        format => {
            let (image, dpi) = unpack(&bytes, format, most)?;
            drop(bytes);
            Ok(vec![frame_from_image(&image, dpi)])
        }
    }
}

/// The pixels of a picture that is one frame, and the resolution it states.
fn unpack(bytes: &[u8], format: ImageFormat, most: u64) -> Result<(DynamicImage, (f64, f64)), DecodeError> {
    let dpi = match format {
        ImageFormat::Png => png_dpi(bytes),
        ImageFormat::Bmp => bmp_dpi(bytes),
        ImageFormat::WebP | ImageFormat::Gif => None,
        _ => return Err(DecodeError::Unreadable),
    }
    .unwrap_or((72.0, 72.0));
    let mut decoder = ImageReader::with_format(Cursor::new(bytes), format).into_decoder().map_err(|_| DecodeError::Unreadable)?;
    let (width, height) = decoder.dimensions();
    check_size(width, height, most)?;
    // A picture may carry the way it is to be turned, as a photo from a camera does.
    let orientation = decoder.orientation().ok();
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| DecodeError::Unreadable)?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    Ok((image, dpi))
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

fn decode_tiff(bytes: &[u8], most: u64) -> Result<Vec<Frame>, DecodeError> {
    use tiff::decoder::{Decoder, DecodingResult};
    use tiff::tags::Tag;
    use tiff::ColorType;

    let mut decoder = Decoder::new(Cursor::new(bytes)).map_err(|_| DecodeError::Unreadable)?;
    let mut frames = Vec::new();
    loop {
        let (width, height) = decoder.dimensions().map_err(|_| DecodeError::Unreadable)?;
        check_size(width, height, most)?;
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
    use js_sys::Uint8Array;
    use wasm_bindgen::prelude::*;

    use super::{DecodeError, Frame, Packed};

    /// Packed bytes as the page takes them: put together outside this module's memory, piece
    /// by piece, so that they are never held here as one run.
    fn handed_over(packed: Packed) -> Uint8Array {
        let whole = Uint8Array::new_with_length(packed.len() as u32);
        let mut position = 0u32;
        for piece in packed.pieces() {
            whole.subarray(position, position + piece.len() as u32).copy_from(piece);
            position += piece.len() as u32;
        }
        whole
    }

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
        pub fn take_samples(&mut self, index: usize) -> Uint8Array {
            handed_over(std::mem::take(&mut self.frames[index].samples))
        }

        #[wasm_bindgen(js_name = takeAlpha)]
        pub fn take_alpha(&mut self, index: usize) -> Option<Uint8Array> {
            self.frames[index].alpha.take().map(handed_over)
        }
    }

    /// Decode a picture file. Fails with the text `unreadable` or `too-many-pixels`.
    ///
    /// `most_pixels` is the most this device is to unpack of one picture; zero, or anything that
    /// is not a number, leaves the limit of the module alone.
    #[wasm_bindgen(js_name = decodeImage)]
    pub fn decode_image(bytes: Vec<u8>, most_pixels: f64) -> Result<Decoded, JsValue> {
        let most = if most_pixels >= 1.0 { most_pixels.min(super::MAX_PIXELS as f64) as u64 } else { super::MAX_PIXELS };
        match super::decode_owned(bytes, most) {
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A picture of `width` x `height` pixels as a PNG file: colours that change from pixel to pixel.
    fn png(width: u32, height: u32, alpha: Option<u8>) -> Vec<u8> {
        let mut file = Vec::new();
        if let Some(alpha) = alpha {
            let pixels = image::RgbaImage::from_fn(width, height, |x, y| image::Rgba([(x * 7) as u8, (y * 13) as u8, (x + y) as u8, if (x + y) % 5 == 0 { alpha } else { 255 }]));
            DynamicImage::ImageRgba8(pixels).write_to(&mut Cursor::new(&mut file), ImageFormat::Png).unwrap();
        } else {
            let pixels = image::RgbImage::from_fn(width, height, |x, y| image::Rgb([(x * 7) as u8, (y * 13) as u8, (x + y) as u8]));
            DynamicImage::ImageRgb8(pixels).write_to(&mut Cursor::new(&mut file), ImageFormat::Png).unwrap();
        }
        file
    }

    /// What was packed, as one run of bytes.
    fn whole(packed: &Packed) -> Vec<u8> {
        packed.pieces().flatten().copied().collect()
    }

    fn inflate(packed: &Packed) -> Vec<u8> {
        use std::io::Read;
        let mut pixels = Vec::new();
        flate2::read::ZlibDecoder::new(whole(packed).as_slice()).read_to_end(&mut pixels).unwrap();
        pixels
    }

    fn only(frames: Result<Vec<Frame>, DecodeError>) -> Frame {
        let mut frames = frames.ok().expect("the picture can be read");
        assert_eq!(frames.len(), 1);
        frames.remove(0)
    }

    #[test]
    fn colour_and_transparency_are_packed_apart() {
        // More pixels than are taken apart at a time, and not a whole number of such pieces.
        let (width, height) = (301, 47);
        assert!((width * height) as usize > PIECE * 3 && (width * height) as usize % PIECE != 0);
        let frame = only(decode(&png(width, height, Some(40))));
        assert_eq!((frame.width, frame.height, frame.components), (width, height, 3));
        let colour = inflate(&frame.samples);
        let alpha = inflate(frame.alpha.as_ref().expect("the picture is see-through in places"));
        assert_eq!(colour.len(), (width * height * 3) as usize);
        assert_eq!(alpha.len(), (width * height) as usize);
        // Every pixel is where it was, in both: the pieces were put together in their order.
        for y in 0..height {
            for x in 0..width {
                let at = (y * width + x) as usize;
                assert_eq!(&colour[at * 3..at * 3 + 3], &[(x * 7) as u8, (y * 13) as u8, (x + y) as u8], "pixel {x}, {y}");
                assert_eq!(alpha[at], if (x + y) % 5 == 0 { 40 } else { 255 }, "pixel {x}, {y}");
            }
        }
        // The same picture gives the same bytes every time, also when its file is given away:
        // results are compared by checksum.
        let again = only(decode_owned(png(width, height, Some(40)), MAX_PIXELS));
        assert_eq!(whole(&again.samples), whole(&frame.samples));
        assert_eq!(again.alpha.as_ref().map(whole), frame.alpha.as_ref().map(whole));
    }

    #[test]
    fn a_picture_that_hides_nothing_has_no_transparency() {
        let opaque = only(decode(&png(64, 64, Some(255))));
        assert!(opaque.alpha.is_none());
        let plain = only(decode(&png(64, 64, None)));
        assert!(plain.alpha.is_none());
        // With and without the unused transparency the colours are the same.
        assert_eq!(inflate(&opaque.samples), inflate(&plain.samples));
        assert_eq!(inflate(&plain.samples).len(), 64 * 64 * 3);
    }

    #[test]
    fn a_picture_with_more_pixels_than_the_device_unpacks_is_refused() {
        let file = png(100, 50, None);
        assert!(decode_within(&file, 5000).is_ok());
        assert_eq!(decode_within(&file, 4999).err(), Some(DecodeError::TooManyPixels));
        assert_eq!(decode_owned(file.clone(), 4999).err(), Some(DecodeError::TooManyPixels));
        // The limit of the module itself cannot be raised.
        assert!(decode_within(&file, u64::MAX).is_ok());
        assert_eq!(decode(b"not a picture").err(), Some(DecodeError::Unreadable));
        assert_eq!(decode_owned(b"not a picture".to_vec(), MAX_PIXELS).err(), Some(DecodeError::Unreadable));
    }

    #[test]
    fn packed_bytes_are_gathered_in_pieces_and_come_out_in_their_order() {
        let mut packed = Packed::default();
        assert!(packed.is_empty() && packed.pieces().count() == 0);
        // Written in portions that do not fit the pieces: 2.5 pieces in all.
        let bytes: Vec<u8> = (0..PACKED_PIECE * 5 / 2).map(|index| (index % 251) as u8).collect();
        for portion in bytes.chunks(300_007) {
            packed.write_all(portion).unwrap();
        }
        assert_eq!(packed.len(), bytes.len());
        let lengths: Vec<usize> = packed.pieces().map(<[u8]>::len).collect();
        assert_eq!(lengths, [PACKED_PIECE, PACKED_PIECE, PACKED_PIECE / 2]);
        // No piece keeps room for more than a piece holds, however small the portions were.
        assert!(packed.pieces.iter().all(|piece| piece.capacity() <= PACKED_PIECE));
        let mut drops = Packed::default();
        for portion in bytes.chunks(10_007) {
            drops.write_all(portion).unwrap();
        }
        assert!(drops.pieces.iter().all(|piece| piece.capacity() <= PACKED_PIECE));
        assert_eq!(whole(&drops), bytes);
        assert_eq!(whole(&packed), bytes);
        assert_eq!(packed.into_bytes(), bytes);

        // A piece that is exactly full is followed by a new one only when more comes.
        let mut full = Packed::default();
        full.write_all(&bytes[..PACKED_PIECE]).unwrap();
        assert_eq!(full.pieces().count(), 1);
        assert_eq!(full.into_bytes(), &bytes[..PACKED_PIECE]);
        assert!(Packed::default().into_bytes().is_empty());
    }
}
