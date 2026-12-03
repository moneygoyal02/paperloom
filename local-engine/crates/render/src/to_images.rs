//! PDF to JPG and PDF to PNG: every page as a picture, or the pictures a PDF holds.

use std::collections::{HashSet, VecDeque};

use hayro::hayro_interpret::font::GlyphRun;
use hayro::hayro_interpret::{
    interpret_page, BlendMode, CacheKey, ClipPath, Context as Interpreter, Device, DrawMode, DrawProps, Image, ImageData, ImageDrawProps, InterpreterCache,
    LumaData, SoftMask,
};
use hayro::kurbo::{Affine, BezPath, Rect};
use hayro::RenderCache;
use paperloom_core::options::{find, opt_bool, opt_int, opt_str, Options};
use paperloom_core::pages::parse_pages;
use paperloom_core::session::{Context, Draft, Made, Tool};
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value};

use crate::doc::{self, Round, Seen, Watch};
use crate::draw::{allowed, pixel_size, zoom_for, Canvas, Paper, Pixels};
use crate::encode::{jpeg, png, Rows, JPEG_MIME, PNG_MIME};
use crate::given;

/// A job never makes more pictures than this.
const MAX_OUTPUT_FILES: usize = 2000;
/// Pictures that are made and not yet handed over are held up to about this many bytes: small
/// ones go several at a time, a large one goes as soon as it is made.
const HELD_BYTES: usize = 8 * 1024 * 1024;
/// So many pages at most are drawn before the pictures are handed over.
const PAGES_AT_ONCE: usize = 8;

#[derive(Clone, Copy, PartialEq)]
pub enum Format {
    Jpeg,
    Png,
}

impl Format {
    fn extension(self) -> &'static str {
        match self {
            Format::Jpeg => "jpg",
            Format::Png => "png",
        }
    }

    fn mime(self) -> &'static str {
        match self {
            Format::Jpeg => JPEG_MIME,
            Format::Png => PNG_MIME,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Pages,
    Extract,
}

/// The file that is being worked on.
struct Work {
    seen: Seen,
    watch: Watch,
    /// Its place among the files of the job, counted from 0.
    index: usize,
    stem: String,
    /// The pages to go through, counted from 0.
    targets: Vec<usize>,
    /// How many of them are done.
    done: usize,
    /// Pictures of this file that have been found already.
    known: HashSet<u128>,
    /// How many pictures of this file have been saved.
    saved: usize,
    /// What has been read since the renderer last let go of what it keeps.
    round: Round,
    /// Pages that were too large for the resolution asked for, with the one they were drawn at.
    lowered: Vec<(usize, f64)>,
}

pub struct ToImages {
    format: Format,
    mode: Mode,
    dpi: f64,
    quality: u8,
    grayscale: bool,
    transparent: bool,
    minimum_side: u32,
    pages: Option<Value>,
    files: usize,
    work: Option<Work>,
    due: VecDeque<Made>,
    images: usize,
    /// What the pages are drawn on, one after the other.
    canvas: Canvas,
    /// The size of the PNG file of the page before: the next one is probably about as large.
    last_size: usize,
}

impl ToImages {
    pub fn new(options: &Options, format: Format) -> Outcome<Self> {
        let mode = if opt_str(options, "mode", "pages", Some(&["pages", "extract"]), 20)? == "extract" { Mode::Extract } else { Mode::Pages };
        let preset = match opt_str(options, "quality", "normal", Some(&["screen", "normal", "high"]), 20)?.as_str() {
            "screen" => 96,
            "high" => 300,
            _ => 150,
        };
        // A resolution that is given as a number goes before the three that have names.
        let dpi = if given(find(options, "dpi")) { opt_int(options, "dpi", preset, 36, 600)? } else { preset };
        Ok(Self {
            format,
            mode,
            dpi: dpi as f64,
            quality: opt_int(options, "jpegQuality", 88, 20, 100)? as u8,
            grayscale: opt_bool(options, "grayscale", false),
            transparent: format == Format::Png && opt_bool(options, "transparent", false),
            minimum_side: opt_int(options, "minimumSize", 32, 1, 5000)? as u32,
            pages: find(options, "pages").cloned(),
            files: 0,
            work: None,
            due: VecDeque::new(),
            images: 0,
            canvas: Canvas::new(),
            last_size: 0,
        })
    }

    /// The file of a page (`page`) or of a picture found in the file.
    fn encode(&mut self, pixels: &Pixels, dpi: Option<f64>, page: bool) -> Outcome<Vec<u8>> {
        match self.format {
            Format::Jpeg => jpeg(pixels, self.quality, dpi),
            Format::Png => {
                // Pages of one file are alike; the pictures in it need not be. A page is mostly
                // text; a picture inside a file is mostly a photograph.
                let file = png(pixels, dpi, if page { self.last_size } else { 0 }, if page { Rows::AsTheyAre } else { Rows::Predicted })?;
                if page {
                    self.last_size = file.len();
                }
                Ok(file)
            }
        }
    }

    fn held(&self) -> usize {
        self.due.iter().map(|made| made.bytes.len()).sum()
    }

    /// Draw the next pages of the file that is being worked on.
    fn draw_pages(&mut self, cx: &mut Context, work: &mut Work) -> Outcome<()> {
        if work.round.is_over() {
            work.seen.forget();
            work.round = Round::default();
        }
        let digits = work.seen.page_count().to_string().len().max(2);
        // What the renderer has learned about the fonts and pictures of the file serves for
        // the pages that are drawn in one go.
        let cache = RenderCache::new();
        let mut drawn = 0;
        while work.done < work.targets.len() && drawn < PAGES_AT_ONCE && self.held() < HELD_BYTES {
            let number = work.targets[work.done] + 1;
            let page = work.seen.page(number - 1)?;
            let zoom = zoom_for(page, self.dpi);
            let (width, height) = pixel_size(page, zoom);
            // The pixels, and about a quarter as much again for the file they become.
            if !allowed(self.canvas.needs(page, zoom) + width as usize * height as usize) {
                return Err(EngineError::new(
                    "TOO_LARGE_FOR_DEVICE",
                    format!("Page {number} of “{}” is too large to be drawn at {} dpi with the memory this device allows. Choose a lower quality.", work.seen.name, (zoom * 72.0).round()),
                )
                .with("file", work.seen.name.as_str())
                .with("page", number));
            }
            if zoom < self.dpi / 72.0 * 0.999 {
                work.lowered.push((number, (zoom * 72.0).round()));
            }
            let mut pixels = self.canvas.draw(page, &cache, &work.watch.settings, zoom, if self.transparent { Paper::Clear } else { Paper::White })?;
            work.round.read(&work.seen, number - 1);
            // A PNG file of a page on white paper needs no alpha. (A JPEG file never has one;
            // its encoder passes over it.)
            if !self.transparent && (self.format == Format::Png || self.grayscale) {
                pixels = pixels.without_alpha();
            }
            if self.grayscale {
                pixels = pixels.in_grey();
            }
            debug_assert_eq!((width, height), (pixels.width, pixels.height));
            let bytes = self.encode(&pixels, Some(zoom * 72.0), true)?;
            // The next page is drawn where this one was.
            self.canvas.take_back(pixels);
            let name = format!("{}-page-{:0digits$}.{}", work.stem, number, self.format.extension());
            self.due.push_back(Made::new(name, self.format.mime(), bytes).with("width", width).with("height", height).with("page", number));
            self.images += 1;
            work.done += 1;
            drawn += 1;
            let files = cx.expected.max(work.index + 1) as f64;
            cx.progress((work.index as f64 + 0.98 * work.done as f64 / work.targets.len() as f64) / files, &format!("Rendered page {} of {}", work.done, work.targets.len()));
        }
        Ok(())
    }

    /// Go through the next pages of the file that is being worked on for pictures.
    fn find_pictures(&mut self, cx: &mut Context, work: &mut Work) -> Outcome<()> {
        if work.round.is_over() {
            work.seen.forget();
            work.round = Round::default();
        }
        let cache = InterpreterCache::new();
        while work.done < work.targets.len() && self.due.is_empty() {
            let number = work.targets[work.done] + 1;
            let page = work.seen.page(number - 1)?;
            let mut finder = Finder { known: &mut work.known, minimum: self.minimum_side, found: Vec::new(), held: 0, left_out: false };
            let mut interpreter = Interpreter::new(Affine::IDENTITY, Rect::new(0.0, 0.0, 1.0, 1.0), &cache, work.seen.pdf.xref(), work.watch.settings.clone());
            interpret_page(page, &mut interpreter, &mut finder);
            let Finder { found, left_out, .. } = finder;
            for pixels in found {
                work.saved += 1;
                if work.saved > MAX_OUTPUT_FILES {
                    return Err(EngineError::new("LIMIT_EXCEEDED", format!("This PDF contains more than {MAX_OUTPUT_FILES} images. Split it first.")));
                }
                let (width, height) = (pixels.width, pixels.height);
                let bytes = self.encode(&pixels, None, false)?;
                drop(pixels);
                let name = format!("{}-image-{:03}.{}", work.stem, work.saved, self.format.extension());
                self.due.push_back(Made::new(name, self.format.mime(), bytes).with("width", width).with("height", height).with("page", number));
                self.images += 1;
            }
            if !left_out {
                // Everything on this page has been seen.
                work.round.read(&work.seen, number - 1);
                work.done += 1;
                cx.progress(0.95 * work.done as f64 / work.targets.len() as f64, &format!("Scanning page {} of {}", work.done, work.targets.len()));
            }
        }
        Ok(())
    }
}

/// Picks the pictures out of what a page draws. A picture that is drawn more than once, or on
/// more than one page, is taken the first time.
struct Finder<'s> {
    known: &'s mut HashSet<u128>,
    minimum: u32,
    found: Vec<Pixels>,
    /// How many bytes of pixels have been taken in this round.
    held: usize,
    /// A picture had to wait for the next round, so that not too much is held at once.
    left_out: bool,
}

/// One round takes pictures up to about this many bytes of pixels.
const PIXELS_AT_ONCE: usize = 16 * 1024 * 1024;

impl Finder<'_> {
    fn take(&mut self, key: u128, decode: impl FnOnce() -> Option<Pixels>) {
        if self.known.contains(&key) {
            return;
        }
        if self.held >= PIXELS_AT_ONCE {
            self.left_out = true;
            return;
        }
        self.known.insert(key);
        if let Some(pixels) = decode() {
            if pixels.width >= self.minimum && pixels.height >= self.minimum {
                self.held += pixels.data.len();
                self.found.push(pixels);
            }
        }
    }
}

/// The colours of a picture and its mask as pixels. A mask of another size than the picture is
/// left out, as the first version of this tool did.
pub(crate) fn combined(image: ImageData, alpha: Option<LumaData>) -> Pixels {
    let (width, height, colours, mut data) = match image {
        ImageData::Rgb(rgb) => (rgb.width, rgb.height, 3usize, rgb.data),
        ImageData::Luma(luma) => (luma.width, luma.height, 1usize, luma.data),
    };
    match alpha.filter(|alpha| alpha.width == width && alpha.height == height && alpha.data.len() * colours == data.len()) {
        Some(alpha) => {
            let count = alpha.data.len();
            let mut with_alpha = Vec::with_capacity(count * (colours + 1));
            for pixel in 0..count {
                with_alpha.extend_from_slice(&data[pixel * colours..(pixel + 1) * colours]);
                with_alpha.push(alpha.data[pixel]);
            }
            data = with_alpha;
            Pixels { width, height, channels: colours as u8 + 1, data, opaque: false }
        }
        None => Pixels { width, height, channels: colours as u8, data, opaque: true },
    }
}

impl<'a> Device<'a> for Finder<'_> {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'a>, _: &DrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode) {}
    fn draw_glyph_run(&mut self, _: &GlyphRun<'_, 'a>, _: DrawProps<'a>, _: &DrawMode) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}

    fn draw_image(&mut self, image: Image<'a, '_>, _: ImageDrawProps<'a>) {
        let key = image.cache_key();
        self.take(key, || {
            let mut pixels = None;
            match &image {
                // A mask that is painted with a colour: its shape is the picture.
                Image::Stencil(stencil) => stencil.with_stencil(|luma, _| pixels = Some(Pixels { width: luma.width, height: luma.height, channels: 1, data: luma.data, opaque: true }), None),
                Image::Raster(raster) => raster.with_rgba(|image, alpha| pixels = Some(combined(image, alpha)), None),
            }
            pixels
        });
    }
}

impl Tool for ToImages {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        let index = self.files;
        self.files += 1;
        self.last_size = 0;
        let seen = doc::open(cx, input, index)?;
        let count = seen.page_count();
        let targets = match self.mode {
            Mode::Extract => (0..count).collect(),
            Mode::Pages => {
                let all = Value::from("all");
                let wanted = self.pages.as_ref().filter(|value| given(Some(value))).unwrap_or(&all);
                let targets = parse_pages(Some(wanted), count, "pages")?;
                if self.images + targets.len() > MAX_OUTPUT_FILES {
                    return Err(EngineError::new("LIMIT_EXCEEDED", format!("This would create more than {MAX_OUTPUT_FILES} images. Choose a page range.")));
                }
                targets
            }
        };
        self.work = Some(Work { stem: stem(&seen.name), seen, watch: Watch::new(), index, targets, done: 0, known: HashSet::new(), saved: 0, round: Round::default(), lowered: Vec::new() });
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(None)
    }

    fn next_file(&mut self, cx: &mut Context) -> Outcome<Option<Made>> {
        if self.due.is_empty() {
            if let Some(mut work) = self.work.take() {
                match self.mode {
                    Mode::Pages => self.draw_pages(cx, &mut work)?,
                    Mode::Extract => self.find_pictures(cx, &mut work)?,
                }
                // A file that is done is let go, before the next one comes.
                if work.done < work.targets.len() {
                    self.work = Some(work);
                } else {
                    work.watch.tell(cx, &work.seen.name, "the pictures");
                    match work.lowered.as_slice() {
                        [] => {}
                        [(page, dpi)] => cx.note(format!("Page {page} of “{}” is very large and was drawn at {dpi} dpi instead of {}.", work.seen.name, self.dpi)),
                        pages => {
                            let lowest = pages.iter().map(|(_, dpi)| *dpi).fold(f64::INFINITY, f64::min);
                            cx.note(format!("{} pages of “{}” are very large and were drawn at less than {} dpi (the largest at {lowest} dpi).", pages.len(), work.seen.name, self.dpi));
                        }
                    }
                }
            }
        }
        Ok(self.due.pop_front())
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(EngineError::invalid("Add at least one PDF file."));
        }
        if self.images == 0 {
            let which = if self.files == 1 { "this PDF." } else { "these PDFs." };
            return Err(EngineError::new("NOTHING_TO_DO", format!("No embedded images were found in {which} Use “Page to image” to render whole pages instead.")));
        }
        Ok(vec![
            ("images".to_string(), Value::from(self.images)),
            ("mode".to_string(), Value::from(if self.mode == Mode::Pages { "pages" } else { "extract" })),
            ("dpi".to_string(), if self.mode == Mode::Pages { Value::Int(self.dpi as i64) } else { Value::Null }),
        ])
    }
}
