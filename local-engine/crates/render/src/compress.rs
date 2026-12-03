//! Compress PDF and Optimize PDF: the same document in fewer bytes.
//!
//! Most of the size of a PDF is its pictures, and most pictures are stored larger than any
//! screen or printer can show them. A picture is made smaller in two ways: it is scaled down to
//! the resolution that is asked for, measured where the page shows it largest, and it is packed
//! again - a photograph as JPEG at the quality that is asked for. Whatever that does not make
//! smaller stays as it is, picture by picture.
//!
//! Compress PDF offers three levels; Optimize PDF every setting by itself. Text and drawings
//! are never touched. Three kinds of picture are left alone: pictures of one bit a pixel
//! (scans in black and white, which need their resolution), pictures in the colours of a
//! printing press, and pictures with a colour that is cut out.

use std::collections::{HashMap, HashSet};

use hayro::hayro_interpret::font::GlyphRun;
use hayro::hayro_interpret::pattern::Pattern;
use hayro::hayro_interpret::{
    interpret_page, BlendMode, CacheKey, ClipPath, Context as Interpreter, Device, DrawMode, DrawProps, Image, ImageData, ImageDrawProps, InterpreterCache, LumaData, Paint, SoftMask,
};
use hayro::kurbo::{Affine, BezPath, Rect as Area};
use paperloom_core::lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use paperloom_core::options::{opt_bool, opt_int, opt_str, Options};
use paperloom_core::pages::Matrix;
use paperloom_core::pdf::{compress_plain_streams, save_pdf, tidy, OpenedPdf, Sink};
use paperloom_core::seal::Seal;
use paperloom_core::session::{measure, Context, Draft, Made, Tool};
use paperloom_core::tools::one_file_only;
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value, PDF_MIME};

use crate::content::{self, Fonts, Visitor};
use crate::doc::{self, Round, Seen, Watch};
use crate::draw::{allowed, grey, Pixels};
use crate::encode::{jpeg, png, Rows};

/// A file only counts as smaller when it is so by more than writing it again can change: a
/// new identifier of another length, a number with one digit less.
const LEAST_SAVED_BYTES: f64 = 64.0;
const LEAST_SAVED_SHARE: f64 = 0.001;
/// Pictures with fewer pixels on a side, or of fewer bytes, are not worth the work.
const SMALLEST_SIDE: i64 = 48;
const SMALLEST_PICTURE: usize = 2048;
/// A picture with more pixels than this is left alone.
const MOST_PIXELS: i64 = 40_000_000;
/// A JPEG picture that is not scaled down is only packed again when it was packed at a
/// quality this much above the one that is asked for.
const CLEARLY_FINER: f64 = 10.0;
/// The sum of the step sizes a JPEG file of quality 50 has for lightness.
const STEPS_AT_50: f64 = 3688.0;

/// How pictures that are stored without loss are packed.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Lossless {
    /// Without loss again.
    Keep,
    /// Pictures in colour as JPEG, pictures in shades of grey without loss.
    Colour,
    /// All of them as JPEG.
    All,
}

/// What is done to pictures.
#[derive(Clone, Copy, Debug)]
struct Pictures {
    /// The resolution pictures are scaled down to, in dots per inch; 0 leaves it alone.
    target: f64,
    /// Pictures of a higher resolution than this are scaled down.
    above: f64,
    quality: u8,
    lossless: Lossless,
    grey: bool,
}

pub fn is_smaller(original: usize, new: usize) -> bool {
    original as f64 - new as f64 >= LEAST_SAVED_BYTES.max(original as f64 * LEAST_SAVED_SHARE)
}

fn percent_saved(original: usize, new: usize) -> f64 {
    if original == 0 {
        return 0.0;
    }
    ((original as f64 - new as f64) * 100.0 / original as f64).max(0.0).mul_add(10.0, 0.0).round() / 10.0
}

/// A receiver that only counts.
struct Counted(usize);

impl Sink for Counted {
    fn write(&mut self, bytes: &[u8]) -> Outcome<()> {
        self.0 += bytes.len();
        Ok(())
    }

    fn external(&mut self, _index: usize, length: usize) -> Outcome<()> {
        self.0 += length;
        Ok(())
    }
}

/// How large the file of this document will be, written as the session writes it.
fn size_of(document: &mut Document, protection: Option<&Seal>, cx: &mut Context) -> Outcome<usize> {
    match protection {
        // A protected file is encrypted while it is written, and the document with it: the
        // size is taken from a copy.
        Some(protection) => measure(document.clone(), Some(protection), &mut cx.env),
        None => {
            tidy(document);
            let mut counted = Counted(0);
            save_pdf(document, &mut counted)
        }
    }
}

// --------------------------------------------------------------------------- pixels

pub use paperloom_pixels::scale::scaled_down;

/// The quality a JPEG file was written with, as the common scale has it, from the step sizes
/// it brings for lightness. Nothing for a file without them.
pub fn jpeg_quality(file: &[u8]) -> Option<f64> {
    let mut position = 2;
    while position + 4 <= file.len() {
        if file[position] != 0xFF {
            return None;
        }
        let marker = file[position + 1];
        let length = usize::from(u16::from_be_bytes([file[position + 2], file[position + 3]]));
        match marker {
            // The table with the number 0 is the one for lightness.
            0xDB => {
                let mut at = position + 4;
                let end = (position + 2 + length).min(file.len());
                while at < end {
                    let (wide, number) = (file[at] >> 4, file[at] & 15);
                    let size = if wide == 0 { 64 } else { 128 };
                    let table = file.get(at + 1..at + 1 + size)?;
                    if number == 0 {
                        let sum: f64 = if wide == 0 { table.iter().map(|step| f64::from(*step)).sum() } else { table.chunks_exact(2).map(|pair| f64::from(u16::from_be_bytes([pair[0], pair[1]]))).sum() };
                        let scale = sum * 100.0 / STEPS_AT_50;
                        return Some(if scale <= 100.0 { (200.0 - scale) / 2.0 } else { 5000.0 / scale });
                    }
                    at += 1 + size;
                }
            }
            // Where the picture itself starts, the tables are over.
            0xDA | 0xD9 => return None,
            _ => {}
        }
        position += 2 + length;
    }
    None
}

/// Pixels packed without loss, the way a PNG file packs them - which is one of the ways a PDF
/// reads: every row told from the one above it, then compressed.
pub(crate) fn packed_without_loss(pixels: &Pixels) -> Outcome<Vec<u8>> {
    let file = png(pixels, None, 0, Rows::Predicted)?;
    // The file is a list of pieces; the ones named IDAT hold the packed pixels.
    let mut packed = Vec::with_capacity(file.len());
    let mut position = 8;
    while position + 8 <= file.len() {
        let length = u32::from_be_bytes([file[position], file[position + 1], file[position + 2], file[position + 3]]) as usize;
        let data = file.get(position + 8..position + 8 + length).ok_or_else(|| EngineError::internal("a picture could not be packed"))?;
        if &file[position + 4..position + 8] == b"IDAT" {
            packed.extend_from_slice(data);
        }
        position += 12 + length;
    }
    Ok(packed)
}

// --------------------------------------------------------------------------- which pictures

/// Where a document shows each of its pictures largest, in points.
#[derive(Default)]
struct Shown {
    largest: HashMap<ObjectId, (f64, f64)>,
}

impl Visitor for Shown {
    fn picture(&mut self, id: ObjectId, _picture: &Stream, placed: &Matrix) {
        let [a, b, c, d, _, _] = placed.0;
        let (width, height) = (a.hypot(b), c.hypot(d));
        let largest = self.largest.entry(id).or_insert((0.0, 0.0));
        *largest = (largest.0.max(width), largest.1.max(height));
    }

    /// Pictures are also shown by the patterns areas are filled with, by soft masks and by notes.
    fn everywhere(&self) -> bool {
        true
    }
}

/// Whether the colours of a picture are ones this tool works with: red, green and blue, or
/// shades of grey, however the file describes them. The answer is how many numbers a pixel has.
fn colours(document: &Document, space: &Object, depth: usize) -> Option<usize> {
    let (_, space) = document.dereference(space).ok()?;
    match space {
        Object::Name(name) => match name.as_slice() {
            b"DeviceRGB" | b"RGB" | b"CalRGB" => Some(3),
            b"DeviceGray" | b"G" | b"CalGray" => Some(1),
            _ => None,
        },
        Object::Array(parts) => {
            let kind = document.dereference(parts.first()?).ok()?.1.as_name().ok()?;
            match kind {
                b"CalRGB" => Some(3),
                b"CalGray" => Some(1),
                b"ICCBased" => {
                    let (_, profile) = document.dereference(parts.get(1)?).ok()?;
                    match profile.as_stream().ok()?.dict.get(b"N").ok().and_then(|count| count.as_i64().ok()) {
                        Some(3) => Some(3),
                        Some(1) => Some(1),
                        _ => None,
                    }
                }
                // A picture that names its colours by number: as the colours it names.
                b"Indexed" | b"I" if depth < 2 => colours(document, parts.get(1)?, depth + 1),
                _ => None,
            }
        }
        _ => None,
    }
}

/// What is to be done to one picture.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Plan {
    width: usize,
    height: usize,
    as_jpeg: bool,
    to_grey: bool,
    /// The picture that says where this one shows through, when it has the same size.
    mask: Option<ObjectId>,
}

/// Why a picture is left as it is.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Left {
    /// Nothing to gain, or too small to matter.
    AsGoodAsItGets,
    OneBit,
    OtherColours,
    TooLarge,
}

fn whole(dictionary: &Dictionary, document: &Document, key: &[u8]) -> Option<i64> {
    dictionary.get(key).ok().and_then(|value| document.dereference(value).ok()).and_then(|(_, value)| value.as_i64().ok())
}

/// Decide what to do with a picture that the document shows `shown` points large at most.
fn plan(document: &Document, picture: &Stream, shown: (f64, f64), wanted: &Pictures) -> Result<Plan, Left> {
    let entries = &picture.dict;
    let (Some(width), Some(height)) = (whole(entries, document, b"Width"), whole(entries, document, b"Height")) else { return Err(Left::AsGoodAsItGets) };
    if width < SMALLEST_SIDE || height < SMALLEST_SIDE || picture.content.len() < SMALLEST_PICTURE || shown.0 <= 0.0 || shown.1 <= 0.0 {
        return Err(Left::AsGoodAsItGets);
    }
    let packing: Vec<&[u8]> = picture.filters().unwrap_or_default();
    let is_stencil = entries.get(b"ImageMask").ok().and_then(|flag| flag.as_bool().ok()).unwrap_or(false);
    if is_stencil || whole(entries, document, b"BitsPerComponent") == Some(1) || packing.iter().any(|step| matches!(*step, b"CCITTFaxDecode" | b"JBIG2Decode" | b"CCF")) {
        return Err(Left::OneBit);
    }
    let lossy = packing.iter().any(|step| matches!(*step, b"DCTDecode" | b"DCT" | b"JPXDecode"));
    let cut_out = entries.has(b"Mask") || whole(entries, document, b"SMaskInData").is_some_and(|kind| kind != 0);
    let Some(numbers) = entries.get(b"ColorSpace").ok().and_then(|space| colours(document, space, 0)) else { return Err(Left::OtherColours) };
    if cut_out {
        return Err(Left::OtherColours);
    }
    if width * height > MOST_PIXELS {
        return Err(Left::TooLarge);
    }

    // The resolution the picture has where it is shown largest.
    let (across, down) = (width as f64 * 72.0 / shown.0, height as f64 * 72.0 / shown.1);
    let scale = |resolution: f64| if wanted.target > 0.0 && across.max(down) > wanted.above && resolution > wanted.target { wanted.target / resolution } else { 1.0 };
    let new_width = ((width as f64 * scale(across)).round() as usize).clamp(1, width as usize);
    let new_height = ((height as f64 * scale(down)).round() as usize).clamp(1, height as usize);
    let smaller = new_width < width as usize || new_height < height as usize;
    let to_grey = wanted.grey && numbers == 3;
    let as_jpeg = lossy || wanted.lossless == Lossless::All || (wanted.lossless == Lossless::Colour && numbers == 3 && !to_grey);
    // A picture that keeps its pixels is only packed again when that promises something.
    if !smaller && !to_grey {
        let finer = lossy && packing.len() == 1 && matches!(packing[0], b"DCTDecode" | b"DCT") && jpeg_quality(&picture.content).is_none_or(|quality| quality > f64::from(wanted.quality) + CLEARLY_FINER);
        if !(finer || (!lossy && as_jpeg)) {
            return Err(Left::AsGoodAsItGets);
        }
    }
    // The picture that says where this one shows through is scaled with it when it has the same size.
    let mask = match entries.get(b"SMask") {
        Ok(Object::Reference(id)) => match document.get_object(*id) {
            Ok(Object::Stream(mask)) if mask.dict.has(b"Matte") => return Err(Left::OtherColours),
            Ok(Object::Stream(mask)) if whole(&mask.dict, document, b"Width") == Some(width) && whole(&mask.dict, document, b"Height") == Some(height) => Some(*id),
            _ => None,
        },
        _ => None,
    };
    Ok(Plan { width: new_width, height: new_height, as_jpeg, to_grey, mask })
}

/// A picture as it goes back into the document.
struct Remade {
    id: ObjectId,
    width: usize,
    height: usize,
    grey: bool,
    as_jpeg: bool,
    packed: Vec<u8>,
    /// The same for the picture that says where this one shows through: its object and its bytes.
    mask: Option<(ObjectId, Vec<u8>)>,
}

/// Makes the pictures of a page anew while the renderer goes through the page: the renderer
/// knows how to unpack every kind of picture a PDF can hold.
struct Remaker<'p> {
    plans: &'p HashMap<ObjectId, Plan>,
    done: &'p mut HashSet<ObjectId>,
    quality: u8,
    remade: Vec<Remade>,
    /// Pictures that could not be unpacked, or for which this device has no room.
    failed: usize,
    /// The patterns and soft masks of this page that were looked into already.
    looked_into: HashSet<u128>,
}

impl Remaker<'_> {
    fn remake(&mut self, id: ObjectId, plan: &Plan, picture: ImageData, alpha: Option<LumaData>) -> Option<Remade> {
        let (width, height, mut channels, mut data) = match picture {
            ImageData::Rgb(rgb) => (rgb.width as usize, rgb.height as usize, 3usize, rgb.data),
            ImageData::Luma(luma) => (luma.width as usize, luma.height as usize, 1usize, luma.data),
        };
        if width == 0 || height == 0 || data.len() != width * height * channels {
            return None;
        }
        if plan.to_grey && channels == 3 {
            data = data.chunks_exact(3).map(|pixel| grey(pixel[0], pixel[1], pixel[2])).collect();
            channels = 1;
        }
        // The renderer may hand over fewer pixels than the file says; never more are made of them.
        let (new_width, new_height) = (plan.width.min(width), plan.height.min(height));
        if (new_width, new_height) != (width, height) {
            data = scaled_down(&data, width, height, channels, new_width, new_height);
        }
        let pixels = Pixels { width: new_width as u32, height: new_height as u32, channels: channels as u8, data, opaque: true };
        let packed = if plan.as_jpeg { jpeg(&pixels, self.quality, None).ok()? } else { packed_without_loss(&pixels).ok()? };
        drop(pixels);
        let mask = match (plan.mask, alpha) {
            (Some(mask), Some(alpha)) if alpha.width as usize == width && alpha.height as usize == height && alpha.data.len() == width * height => {
                let data = if (new_width, new_height) != (width, height) { scaled_down(&alpha.data, width, height, 1, new_width, new_height) } else { alpha.data };
                let shades = Pixels { width: new_width as u32, height: new_height as u32, channels: 1, data, opaque: true };
                Some((mask, packed_without_loss(&shades).ok()?))
            }
            // A picture that shows through, without a way to say where any more, is left as it is.
            (Some(_), _) if (new_width, new_height) != (width, height) => return None,
            _ => None,
        };
        Some(Remade { id, width: new_width, height: new_height, grey: channels == 1, as_jpeg: plan.as_jpeg, packed, mask })
    }
}

impl<'a> Remaker<'_> {
    /// The renderer hands over what a page draws by name. A pattern an area is filled with and
    /// a soft mask are drawings of their own, which whoever draws has to ask for - and they
    /// may hold pictures.
    fn look_into(&mut self, paint: Option<&Paint<'a>>, mask: Option<&SoftMask<'a>>) {
        if let Some(Paint::Pattern(pattern)) = paint {
            if let Pattern::Tiling(tiles) = pattern.as_ref() {
                if self.looked_into.insert(tiles.cache_key()) {
                    tiles.interpret(self, Affine::IDENTITY, false);
                }
            }
        }
        if let Some(mask) = mask {
            if self.looked_into.insert(mask.cache_key()) {
                mask.interpret(self);
            }
        }
    }
}

impl<'a> Device<'a> for Remaker<'_> {
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}

    fn draw_path(&mut self, _: &BezPath, props: DrawProps<'a>, _: &DrawMode) {
        self.look_into(Some(&props.paint), props.soft_mask.as_ref());
    }

    fn draw_glyph_run(&mut self, _: &GlyphRun<'_, 'a>, props: DrawProps<'a>, _: &DrawMode) {
        self.look_into(Some(&props.paint), props.soft_mask.as_ref());
    }

    fn push_transparency_group(&mut self, _: f32, mask: Option<SoftMask<'a>>, _: BlendMode) {
        self.look_into(None, mask.as_ref());
    }

    fn draw_image(&mut self, image: Image<'a, '_>, props: ImageDrawProps<'a>) {
        self.look_into(None, props.soft_mask.as_ref());
        let Image::Raster(raster) = &image else { return };
        let identity = raster.stream().obj_id();
        let id: ObjectId = (identity.obj_number, u16::try_from(identity.gen_number).unwrap_or(0));
        let Some(plan) = self.plans.get(&id) else { return };
        if !self.done.insert(id) {
            return;
        }
        // The pixels, and as much again while they are scaled and packed.
        if !allowed(raster.width() as usize * raster.height() as usize * 6) {
            self.failed += 1;
            return;
        }
        let mut unpacked: Option<(ImageData, Option<LumaData>)> = None;
        raster.with_rgba(|picture, alpha| unpacked = Some((picture, alpha)), None);
        match unpacked.and_then(|(picture, alpha)| self.remake(id, plan, picture, alpha)) {
            Some(remade) => self.remade.push(remade),
            None => self.failed += 1,
        }
    }
}

/// Put a picture that was made anew in the place of the old one - if it is smaller. The
/// answer is whether it was.
fn put_back(document: &mut Document, remade: Remade) -> bool {
    let Ok(Object::Stream(old)) = document.get_object(remade.id) else { return false };
    if remade.packed.len() + 64 >= old.content.len() {
        return false;
    }
    let renew = |old: &Dictionary, width: usize, height: usize, grey: bool, as_jpeg: bool| {
        let mut entries = old.clone();
        for key in [&b"Filter"[..], b"DecodeParms", b"Decode", b"Intent", b"Metadata", b"Length"] {
            entries.remove(key);
        }
        entries.set("Width", width as i64);
        entries.set("Height", height as i64);
        entries.set("BitsPerComponent", 8);
        entries.set("ColorSpace", if grey { "DeviceGray" } else { "DeviceRGB" });
        if as_jpeg {
            entries.set("Filter", "DCTDecode");
        } else {
            entries.set("Filter", "FlateDecode");
            entries.set("DecodeParms", dictionary! { "Predictor" => 15, "Colors" => if grey { 1 } else { 3 }, "BitsPerComponent" => 8, "Columns" => width as i64 });
        }
        entries
    };
    let entries = renew(&old.dict, remade.width, remade.height, remade.grey, remade.as_jpeg);
    document.objects.insert(remade.id, Object::Stream(Stream::new(entries, remade.packed).with_compression(false)));
    if let Some((mask, packed)) = remade.mask {
        if let Ok(Object::Stream(old)) = document.get_object(mask) {
            let entries = renew(&old.dict, remade.width, remade.height, true, false);
            document.objects.insert(mask, Object::Stream(Stream::new(entries, packed).with_compression(false)));
        }
    }
    true
}

/// What was done to the pictures of a document.
#[derive(Default)]
struct Outcomes {
    smaller: usize,
    one_bit: usize,
    other_colours: usize,
    too_large: usize,
    failed: usize,
}

impl Outcomes {
    fn tell(&self, cx: &mut Context, name: &str) {
        let pictures = |count: usize| if count == 1 { "A picture".to_string() } else { format!("{count} pictures") };
        let were = |count: usize| if count == 1 { "was" } else { "were" };
        if self.one_bit > 0 {
            cx.note(format!("{} in “{name}” of one bit a pixel - black and white, as scanners store text - {} left as stored: such pictures need their resolution.", pictures(self.one_bit), were(self.one_bit)));
        }
        if self.other_colours > 0 {
            cx.note(format!("{} in “{name}” in the colours of a printing press, or with a colour that is cut out, {} left as stored.", pictures(self.other_colours), were(self.other_colours)));
        }
        if self.too_large + self.failed > 0 {
            let count = self.too_large + self.failed;
            cx.note(format!("{} in “{name}” could not be unpacked here or {} too large for it, and {} left as stored.", pictures(count), if count == 1 { "is" } else { "are" }, were(count)));
        }
    }
}

/// Make the pictures of a document smaller. `progress` is told how far the work is, from 0 to 1.
fn shrink_pictures(seen: &mut Seen, opened: &mut OpenedPdf, wanted: &Pictures, watch: &Watch, mut progress: impl FnMut(f64)) -> Outcome<Outcomes> {
    // Where every picture is shown, and how large.
    let mut shown = Shown::default();
    let mut fonts = Fonts::default();
    for &page in &opened.pages {
        content::walk_page(&opened.document, page, &mut fonts, &mut shown);
    }
    drop(fonts);
    let mut outcomes = Outcomes::default();
    let mut plans: HashMap<ObjectId, Plan> = HashMap::new();
    for (id, largest) in shown.largest {
        let Ok(Object::Stream(picture)) = opened.document.get_object(id) else { continue };
        match plan(&opened.document, picture, largest, wanted) {
            Ok(plan) => {
                plans.insert(id, plan);
            }
            Err(Left::OneBit) => outcomes.one_bit += 1,
            Err(Left::OtherColours) => outcomes.other_colours += 1,
            Err(Left::TooLarge) => outcomes.too_large += 1,
            Err(Left::AsGoodAsItGets) => {}
        }
    }
    if plans.is_empty() {
        return Ok(outcomes);
    }

    let mut done: HashSet<ObjectId> = HashSet::new();
    let total = seen.page_count();
    let mut round = Round::default();
    for index in 0..total {
        if done.len() == plans.len() {
            break;
        }
        if round.is_over() {
            seen.forget();
            round = Round::default();
        }
        let remade = {
            let page = seen.page(index)?;
            let cache = InterpreterCache::new();
            let mut remaker = Remaker { plans: &plans, done: &mut done, quality: wanted.quality, remade: Vec::new(), failed: 0, looked_into: HashSet::new() };
            let mut interpreter = Interpreter::new(Affine::IDENTITY, Area::new(0.0, 0.0, 1.0, 1.0), &cache, seen.pdf.xref(), watch.settings.clone());
            interpret_page(page, &mut interpreter, &mut remaker);
            outcomes.failed += remaker.failed;
            remaker.remade
        };
        round.read(seen, index);
        for picture in remade {
            if put_back(&mut opened.document, picture) {
                outcomes.smaller += 1;
            }
        }
        progress((index + 1) as f64 / total as f64);
    }
    Ok(outcomes)
}

// --------------------------------------------------------------------------- Compress PDF

/// A result that is due: a document that came out smaller, or the file as it came.
enum Due {
    Smaller(Draft),
    AsItCame(Made),
}

pub struct Compress {
    level: &'static str,
    pictures: Pictures,
    files: usize,
    due: Option<Due>,
    reduced: usize,
    before: usize,
    after: usize,
}

impl Compress {
    pub fn new(options: &Options) -> Outcome<Self> {
        let (level, pictures) = match opt_str(options, "level", "recommended", Some(&["low", "recommended", "extreme"]), 20)?.as_str() {
            "low" => ("low", Pictures { target: 220.0, above: 260.0, quality: 85, lossless: Lossless::Keep, grey: false }),
            "extreme" => ("extreme", Pictures { target: 96.0, above: 110.0, quality: 48, lossless: Lossless::All, grey: false }),
            _ => ("recommended", Pictures { target: 150.0, above: 180.0, quality: 70, lossless: Lossless::Colour, grey: false }),
        };
        Ok(Self { level, pictures, files: 0, due: None, reduced: 0, before: 0, after: 0 })
    }
}

impl Tool for Compress {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        let index = self.files;
        self.files += 1;
        let original = input.bytes.len();
        let files = cx.expected.max(self.files) as f64;
        let (mut seen, mut opened, as_it_came) = doc::open_keeping(cx, input, index)?;
        cx.progress((index as f64 + 0.1) / files, &format!("Analysing {}", seen.name));
        compress_plain_streams(&mut opened.document);
        let pages = opened.pages.len();
        let watch = Watch::new();
        let name = seen.name.clone();
        let outcomes = shrink_pictures(&mut seen, &mut opened, &self.pictures, &watch, |done| cx.progress((index as f64 + 0.1 + 0.5 * done) / files, &format!("Recompressing images in {name}")))?;
        outcomes.tell(cx, &name);

        let protection = cx.keep(&opened);
        let new = size_of(&mut opened.document, protection.as_ref(), cx)?;
        let reduced = is_smaller(original, new);
        let result_name = format!("{}-compressed.pdf", stem(&name));
        self.before += original;
        if reduced {
            self.reduced += 1;
            self.after += new;
            // The file as the renderer holds it has served; it goes before the result is written.
            drop(seen);
            self.due = Some(Due::Smaller(Draft {
                name: result_name,
                document: opened.document,
                pages,
                extra: vec![("originalSize".to_string(), Value::from(original)), ("savedPercent".to_string(), Value::from(percent_saved(original, new))), ("reduced".to_string(), Value::from(true))],
                seal: protection,
            }));
        } else {
            // Never a file that is not really smaller: the file goes back as it came.
            self.after += original;
            drop(opened);
            let bytes = as_it_came.bytes(&seen).to_vec();
            self.due = Some(Due::AsItCame(
                Made::new(result_name, PDF_MIME, bytes).with("pages", pages).with("originalSize", original).with("savedPercent", 0.0).with("reduced", false),
            ));
        }
        cx.progress((index as f64 + 0.98) / files, &format!("Compressed {} of {} files", self.files, cx.expected.max(self.files)));
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        match self.due.take() {
            Some(Due::Smaller(draft)) => Ok(Some(draft)),
            other => {
                self.due = other;
                Ok(None)
            }
        }
    }

    fn next_file(&mut self, _cx: &mut Context) -> Outcome<Option<Made>> {
        match self.due.take() {
            Some(Due::AsItCame(made)) => Ok(Some(made)),
            other => {
                self.due = other;
                Ok(None)
            }
        }
    }

    fn end(&mut self, cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(EngineError::invalid("Add at least one PDF file."));
        }
        if self.reduced == 0 {
            return Err(EngineError::new(
                "NOTHING_TO_DO",
                format!("No smaller file could be produced: {} already compressed as far as this level allows. Try a stronger compression level.", if self.files == 1 { "this PDF is" } else { "these PDFs are" }),
            ));
        }
        if self.reduced < self.files {
            cx.note("Some files were already fully compressed and are returned unchanged.");
        }
        Ok(vec![
            ("level".to_string(), Value::from(self.level)),
            ("originalSize".to_string(), Value::from(self.before)),
            ("outputSize".to_string(), Value::from(self.after)),
            ("savedPercent".to_string(), Value::from(percent_saved(self.before, self.after))),
            ("files".to_string(), Value::from(self.files)),
        ])
    }
}

// --------------------------------------------------------------------------- Optimize PDF

/// Scripts inside a value, however deep they sit, are emptied.
fn silence(value: &mut Object) {
    let silence_entries = |entries: &mut Dictionary| {
        if entries.get(b"S").and_then(Object::as_name).is_ok_and(|kind| kind == b"JavaScript") {
            entries.set("JS", Object::string_literal(""));
        }
        entries.iter_mut().for_each(|(_, value)| silence(value));
    };
    match value {
        Object::Dictionary(entries) => silence_entries(entries),
        Object::Stream(stream) => silence_entries(&mut stream.dict),
        Object::Array(items) => items.iter_mut().for_each(silence),
        _ => {}
    }
}

/// What a document names apart from its pages - files that are attached to it, scripts.
fn drop_named(document: &mut Document, key: &[u8]) {
    let names = document.catalog().ok().and_then(|catalog| catalog.get(b"Names").ok()).cloned();
    match names {
        Some(Object::Reference(id)) => {
            if let Ok(names) = document.get_dictionary_mut(id) {
                names.remove(key);
            }
        }
        Some(Object::Dictionary(_)) => {
            if let Some(names) = document.catalog_mut().ok().and_then(|catalog| catalog.get_mut(b"Names").ok()).and_then(|names| names.as_dict_mut().ok()) {
                names.remove(key);
            }
        }
        _ => {}
    }
}

pub struct Optimize {
    pictures: Option<Pictures>,
    image_dpi: i64,
    remove_unused: bool,
    compress_streams: bool,
    remove_metadata: bool,
    remove_thumbnails: bool,
    remove_javascript: bool,
    remove_attachments: bool,
    remove_bookmarks: bool,
    linearize: bool,
    files: usize,
    due: Option<Draft>,
    stats: Vec<(String, Value)>,
}

impl Optimize {
    pub fn new(options: &Options) -> Outcome<Self> {
        let image_dpi = opt_int(options, "imageDpi", 150, 0, 1200)?;
        let quality = opt_int(options, "imageQuality", 75, 5, 100)? as u8;
        let grey = opt_bool(options, "grayscale", false);
        let pictures = (image_dpi > 0 || grey).then(|| Pictures {
            target: image_dpi as f64,
            above: if image_dpi > 0 { (image_dpi as f64 * 1.15).floor() + 1.0 } else { 0.0 },
            quality,
            lossless: Lossless::Colour,
            grey,
        });
        Ok(Self {
            pictures,
            image_dpi,
            remove_unused: opt_bool(options, "removeUnused", true),
            compress_streams: opt_bool(options, "compressStreams", true),
            remove_metadata: opt_bool(options, "removeMetadata", false),
            remove_thumbnails: opt_bool(options, "removeThumbnails", true),
            remove_javascript: opt_bool(options, "removeJavascript", false),
            remove_attachments: opt_bool(options, "removeAttachments", false),
            remove_bookmarks: opt_bool(options, "removeBookmarks", false),
            linearize: opt_bool(options, "linearize", false),
            files: 0,
            due: None,
            stats: Vec::new(),
        })
    }

    /// Take out what the settings ask for, apart from pictures.
    fn clean(&self, document: &mut Document, actions: &mut Vec<Value>) {
        if self.remove_metadata {
            if let Some(Object::Reference(id)) = document.trailer.remove(b"Info") {
                document.objects.remove(&id);
            }
        }
        let mut attached: Vec<ObjectId> = Vec::new();
        for (&id, object) in document.objects.iter_mut() {
            let entries = match object {
                Object::Dictionary(entries) => entries,
                Object::Stream(stream) => &mut stream.dict,
                _ => continue,
            };
            if self.remove_metadata {
                // What a document says about itself can sit on anything: a page, a picture.
                entries.remove(b"Metadata");
            }
            if self.remove_thumbnails {
                entries.remove(b"Thumb");
            }
            if self.remove_attachments {
                entries.remove(b"AF");
                if entries.get(b"Subtype").and_then(Object::as_name).is_ok_and(|kind| kind == b"FileAttachment") {
                    attached.push(id);
                }
            }
        }
        if self.remove_javascript {
            document.objects.values_mut().for_each(silence);
            drop_named(document, b"JavaScript");
            if let Ok(catalog) = document.catalog_mut() {
                catalog.remove(b"AA");
            }
        }
        if self.remove_attachments {
            for id in &attached {
                document.objects.remove(id);
            }
            drop_named(document, b"EmbeddedFiles");
            if let Ok(catalog) = document.catalog_mut() {
                catalog.remove(b"Collection");
            }
            // The pages no longer show the attachments that are gone.
            let pages: Vec<ObjectId> = document.get_pages().into_values().collect();
            for page in pages {
                let Some(list) = document.get_dictionary(page).ok().and_then(|entries| entries.get(b"Annots").ok()).and_then(|list| list.as_array().ok()) else { continue };
                let kept: Vec<Object> = list.iter().filter(|item| !matches!(item, Object::Reference(id) if attached.contains(id))).cloned().collect();
                if kept.len() != list.len() {
                    if let Ok(entries) = document.get_dictionary_mut(page) {
                        entries.set("Annots", kept);
                    }
                }
            }
        }
        for (done, action) in [
            (self.remove_metadata, "Document metadata removed"),
            (self.remove_thumbnails, "Embedded page thumbnails removed"),
            (self.remove_javascript, "JavaScript removed"),
            (self.remove_attachments, "File attachments removed"),
        ] {
            if done {
                actions.push(Value::from(action));
            }
        }
        if self.remove_bookmarks {
            let had = document.catalog_mut().ok().and_then(|catalog| catalog.remove(b"Outlines")).is_some();
            if had {
                actions.push(Value::from("Bookmarks removed"));
            }
        }
    }
}

impl Tool for Optimize {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        self.files += 1;
        let original = input.bytes.len();
        let (mut seen, opened) = doc::open_both(cx, input, 0, true)?;
        let mut opened = opened.ok_or_else(|| EngineError::internal("the document was not kept open"))?;
        let pages = opened.pages.len();
        let name = seen.name.clone();
        let mut actions: Vec<Value> = Vec::new();

        if let Some(pictures) = self.pictures {
            cx.progress(0.15, "Resampling images");
            let watch = Watch::new();
            let outcomes = shrink_pictures(&mut seen, &mut opened, &pictures, &watch, |done| cx.progress(0.15 + 0.5 * done, "Resampling images"))?;
            outcomes.tell(cx, &name);
            if self.image_dpi > 0 {
                actions.push(Value::from(format!("Images above {} dpi resampled (JPEG quality {})", self.image_dpi, pictures.quality)));
            }
            if pictures.grey {
                actions.push(Value::from("Images converted to greyscale"));
            }
        }
        drop(seen);
        self.clean(&mut opened.document, &mut actions);
        if self.remove_unused {
            actions.push(Value::from("Unused and duplicate objects removed"));
        }
        if self.compress_streams {
            compress_plain_streams(&mut opened.document);
            actions.push(Value::from("Streams compressed"));
        }
        if self.linearize {
            // Done by whoever runs the engine, with a helper of its own, once the file is written.
            actions.push(Value::from("Linearized for fast web view"));
        }

        cx.progress(0.7, "Writing the optimized PDF");
        let protection = cx.keep(&opened);
        let new = size_of(&mut opened.document, protection.as_ref(), cx)?;
        if !is_smaller(original, new) {
            cx.note("The result is not noticeably smaller than the original with these settings. The file was already compact.");
        }
        self.stats = vec![
            ("pages".to_string(), Value::from(pages)),
            ("originalSize".to_string(), Value::from(original)),
            ("outputSize".to_string(), Value::from(new)),
            ("savedPercent".to_string(), Value::from(percent_saved(original, new))),
            ("actions".to_string(), Value::List(actions)),
        ];
        self.due = Some(Draft { name: format!("{}-optimized.pdf", stem(&name)), document: opened.document, pages, extra: vec![("originalSize".to_string(), Value::from(original))], seal: protection });
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(self.due.take())
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(one_file_only());
        }
        Ok(std::mem::take(&mut self.stats))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_smaller_only_by_more_than_writing_it_again_can_change() {
        assert!(is_smaller(1_000_000, 990_000));
        assert!(!is_smaller(1_000_000, 999_999));
        assert!(!is_smaller(1_000_000, 999_500));
        assert!(is_smaller(1_000_000, 999_000));
        assert!(!is_smaller(2_000, 1_990));
        assert!(is_smaller(2_000, 1_900));
        assert!(!is_smaller(1_000, 1_000));
        assert!(!is_smaller(1_000, 1_200));
        assert_eq!((percent_saved(1000, 750), percent_saved(1000, 1200), percent_saved(0, 0), percent_saved(3, 2)), (25.0, 0.0, 0.0, 33.3));
    }

    #[test]
    fn a_picture_scaled_down_is_the_average_of_what_it_covered() {
        // Four pixels in a row become two, then one.
        assert_eq!(scaled_down(&[0, 100, 200, 250], 4, 1, 1, 2, 1), vec![50, 225]);
        assert_eq!(scaled_down(&[0, 100, 200, 250], 4, 1, 1, 1, 1), vec![138]);
        // Three become two: each takes one whole pixel and half of the middle one.
        assert_eq!(scaled_down(&[0, 90, 240], 3, 1, 1, 2, 1), vec![30, 190]);
        // Rows and colours: two rows of two pixels of three bytes become one pixel.
        assert_eq!(scaled_down(&[10, 20, 30, 30, 40, 50, 50, 60, 70, 70, 80, 90], 2, 2, 3, 1, 1), vec![40, 50, 60]);
        // A flat picture stays flat, whatever the sizes.
        let flat = vec![200u8; 37 * 23];
        assert!(scaled_down(&flat, 37, 23, 1, 11, 7).iter().all(|pixel| *pixel == 200));
        assert_eq!(scaled_down(&flat, 37, 23, 1, 37, 23), flat);
    }

    fn photograph(width: u32, height: u32, channels: u8) -> Pixels {
        let data = (0..width * height).flat_map(|pixel| (0..u32::from(channels)).map(move |channel| ((pixel * 7 + channel * 50 + (pixel / width) * 3) % 251) as u8)).collect();
        Pixels { width, height, channels, data, opaque: true }
    }

    #[test]
    fn the_quality_of_a_jpeg_file_is_read_from_its_step_sizes() {
        let picture = photograph(64, 48, 3);
        for quality in [30u8, 48, 70, 85, 95] {
            let file = jpeg(&picture, quality, None).unwrap();
            let read = jpeg_quality(&file).unwrap();
            assert!((read - f64::from(quality)).abs() <= 1.5, "written at {quality}, read as {read}");
        }
        assert_eq!(jpeg_quality(b"not a jpeg file"), None);
    }

    #[test]
    fn pixels_packed_without_loss_are_what_a_pdf_reads() {
        use std::io::Read;
        let picture = photograph(40, 30, 3);
        let packed = packed_without_loss(&picture).unwrap();
        let mut rows = Vec::new();
        flate2::read::ZlibDecoder::new(packed.as_slice()).read_to_end(&mut rows).unwrap();
        // Every row starts with the way it is told from the row above it.
        assert_eq!(rows.len(), 30 * (1 + 40 * 3));
    }

    fn picture_stream(document: &mut Document, width: i64, height: i64, extra: Dictionary, bytes: Vec<u8>) -> ObjectId {
        let mut entries = dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => width, "Height" => height, "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 };
        for (key, value) in extra.iter() {
            entries.set(key.clone(), value.clone());
        }
        document.add_object(Stream::new(entries, bytes).with_compression(false))
    }

    #[test]
    fn what_is_done_to_a_picture_follows_where_it_is_shown_and_what_it_is() {
        let mut document = Document::with_version("1.7");
        let recommended = Pictures { target: 150.0, above: 180.0, quality: 70, lossless: Lossless::Colour, grey: false };
        let file = jpeg(&photograph(64, 48, 3), 90, None).unwrap();
        let photo = picture_stream(&mut document, 2400, 1800, dictionary! { "Filter" => "DCTDecode" }, file.repeat(4));
        let get = |document: &Document, id: ObjectId| document.get_object(id).unwrap().as_stream().unwrap().clone();
        // 2400 pixels shown 6 inches wide are 400 to the inch: down to 150.
        assert_eq!(plan(&document, &get(&document, photo), (432.0, 324.0), &recommended), Ok(Plan { width: 900, height: 675, as_jpeg: true, to_grey: false, mask: None }));
        // Shown 16 inches wide they are 150 to the inch: nothing to scale, but packed finer than asked for.
        assert_eq!(plan(&document, &get(&document, photo), (1152.0, 864.0), &recommended), Ok(Plan { width: 2400, height: 1800, as_jpeg: true, to_grey: false, mask: None }));
        // Packed at the quality that is asked for already: left alone - a second run finds nothing to do.
        let modest = picture_stream(&mut document, 2400, 1800, dictionary! { "Filter" => "DCTDecode" }, jpeg(&photograph(64, 48, 3), 72, None).unwrap().repeat(4));
        assert_eq!(plan(&document, &get(&document, modest), (1152.0, 864.0), &recommended), Err(Left::AsGoodAsItGets));
        // A drawing stored without loss: as JPEG at this level, without loss at the lowest.
        let drawing = picture_stream(&mut document, 1000, 1000, dictionary! { "Filter" => "FlateDecode" }, vec![7; 5000]);
        assert_eq!(plan(&document, &get(&document, drawing), (720.0, 720.0), &recommended).map(|plan| plan.as_jpeg), Ok(true));
        let low = Pictures { target: 220.0, above: 260.0, quality: 85, lossless: Lossless::Keep, grey: false };
        assert_eq!(plan(&document, &get(&document, drawing), (720.0, 720.0), &low), Err(Left::AsGoodAsItGets));
        assert_eq!(plan(&document, &get(&document, drawing), (72.0, 72.0), &low).map(|plan| (plan.width, plan.as_jpeg)), Ok((220, false)));
        // What is left alone, and why.
        let fax = picture_stream(&mut document, 2000, 3000, dictionary! { "Filter" => "CCITTFaxDecode", "BitsPerComponent" => 1, "ColorSpace" => "DeviceGray" }, vec![7; 5000]);
        assert_eq!(plan(&document, &get(&document, fax), (500.0, 700.0), &recommended), Err(Left::OneBit));
        let press = picture_stream(&mut document, 2000, 3000, dictionary! { "Filter" => "DCTDecode", "ColorSpace" => "DeviceCMYK" }, vec![7; 5000]);
        assert_eq!(plan(&document, &get(&document, press), (500.0, 700.0), &recommended), Err(Left::OtherColours));
        let tiny = picture_stream(&mut document, 32, 32, dictionary! { "Filter" => "DCTDecode" }, vec![7; 5000]);
        assert_eq!(plan(&document, &get(&document, tiny), (5.0, 5.0), &recommended), Err(Left::AsGoodAsItGets));
        let huge = picture_stream(&mut document, 9000, 9000, dictionary! { "Filter" => "DCTDecode" }, vec![7; 5000]);
        assert_eq!(plan(&document, &get(&document, huge), (500.0, 500.0), &recommended), Err(Left::TooLarge));
    }

    #[test]
    fn the_colours_of_a_picture_are_read_however_the_file_names_them() {
        let mut document = Document::with_version("1.7");
        let profile = document.add_object(Stream::new(dictionary! { "N" => 3 }, vec![0; 16]));
        let press = document.add_object(Stream::new(dictionary! { "N" => 4 }, vec![0; 16]));
        let named = |parts: Vec<Object>| Object::Array(parts);
        assert_eq!(colours(&document, &Object::Name(b"DeviceGray".to_vec()), 0), Some(1));
        assert_eq!(colours(&document, &named(vec!["ICCBased".into(), Object::Reference(profile)]), 0), Some(3));
        assert_eq!(colours(&document, &named(vec!["ICCBased".into(), Object::Reference(press)]), 0), None);
        assert_eq!(colours(&document, &named(vec!["Indexed".into(), "DeviceRGB".into(), 255.into(), Object::string_literal("")]), 0), Some(3));
        assert_eq!(colours(&document, &Object::Name(b"DeviceCMYK".to_vec()), 0), None);
        assert_eq!(colours(&document, &named(vec!["Separation".into(), "Gold".into(), "DeviceCMYK".into()]), 0), None);
    }
}
