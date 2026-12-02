//! Images to PDF: every picture becomes a page.
//!
//! A JPEG file is put into the PDF as it is, without decoding it and without losing anything;
//! the way a camera says it was held is honoured by turning the picture on the page. Every other
//! format arrives here already decoded, from the separate decoder module, as rows of pixels.

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};

use crate::error::{EngineError, Outcome};
use crate::host::Env;
use crate::options::{opt_bool, opt_str, Options};
use crate::pdf::{new_file_id, real};
use crate::session::{Context, Draft, Picture, Tool};
use crate::{stem, InputFile, Value};

/// The longest side a PDF page may have, in points.
pub const MAX_PAGE_SIDE: f64 = 14400.0;
/// More pixels than this are refused, as a picture made to exhaust memory would have.
pub const MAX_PIXELS: u64 = 500_000_000;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PageSize {
    /// The page takes the size of the picture.
    Fit,
    /// A paper size in points, portrait.
    Paper(f64, f64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Orientation {
    Auto,
    Portrait,
    Landscape,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageOptions {
    pub page_size: PageSize,
    pub orientation: Orientation,
    pub margin: f64,
    pub merge: bool,
}

impl ImageOptions {
    pub fn from_options(options: &Options) -> Outcome<Self> {
        let page_size = match opt_str(options, "pageSize", "fit", Some(&["fit", "a4", "letter", "a3", "a5", "legal"]), 20)?.as_str() {
            "a3" => PageSize::Paper(841.89, 1190.55),
            "a4" => PageSize::Paper(595.28, 841.89),
            "a5" => PageSize::Paper(419.53, 595.28),
            "letter" => PageSize::Paper(612.0, 792.0),
            "legal" => PageSize::Paper(612.0, 1008.0),
            _ => PageSize::Fit,
        };
        let orientation = match opt_str(options, "orientation", "auto", Some(&["auto", "portrait", "landscape"]), 20)?.as_str() {
            "portrait" => Orientation::Portrait,
            "landscape" => Orientation::Landscape,
            _ => Orientation::Auto,
        };
        let margin = match opt_str(options, "margin", "none", Some(&["none", "small", "big"]), 20)?.as_str() {
            "small" => 20.0,
            "big" => 50.0,
            _ => 0.0,
        };
        Ok(Self { page_size, orientation, margin, merge: opt_bool(options, "merge", true) })
    }
}

/// A decoded picture: rows of pixels, already packed for the PDF.
#[derive(Clone)]
pub struct RasterFrame {
    pub width: u32,
    pub height: u32,
    /// 1 for grey, 3 for red, green and blue.
    pub components: u8,
    /// The pixels, 8 bits per component, compressed with zlib.
    pub samples: Vec<u8>,
    /// The transparency of each pixel, 8 bits, compressed with zlib; absent for an opaque picture.
    pub alpha: Option<Vec<u8>>,
    /// Pixels per inch, horizontally and vertically.
    pub dpi: (f64, f64),
}

/// What the header of a JPEG file says.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct JpegInfo {
    pub width: u32,
    pub height: u32,
    pub components: u8,
    /// How the camera was held, 1 to 8 as in EXIF; 1 is upright.
    pub orientation: u8,
    pub dpi: (f64, f64),
    /// Written by Adobe software: a four-colour picture is then stored inverted.
    pub adobe: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JpegProblem {
    NotJpeg,
    /// Cut off, or its structure is broken.
    Damaged,
    /// A valid file of a kind a PDF cannot hold as it is (lossless, arithmetic coding, 12 bits).
    NeedsDecoding,
}

pub fn is_jpeg(bytes: &[u8]) -> bool {
    bytes.len() > 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF
}

fn be16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(*bytes.get(at)?) << 8 | u32::from(*bytes.get(at + 1)?))
}

/// Read the header of a JPEG file without decoding the picture.
pub fn inspect_jpeg(bytes: &[u8]) -> Result<JpegInfo, JpegProblem> {
    if !is_jpeg(bytes) {
        return Err(JpegProblem::NotJpeg);
    }
    let mut position = 2;
    let mut frame: Option<(u32, u32, u8)> = None;
    let mut orientation = 1u8;
    let mut jfif_dpi: Option<(f64, f64)> = None;
    let mut exif_dpi: Option<(f64, f64)> = None;
    let mut adobe = false;

    loop {
        if *bytes.get(position).ok_or(JpegProblem::Damaged)? != 0xFF {
            return Err(JpegProblem::Damaged);
        }
        while bytes.get(position + 1) == Some(&0xFF) {
            position += 1; // fill bytes before a marker
        }
        let marker = *bytes.get(position + 1).ok_or(JpegProblem::Damaged)?;
        position += 2;
        match marker {
            0x01 | 0xD0..=0xD7 => continue, // markers without a segment
            0xD8 => continue,
            0xD9 => return Err(JpegProblem::Damaged), // the end before any picture data
            _ => {}
        }
        let length = be16(bytes, position).ok_or(JpegProblem::Damaged)? as usize;
        if length < 2 || position + length > bytes.len() {
            return Err(JpegProblem::Damaged);
        }
        let segment = &bytes[position + 2..position + length];
        match marker {
            0xE0 if segment.starts_with(b"JFIF\0") && segment.len() >= 12 => {
                let (x, y) = (be16(segment, 8).unwrap_or(0) as f64, be16(segment, 10).unwrap_or(0) as f64);
                jfif_dpi = match segment[7] {
                    1 => Some((x, y)),
                    2 => Some((x * 2.54, y * 2.54)),
                    _ => None,
                };
            }
            0xE1 if segment.starts_with(b"Exif\0\0") => {
                let (found_orientation, found_dpi) = read_exif(&segment[6..]);
                orientation = found_orientation.unwrap_or(orientation);
                exif_dpi = found_dpi.or(exif_dpi);
            }
            0xEE if segment.starts_with(b"Adobe") => adobe = true,
            0xC0 | 0xC1 | 0xC2 => {
                if segment.len() < 6 {
                    return Err(JpegProblem::Damaged);
                }
                if segment[0] != 8 {
                    return Err(JpegProblem::NeedsDecoding);
                }
                let height = be16(segment, 1).unwrap_or(0);
                let width = be16(segment, 3).unwrap_or(0);
                frame = Some((width, height, segment[5]));
            }
            // Lossless, hierarchical and arithmetic-coded pictures: valid, but not for a PDF as they are.
            0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF => return Err(JpegProblem::NeedsDecoding),
            0xDA => break, // the picture data starts here
            _ => {}
        }
        position += length;
    }

    let (width, height, components) = frame.ok_or(JpegProblem::Damaged)?;
    if width == 0 || height == 0 {
        return Err(JpegProblem::Damaged);
    }
    if !matches!(components, 1 | 3 | 4) {
        return Err(JpegProblem::NeedsDecoding);
    }
    // Picture data never contains the end marker, so a file without one after this point was cut off.
    if !bytes[position..].windows(2).any(|pair| pair == [0xFF, 0xD9]) {
        return Err(JpegProblem::Damaged);
    }

    let dpi = usable_dpi(jfif_dpi.or(exif_dpi));
    Ok(JpegInfo { width, height, components, orientation, dpi, adobe })
}

/// A resolution that makes sense, or the 72 pixels per inch every program assumes.
pub fn usable_dpi(dpi: Option<(f64, f64)>) -> (f64, f64) {
    match dpi {
        Some((x, y)) if (36.0..=2400.0).contains(&x) && (36.0..=2400.0).contains(&y) => (x, y),
        _ => (72.0, 72.0),
    }
}

/// The orientation and the resolution from an EXIF block (a small TIFF file).
fn read_exif(tiff: &[u8]) -> (Option<u8>, Option<(f64, f64)>) {
    let little = match tiff.get(..2) {
        Some(b"II") => true,
        Some(b"MM") => false,
        _ => return (None, None),
    };
    let u16_at = |at: usize| -> Option<u32> {
        let pair = tiff.get(at..at + 2)?;
        Some(if little { u32::from(pair[0]) | u32::from(pair[1]) << 8 } else { u32::from(pair[0]) << 8 | u32::from(pair[1]) })
    };
    let u32_at = |at: usize| -> Option<u32> {
        let quad = tiff.get(at..at + 4)?;
        Some(if little { u32::from_le_bytes(quad.try_into().ok()?) } else { u32::from_be_bytes(quad.try_into().ok()?) })
    };
    if u16_at(2) != Some(42) {
        return (None, None);
    }
    let Some(directory) = u32_at(4).map(|offset| offset as usize) else { return (None, None) };
    let Some(count) = u16_at(directory) else { return (None, None) };

    let mut orientation = None;
    let mut resolution: Option<f64> = None;
    let mut unit = 2u32; // inches unless the file says centimetres
    for index in 0..count.min(512) as usize {
        let entry = directory + 2 + index * 12;
        let (Some(tag), Some(kind)) = (u16_at(entry), u16_at(entry + 2)) else { break };
        match (tag, kind) {
            (0x0112, 3) => orientation = u16_at(entry + 8).filter(|value| (1..=8).contains(value)).map(|value| value as u8),
            (0x0128, 3) => unit = u16_at(entry + 8).unwrap_or(2),
            (0x011A, 5) => {
                let ratio = u32_at(entry + 8).map(|offset| offset as usize).and_then(|offset| Some((u32_at(offset)?, u32_at(offset + 4)?)));
                if let Some((numerator, denominator)) = ratio.filter(|(_, denominator)| *denominator != 0) {
                    resolution = Some(f64::from(numerator) / f64::from(denominator));
                }
            }
            _ => {}
        }
    }
    let dpi = resolution.map(|value| if unit == 3 { value * 2.54 } else { value }).map(|value| (value, value));
    (orientation, dpi)
}

pub fn unreadable_image(name: &str, index: usize) -> EngineError {
    EngineError::new("CORRUPT_FILE", format!("“{name}” is not a readable image. It may be damaged.")).with("file", name).with("index", index)
}

pub fn too_many_pixels(name: &str) -> EngineError {
    EngineError::new("LIMIT_EXCEEDED", format!("“{name}” has too many pixels to convert safely.")).with("file", name)
}

/// A number as it is written into a page: up to four decimals, no trailing zeros.
fn number(value: f64) -> String {
    let rounded = (value * 10_000.0).round() / 10_000.0;
    let mut text = format!("{rounded:.4}");
    while text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    if text == "-0" {
        text = "0".to_string();
    }
    text
}

/// The matrix that draws a picture into the rectangle at (`x`, `y`) of `width` x `height`,
/// turned or mirrored as the EXIF orientation asks.
pub fn placement(orientation: u8, x: f64, y: f64, width: f64, height: f64) -> [f64; 6] {
    match orientation {
        2 => [-width, 0.0, 0.0, height, x + width, y],
        3 => [-width, 0.0, 0.0, -height, x + width, y + height],
        4 => [width, 0.0, 0.0, -height, x, y + height],
        5 => [0.0, -height, -width, 0.0, x + width, y + height],
        6 => [0.0, -height, width, 0.0, x, y + height],
        7 => [0.0, height, width, 0.0, x, y],
        8 => [0.0, height, -width, 0.0, x + width, y],
        _ => [width, 0.0, 0.0, height, x, y],
    }
}

/// A PDF being put together page by page.
struct Builder {
    document: Document,
    pages_id: ObjectId,
    pages: Vec<ObjectId>,
}

impl Builder {
    fn new() -> Self {
        let mut document = Document::with_version("1.7");
        let pages_id = document.new_object_id();
        Self { document, pages_id, pages: Vec::new() }
    }

    /// Add a page that shows `image`. `pixels` and `dpi` describe the picture as it is to be seen,
    /// that is after it has been turned.
    fn add_page(&mut self, image: ObjectId, pixels: (f64, f64), dpi: (f64, f64), orientation: u8, options: &ImageOptions) {
        let margin = options.margin;
        let (page_width, page_height, x, y, width, height) = match options.page_size {
            PageSize::Fit => {
                let width = pixels.0 * 72.0 / dpi.0;
                let height = pixels.1 * 72.0 / dpi.1;
                let limit = MAX_PAGE_SIDE - 2.0 * margin;
                let shrink = (limit / width).min(limit / height).min(1.0);
                let (width, height) = ((width * shrink).max(3.0), (height * shrink).max(3.0));
                (width + 2.0 * margin, height + 2.0 * margin, margin, margin, width, height)
            }
            PageSize::Paper(short, long) => {
                let landscape = match options.orientation {
                    Orientation::Auto => pixels.0 > pixels.1,
                    Orientation::Landscape => true,
                    Orientation::Portrait => false,
                };
                let (page_width, page_height) = if landscape { (long, short) } else { (short, long) };
                let scale = ((page_width - 2.0 * margin) / pixels.0).min((page_height - 2.0 * margin) / pixels.1);
                let (width, height) = (pixels.0 * scale, pixels.1 * scale);
                (page_width, page_height, (page_width - width) / 2.0, (page_height - height) / 2.0, width, height)
            }
        };

        let matrix = placement(orientation, x, y, width, height);
        let drawing = format!("q {} cm /Im0 Do Q", matrix.map(number).join(" "));
        let content = self.document.add_object(Stream::new(Dictionary::new(), drawing.into_bytes()));
        let page = self.document.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => self.pages_id,
            "MediaBox" => vec![real(0.0), real(0.0), real(page_width), real(page_height)],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => image } },
            "Contents" => content,
        });
        self.pages.push(page);
    }

    fn finish(mut self, env: &mut Env) -> (Document, usize) {
        let count = self.pages.len();
        self.document.objects.insert(
            self.pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => self.pages.iter().map(|&page| Object::Reference(page)).collect::<Vec<_>>(),
                "Count" => count as i64,
            }),
        );
        let catalog = self.document.add_object(dictionary! { "Type" => "Catalog", "Pages" => self.pages_id });
        self.document.trailer.set("Root", catalog);
        self.document.trailer.set("ID", new_file_id(env));
        (self.document, count)
    }
}

/// An image as a PDF holds it: the picture itself, and a mask where it is transparent.
pub fn image_object(document: &mut Document, frame: RasterFrame) -> ObjectId {
    let mut dictionary = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Image",
        "Width" => i64::from(frame.width),
        "Height" => i64::from(frame.height),
        "ColorSpace" => if frame.components == 1 { "DeviceGray" } else { "DeviceRGB" },
        "BitsPerComponent" => 8,
        "Filter" => "FlateDecode",
    };
    if let Some(alpha) = frame.alpha {
        let mask = document.add_object(
            Stream::new(
                dictionary! {
                    "Type" => "XObject",
                    "Subtype" => "Image",
                    "Width" => i64::from(frame.width),
                    "Height" => i64::from(frame.height),
                    "ColorSpace" => "DeviceGray",
                    "BitsPerComponent" => 8,
                    "Filter" => "FlateDecode",
                },
                alpha,
            )
            .with_compression(false),
        );
        dictionary.set("SMask", mask);
    }
    document.add_object(Stream::new(dictionary, frame.samples).with_compression(false))
}

/// A JPEG file as a PDF holds it: the file as it is. `None` for a file a PDF cannot hold.
pub fn jpeg_object(document: &mut Document, bytes: Vec<u8>) -> Option<(ObjectId, JpegInfo)> {
    let info = inspect_jpeg(&bytes).ok()?;
    let color_space = match info.components {
        1 => "DeviceGray",
        3 => "DeviceRGB",
        _ => "DeviceCMYK",
    };
    let mut dictionary = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Image",
        "Width" => i64::from(info.width),
        "Height" => i64::from(info.height),
        "ColorSpace" => color_space,
        "BitsPerComponent" => 8,
        "Filter" => "DCTDecode",
    };
    if info.components == 4 && info.adobe {
        dictionary.set("Decode", (0..4).flat_map(|_| [Object::Integer(1), Object::Integer(0)]).collect::<Vec<_>>());
    }
    Some((document.add_object(Stream::new(dictionary, bytes).with_compression(false)), info))
}

/// True when the frames a decoder handed over can be used.
pub fn check_frames(name: &str, index: usize, frames: &[RasterFrame]) -> Outcome<()> {
    if frames.is_empty() {
        return Err(unreadable_image(name, index));
    }
    for frame in frames {
        if frame.width == 0 || frame.height == 0 || !matches!(frame.components, 1 | 3) {
            return Err(unreadable_image(name, index));
        }
        if u64::from(frame.width) * u64::from(frame.height) > MAX_PIXELS {
            return Err(too_many_pixels(name));
        }
    }
    Ok(())
}

/// Pictures are added one at a time, in the order of the pages.
pub struct Images {
    options: ImageOptions,
    combined: Option<Builder>,
    combined_pages: Option<usize>,
    due: Option<Draft>,
    sources: usize,
    first_name: Option<String>,
}

impl Images {
    pub fn new(options: &Options) -> Outcome<Self> {
        let options = ImageOptions::from_options(options)?;
        Ok(Self { options, combined: options.merge.then(Builder::new), combined_pages: None, due: None, sources: 0, first_name: None })
    }

    fn add_source(&mut self, cx: &mut Context, name: &str, add_pages: impl FnOnce(&mut Builder, &ImageOptions)) {
        if self.first_name.is_none() {
            self.first_name = Some(name.to_string());
        }
        match self.combined.as_mut() {
            Some(builder) => add_pages(builder, &self.options),
            None => {
                let mut builder = Builder::new();
                add_pages(&mut builder, &self.options);
                let (document, pages) = builder.finish(&mut cx.env);
                self.due = Some(Draft::new(format!("{}.pdf", stem(name)), document, pages));
            }
        }
        self.sources += 1;
        let total = cx.expected.max(self.sources);
        cx.progress(0.92 * self.sources as f64 / total as f64, &format!("Added {} of {} images", self.sources, total));
    }
}

impl Tool for Images {
    /// A JPEG file, which goes into the PDF as it is.
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        let info = inspect_jpeg(&input.bytes).map_err(|_| unreadable_image(&input.name, self.sources))?;
        if u64::from(info.width) * u64::from(info.height) > MAX_PIXELS {
            return Err(too_many_pixels(&input.name));
        }
        let sideways = matches!(info.orientation, 5..=8);
        let (pixels, dpi) = if sideways {
            ((f64::from(info.height), f64::from(info.width)), (info.dpi.1, info.dpi.0))
        } else {
            ((f64::from(info.width), f64::from(info.height)), info.dpi)
        };
        let (name, bytes) = (input.name, input.bytes);
        self.add_source(cx, &name, |builder, options| {
            if let Some((image, _)) = jpeg_object(&mut builder.document, bytes) {
                builder.add_page(image, pixels, dpi, info.orientation, options);
            }
        });
        Ok(())
    }

    /// A picture that the decoder module has turned into pixels; several frames give several pages.
    fn picture(&mut self, cx: &mut Context, name: &str, picture: Picture) -> Outcome<()> {
        let frames = match picture {
            Picture::Frames(frames) => frames,
            Picture::Jpeg(bytes) => return self.add(cx, InputFile { name: name.to_string(), bytes, password: None }),
        };
        check_frames(name, self.sources, &frames)?;
        self.add_source(cx, name, |builder, options| {
            for frame in frames {
                let (size, dpi) = ((f64::from(frame.width), f64::from(frame.height)), usable_dpi(Some(frame.dpi)));
                let image = image_object(&mut builder.document, frame);
                builder.add_page(image, size, dpi, 1, options);
            }
        });
        Ok(())
    }

    fn next(&mut self, cx: &mut Context) -> Outcome<Option<Draft>> {
        if let Some(draft) = self.due.take() {
            return Ok(Some(draft));
        }
        if !cx.complete || self.sources == 0 {
            return Ok(None);
        }
        let Some(builder) = self.combined.take() else { return Ok(None) };
        let (document, pages) = builder.finish(&mut cx.env);
        self.combined_pages = Some(pages);
        let name = if self.sources == 1 { format!("{}.pdf", stem(self.first_name.as_deref().unwrap_or("images"))) } else { "images.pdf".to_string() };
        Ok(Some(Draft::new(name, document, pages)))
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.sources == 0 {
            return Err(EngineError::invalid("Add at least one image."));
        }
        let mut stats = Vec::new();
        if let Some(pages) = self.combined_pages {
            stats.push(("pages".to_string(), Value::from(pages)));
        }
        stats.push(("images".to_string(), Value::from(self.sources)));
        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_briefly() {
        assert_eq!(number(595.28), "595.28");
        assert_eq!(number(3.0), "3");
        assert_eq!(number(-0.00001), "0");
        assert_eq!(number(0.123456), "0.1235");
    }

    #[test]
    fn a_sideways_picture_is_turned_to_the_right() {
        // Orientation 6: the top row of the stored picture is the right edge of the picture as seen.
        let matrix = placement(6, 10.0, 20.0, 600.0, 800.0);
        let point = |u: f64, v: f64| (matrix[0] * u + matrix[2] * v + matrix[4], matrix[1] * u + matrix[3] * v + matrix[5]);
        assert_eq!(point(0.0, 1.0), (610.0, 820.0), "stored top left goes to the top right");
        assert_eq!(point(1.0, 1.0), (610.0, 20.0), "stored top right goes to the bottom right");
        assert_eq!(point(0.0, 0.0), (10.0, 820.0), "stored bottom left goes to the top left");
    }

    #[test]
    fn broken_and_foreign_files_are_told_apart() {
        assert_eq!(inspect_jpeg(b"%PDF-1.7"), Err(JpegProblem::NotJpeg));
        assert_eq!(inspect_jpeg(&[0xFF, 0xD8, 0xFF, 0xE0, 0x00]), Err(JpegProblem::Damaged));
    }
}
