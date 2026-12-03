//! Flatten PDF, to images: every page becomes a picture of itself.
//!
//! What the page showed - its text, its drawings, its annotations and the fields of its form -
//! is one picture afterwards. Nothing of it can be selected, searched, edited or taken out
//! again; that is the point.

use hayro::RenderCache;
use paperloom_core::images::jpeg_object;
use paperloom_core::lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use paperloom_core::options::Options;
use paperloom_core::pdf::{new_file_id, real};
use paperloom_core::session::{Context, Draft, Tool};
use paperloom_core::{stem, EngineError, InputFile, Outcome, Value};
use paperloom_edit::bake::{count, Wanted};

use crate::doc::{self, Round, Watch};
use crate::draw::{allowed, pixel_size, shown_size, zoom_for, Canvas, Paper};
use crate::encode::jpeg;

/// The quality of the pictures, of 100: what the first version of this application used.
const QUALITY: u8 = 88;
/// So many pages at most are drawn before the renderer may let go of what it keeps.
const PAGES_AT_ONCE: usize = 8;

pub struct FlattenToImages {
    wanted: Wanted,
    files: usize,
    due: Option<Draft>,
    annotations: usize,
    widgets: usize,
    /// What the pages are drawn on, one after the other.
    canvas: Canvas,
}

impl FlattenToImages {
    pub fn new(options: &Options) -> Outcome<Self> {
        Ok(Self { wanted: Wanted::new(options)?, files: 0, due: None, annotations: 0, widgets: 0, canvas: Canvas::new() })
    }
}

/// A page that shows one picture and nothing else.
fn picture_page(document: &mut Document, parent: ObjectId, image: ObjectId, width: f64, height: f64) -> ObjectId {
    let drawing = format!("q {} 0 0 {} 0 0 cm /Im0 Do Q", paperloom_core::pages::short_number(width), paperloom_core::pages::short_number(height));
    let content = document.add_object(Stream::new(Dictionary::new(), drawing.into_bytes()));
    document.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => parent,
        "MediaBox" => vec![real(0.0), real(0.0), real(width), real(height)],
        "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => image } },
        "Contents" => content,
    })
}

impl Tool for FlattenToImages {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        let index = self.files;
        self.files += 1;
        // The core's document is only looked at for what the file has that is flattened here;
        // then it goes, and the renderer alone holds the file.
        let (mut seen, opened) = doc::open_both(cx, input, index, true)?;
        let counted = opened.map(|opened| count(&opened.document, &opened.pages)).unwrap_or_default();
        let watch = Watch::new();
        let total = seen.page_count();
        let files = cx.expected.max(index + 1) as f64;

        let mut document = Document::with_version("1.7");
        let tree = document.new_object_id();
        let mut pages: Vec<ObjectId> = Vec::with_capacity(total);
        let mut lowered: Vec<(usize, f64)> = Vec::new();
        let mut round = Round::default();
        while pages.len() < total {
            if round.is_over() {
                seen.forget();
                round = Round::default();
            }
            // What the renderer has learned about the fonts and pictures of the file serves
            // for the pages that are drawn in one go.
            let cache = RenderCache::new();
            let mut drawn = 0;
            while pages.len() < total && drawn < PAGES_AT_ONCE {
                let number = pages.len() + 1;
                let page = seen.page(number - 1)?;
                let zoom = zoom_for(page, self.wanted.dpi);
                let (width, height) = pixel_size(page, zoom);
                // The pixels, and about a quarter as much again for the picture they become.
                if !allowed(self.canvas.needs(page, zoom) + width as usize * height as usize) {
                    return Err(EngineError::new(
                        "TOO_LARGE_FOR_DEVICE",
                        format!("Page {number} of “{}” is too large to be drawn at {} dpi with the memory this device allows. Choose a lower resolution.", seen.name, (zoom * 72.0).round()),
                    )
                    .with("file", seen.name.as_str())
                    .with("page", number));
                }
                if zoom < self.wanted.dpi / 72.0 * 0.999 {
                    lowered.push((number, (zoom * 72.0).round()));
                }
                let pixels = self.canvas.draw(page, &cache, &watch.settings, zoom, Paper::White)?;
                let picture = jpeg(&pixels, QUALITY, Some(zoom * 72.0))?;
                // The next page is drawn where this one was.
                self.canvas.take_back(pixels);
                round.read(&seen, number - 1);
                let (image, _) = jpeg_object(&mut document, picture).ok_or_else(|| EngineError::internal("the picture of a page could not be used"))?;
                let (shown_width, shown_height) = shown_size(page);
                pages.push(picture_page(&mut document, tree, image, shown_width, shown_height));
                drawn += 1;
                cx.progress((index as f64 + 0.95 * pages.len() as f64 / total as f64) / files, &format!("Flattening page {} of {total}", pages.len()));
            }
        }
        document.objects.insert(
            tree,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => pages.iter().map(|&page| Object::Reference(page)).collect::<Vec<_>>(),
                "Count" => pages.len() as i64,
            }),
        );
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
        document.trailer.set("Root", catalog);
        document.trailer.set("ID", new_file_id(&mut cx.env));

        watch.tell(cx, &seen.name, "the pictures of its pages");
        match lowered.as_slice() {
            [] => {}
            [(page, dpi)] => cx.note(format!("Page {page} of “{}” is very large and was drawn at {dpi} dpi instead of {}.", seen.name, self.wanted.dpi)),
            several => {
                let lowest = several.iter().map(|(_, dpi)| *dpi).fold(f64::INFINITY, f64::min);
                cx.note(format!("{} pages of “{}” are very large and were drawn at less than {} dpi (the largest at {lowest} dpi).", several.len(), seen.name, self.wanted.dpi));
            }
        }
        self.annotations += counted.annotations;
        self.widgets += counted.widgets;
        let seal = cx.keep_lock(seen.lock.as_ref());
        self.due = Some(Draft {
            name: format!("{}-flattened.pdf", stem(&seen.name)),
            document,
            pages: total,
            extra: vec![("annotations".to_string(), Value::from(counted.annotations)), ("formFields".to_string(), Value::from(counted.widgets))],
            seal,
        });
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(self.due.take())
    }

    fn end(&mut self, cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(EngineError::invalid("Add at least one PDF file."));
        }
        cx.note("Pages were converted to images, so their text can no longer be selected or searched.");
        Ok(vec![
            ("files".to_string(), Value::from(self.files)),
            ("annotations".to_string(), Value::from(self.annotations)),
            ("formFields".to_string(), Value::from(self.widgets)),
            ("rasterized".to_string(), Value::from(true)),
        ])
    }
}
