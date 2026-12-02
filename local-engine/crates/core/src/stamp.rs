//! Add page numbers and Add watermark: a line of text, or a picture, put on the pages of a document.
//!
//! A page that is stored turned is turned upright first (it looks as before), so that what is
//! added stands as the page is read.

use lopdf::{dictionary, Document, ObjectId};

use crate::error::{EngineError, Outcome};
use crate::images::{check_frames, image_object, inspect_jpeg, jpeg_object, placement, RasterFrame, MAX_PIXELS};
use crate::options::{find, opt_bool, opt_float, opt_int, opt_str, parse_color, Options};
use crate::pages::{add_layers, crop_box, make_upright, page_window, resource_name, short_number, Matrix, Shared};
use crate::pdf::real;
use crate::session::{Context, Picture};
use crate::text::{Embedded, ExtraFont, Face, Fonts};
use crate::tools::{unusable_asset, Each, File};
use crate::Value;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Vertical {
    Top,
    Middle,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Horizontal {
    Left,
    Center,
    Right,
}

fn grid_position(name: &str) -> (Vertical, Horizontal) {
    let (vertical, horizontal) = name.split_once('-').unwrap_or(("middle", "center"));
    (
        match vertical {
            "top" => Vertical::Top,
            "bottom" => Vertical::Bottom,
            _ => Vertical::Middle,
        },
        match horizontal {
            "left" => Horizontal::Left,
            "right" => Horizontal::Right,
            _ => Horizontal::Center,
        },
    )
}

/// The text of a job and the fonts that draw it.
struct Lettering {
    fonts: Fonts,
    /// Every character that may have to be drawn.
    text: String,
    /// How many of the font files for other alphabets have been asked for.
    offered: usize,
    told: bool,
}

impl Lettering {
    fn new(face: Face, text: &str) -> Self {
        Self { fonts: Fonts::new(face), text: text.to_string(), offered: 0, told: false }
    }

    fn wanted(&self) -> Option<(&'static str, String)> {
        let companions = self.fonts.face().companions();
        let file = companions.get(self.offered)?;
        let missing = self.fonts.missing(&self.text);
        (!missing.is_empty()).then_some((*file, missing))
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.offered += 1;
        if let Some(font) = font {
            self.fonts.add(font);
        }
    }

    /// Say once which characters could not be drawn.
    fn tell(&mut self, cx: &mut Context) {
        if self.told {
            return;
        }
        self.told = true;
        let missing = self.fonts.missing(&self.text);
        if !missing.is_empty() {
            let shown: String = missing.chars().take(40).collect();
            cx.note(format!("Some characters are not in the fonts that are available here and were left out: {shown}"));
        }
    }
}

/// What is shared by everything that is put on the pages of one document.
#[derive(Default)]
struct Sheet {
    shared: Shared,
    embedded: Embedded,
    /// The setting that makes what follows partly transparent.
    opacity: Option<ObjectId>,
}

impl Sheet {
    /// The instruction that makes what follows on this page partly transparent; nothing for a
    /// stamp that is not transparent at all.
    fn transparency(&mut self, document: &mut Document, page: ObjectId, opacity: f64) -> Outcome<String> {
        if opacity >= 1.0 {
            return Ok(String::new());
        }
        let state = *self.opacity.get_or_insert_with(|| document.add_object(dictionary! { "Type" => "ExtGState", "ca" => real(opacity), "CA" => real(opacity) }));
        Ok(format!("/{} gs\n", resource_name(document, page, "ExtGState", "PlGs", state)?))
    }

    /// The instructions that draw one line of text. `matrix` puts the start of its baseline.
    fn line(&mut self, document: &mut Document, page: ObjectId, fonts: &Fonts, text: &str, size: f64, matrix: [f64; 6]) -> Outcome<String> {
        let mut drawing = format!("BT\n{} Tm\n", matrix.map(short_number).join(" "));
        for run in fonts.runs(text) {
            let font = fonts.object(document, &mut self.embedded, run.font);
            let name = resource_name(document, page, "Font", "PlF", font)?;
            drawing.push_str(&format!("/{name} {} Tf\n{} Tj\n", short_number(size), run.shown));
        }
        drawing.push_str("ET\n");
        Ok(drawing)
    }

    /// Put instructions on a page, over or under what it draws itself.
    fn put(&mut self, document: &mut Document, page: ObjectId, drawing: String, over: bool) -> Outcome<()> {
        let stream = self.shared.stream(document, format!("q\n{drawing}Q").as_bytes());
        if over {
            add_layers(document, &mut self.shared, page, None, Some(stream))
        } else {
            add_layers(document, &mut self.shared, page, Some(stream), None)
        }
    }
}

fn colour(colour: [f64; 3]) -> String {
    format!("{} rg\n", colour.map(short_number).join(" "))
}

// --------------------------------------------------------------------------- page numbers

pub struct PageNumbers {
    position: (Vertical, Horizontal),
    margin: f64,
    first_number: i64,
    template: String,
    size: f64,
    colour: [f64; 3],
    opacity: f64,
    /// Odd and even pages mirror each other, as in a book.
    facing: bool,
    /// The first page is a cover and gets no number.
    cover: bool,
    options: Vec<(String, Value)>,
    lettering: Lettering,
}

impl PageNumbers {
    pub fn new(options: &Options, cx: &mut Context) -> Outcome<Self> {
        const POSITIONS: [&str; 6] = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];
        let position = grid_position(&opt_str(options, "position", "bottom-center", Some(&POSITIONS), 20)?);
        let margin = opt_float(options, "margin", 28.0, Some(0.0), Some(400.0))?;
        let first_number = opt_int(options, "firstNumber", 1, -1_000_000, 1_000_000)?;
        let template = opt_str(options, "template", "{n}", None, 200)?;
        let template = if template.trim().is_empty() { "{n}".to_string() } else { template.trim().to_string() };
        let size = opt_float(options, "fontSize", 11.0, Some(4.0), Some(120.0))?;
        let face = Face::from_options(options)?;
        let colour = parse_color(find(options, "color"), Some([0.0; 3]))?.unwrap_or([0.0; 3]);
        let opacity = opt_float(options, "opacity", 1.0, Some(0.05), Some(1.0))?;
        opt_int(options, "fromPage", 1, 0, 1_000_000)?;
        opt_int(options, "toPage", 0, 0, 1_000_000)?;
        if !template.contains("{n}") && !template.contains("{p}") {
            cx.note("The text has no {n} placeholder, so every page shows the same text.");
        }
        // The numbers that take the place of the placeholders are digits and a minus sign.
        let lettering = Lettering::new(face, &format!("{template}0123456789-"));
        Ok(Self {
            position,
            margin,
            first_number,
            template,
            size,
            colour,
            opacity,
            facing: opt_bool(options, "facingPages", false),
            cover: opt_bool(options, "coverPage", false),
            options: options.to_vec(),
            lettering,
        })
    }
}

impl Each for PageNumbers {
    fn suffix(&self) -> &'static str {
        "-numbered"
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.lettering.wanted()
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.lettering.font(font);
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        self.lettering.tell(cx);
        let page_count = file.page_count();
        let targets: Vec<usize> = page_window(&self.options, page_count)?.filter(|&position| !(self.cover && position == 0)).collect();
        if targets.is_empty() {
            return Err(EngineError::invalid(format!("“{}” has no pages left to number with these settings.", file.name)));
        }
        let pages = file.opened.pages.clone();
        let done = file.index;
        let mut sheet = Sheet::default();
        for (sequence, &position) in targets.iter().enumerate() {
            let page = pages[position];
            let document = file.document();
            make_upright(document, &mut sheet.shared, page)?;
            let text = self
                .template
                .replace("{n}", &(self.first_number + sequence as i64).to_string())
                .replace("{p}", &page_count.to_string())
                .replace("{r}", &targets.len().to_string());
            let mut side = self.position.1;
            if self.facing && position % 2 == 1 {
                side = match side {
                    Horizontal::Left => Horizontal::Right,
                    Horizontal::Right => Horizontal::Left,
                    Horizontal::Center => Horizontal::Center,
                };
            }
            let visible = crop_box(document, page);
            let width = self.lettering.fonts.width(&text, self.size);
            let x = match side {
                Horizontal::Left => self.margin,
                Horizontal::Right => visible.width() - self.margin - width,
                Horizontal::Center => (visible.width() - width) / 2.0,
            };
            // The baseline, measured down from the top of the page.
            let y = if self.position.0 == Vertical::Top { self.margin + self.size * 0.8 } else { visible.height() - self.margin - self.size * 0.2 };

            let mut drawing = sheet.transparency(document, page, self.opacity)?;
            drawing.push_str(&colour(self.colour));
            drawing.push_str(&sheet.line(document, page, &self.lettering.fonts, &text, self.size, [1.0, 0.0, 0.0, 1.0, visible.x0 + x, visible.y1 - y])?);
            sheet.put(document, page, drawing, true)?;
            if sequence % 25 == 0 {
                let within = 0.9 * (sequence + 1) as f64 / targets.len() as f64;
                cx.progress((done as f64 + within) / cx.expected.max(done + 1) as f64, &format!("Numbering page {} of {}", sequence + 1, targets.len()));
            }
        }
        Ok(Some(vec![("numbered".to_string(), Value::from(targets.len()))]))
    }

    fn end(&mut self, _cx: &mut Context, files: usize) -> Outcome<Vec<(String, Value)>> {
        Ok(vec![("files".to_string(), Value::from(files))])
    }
}

// --------------------------------------------------------------------------- watermark

enum Mark {
    Text { text: String, size: f64, colour: [f64; 3] },
    /// A picture that takes this part of the width of the page.
    Image { scale: f64 },
}

/// The picture of a watermark, as it was given.
enum Asset {
    Jpeg { bytes: Vec<u8>, orientation: u8, pixels: (f64, f64) },
    Frame(RasterFrame),
}

#[derive(Clone, Copy, PartialEq)]
enum Place {
    At(Vertical, Horizontal),
    /// Repeated all over the page.
    Mosaic,
}

pub struct Watermark {
    mark: Mark,
    place: Place,
    /// In degrees, anticlockwise.
    rotation: f64,
    opacity: f64,
    over: bool,
    margin: f64,
    options: Vec<(String, Value)>,
    lettering: Lettering,
    asset: Option<Asset>,
}

impl Watermark {
    pub fn new(options: &Options) -> Outcome<Self> {
        const POSITIONS: [&str; 10] =
            ["top-left", "top-center", "top-right", "middle-left", "middle-center", "middle-right", "bottom-left", "bottom-center", "bottom-right", "mosaic"];
        let kind = opt_str(options, "type", "text", Some(&["text", "image"]), 20)?;
        let position = opt_str(options, "position", "middle-center", Some(&POSITIONS), 20)?;
        let place = if position == "mosaic" {
            Place::Mosaic
        } else {
            let (vertical, horizontal) = grid_position(&position);
            Place::At(vertical, horizontal)
        };
        let rotation = opt_float(options, "rotation", 0.0, Some(-360.0), Some(360.0))?;
        let opacity = opt_float(options, "opacity", 0.3, Some(0.02), Some(1.0))?;
        let over = opt_str(options, "layer", "over", Some(&["over", "under"]), 20)? == "over";
        let margin = opt_float(options, "margin", 24.0, Some(0.0), Some(400.0))?;

        let mut face = Face::from_options(&[])?;
        let mut drawn = String::new();
        let mark = if kind == "text" {
            let text = opt_str(options, "text", "", None, 200)?;
            let text = text.trim();
            if text.is_empty() {
                return Err(EngineError::invalid("Type the watermark text."));
            }
            let text = text.lines().collect::<Vec<_>>().join(" ");
            let size = opt_float(options, "fontSize", 48.0, Some(4.0), Some(400.0))?;
            let colour = parse_color(find(options, "color"), Some([0.5; 3]))?.unwrap_or([0.5; 3]);
            face = Face::from_options(options)?;
            drawn = text.clone();
            Mark::Text { text, size, colour }
        } else {
            Mark::Image { scale: opt_float(options, "scale", 40.0, Some(2.0), Some(100.0))? / 100.0 }
        };
        opt_int(options, "fromPage", 1, 0, 1_000_000)?;
        opt_int(options, "toPage", 0, 0, 1_000_000)?;
        Ok(Self { mark, place, rotation, opacity, over, margin, options: options.to_vec(), lettering: Lettering::new(face, &drawn), asset: None })
    }

    /// Where the middle of each stamp of this size lies on a page, measured from its top left corner.
    fn anchors(&self, page: (f64, f64), stamp: (f64, f64)) -> Vec<(f64, f64)> {
        match self.place {
            Place::Mosaic => {
                let columns = 3;
                let rows = if page.1 >= page.0 { 4 } else { 3 };
                (0..rows).flat_map(|row| (0..columns).map(move |column| (page.0 * (f64::from(column) + 0.5) / f64::from(columns), page.1 * (f64::from(row) + 0.5) / f64::from(rows)))).collect()
            }
            Place::At(vertical, horizontal) => {
                let x = match horizontal {
                    Horizontal::Left => self.margin + stamp.0 / 2.0,
                    Horizontal::Right => page.0 - self.margin - stamp.0 / 2.0,
                    Horizontal::Center => page.0 / 2.0,
                };
                let y = match vertical {
                    Vertical::Top => self.margin + stamp.1 / 2.0,
                    Vertical::Bottom => page.1 - self.margin - stamp.1 / 2.0,
                    Vertical::Middle => page.1 / 2.0,
                };
                vec![(x, y)]
            }
        }
    }
}

/// The size of the upright box around a `width` x `height` box that is turned by `degrees`.
fn turned_bounds(width: f64, height: f64, degrees: f64) -> (f64, f64) {
    let (sine, cosine) = degrees.to_radians().sin_cos();
    ((width * cosine).abs() + (height * sine).abs(), (width * sine).abs() + (height * cosine).abs())
}

impl Each for Watermark {
    fn suffix(&self) -> &'static str {
        "-watermarked"
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.lettering.wanted()
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.lettering.font(font);
    }

    fn asset(&mut self, _cx: &mut Context, key: &str, name: &str, picture: Picture) -> Outcome<()> {
        if key != "watermark" {
            return Err(unusable_asset(key, name));
        }
        self.asset = Some(match picture {
            Picture::Jpeg(bytes) => {
                let info = inspect_jpeg(&bytes).map_err(|_| unusable_asset(key, name))?;
                if u64::from(info.width) * u64::from(info.height) > MAX_PIXELS {
                    return Err(unusable_asset(key, name));
                }
                let (width, height) = (f64::from(info.width), f64::from(info.height));
                let pixels = if matches!(info.orientation, 5..=8) { (height, width) } else { (width, height) };
                Asset::Jpeg { bytes, orientation: info.orientation, pixels }
            }
            Picture::Frames(frames) => {
                check_frames(name, 0, &frames).map_err(|_| unusable_asset(key, name))?;
                Asset::Frame(frames.into_iter().next().ok_or_else(|| unusable_asset(key, name))?)
            }
        });
        Ok(())
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        if matches!(self.mark, Mark::Image { .. }) && self.asset.is_none() {
            return Err(EngineError::invalid("Choose an image to use as the watermark."));
        }
        self.lettering.tell(cx);
        let targets: Vec<usize> = page_window(&self.options, file.page_count())?.collect();
        let pages = file.opened.pages.clone();
        let done = file.index;
        let mut sheet = Sheet::default();
        let (sine, cosine) = self.rotation.to_radians().sin_cos();

        // The picture goes into the document once, however many pages show it.
        let picture: Option<(ObjectId, u8, (f64, f64))> = match (&self.mark, &self.asset) {
            (Mark::Image { .. }, Some(Asset::Jpeg { bytes, orientation, pixels })) => {
                jpeg_object(file.document(), bytes.clone()).map(|(image, _)| (image, *orientation, *pixels))
            }
            (Mark::Image { .. }, Some(Asset::Frame(frame))) => {
                let pixels = (f64::from(frame.width), f64::from(frame.height));
                Some((image_object(file.document(), frame.clone()), 1, pixels))
            }
            _ => None,
        };

        for (sequence, &position) in targets.iter().enumerate() {
            let page = pages[position];
            let document = file.document();
            make_upright(document, &mut sheet.shared, page)?;
            let visible = crop_box(document, page);
            let size = (visible.width(), visible.height());
            let mut drawing = sheet.transparency(document, page, self.opacity)?;
            match (&self.mark, picture) {
                (Mark::Text { text, size: font_size, colour: text_colour }, _) => {
                    let width = self.lettering.fonts.width(text, *font_size);
                    drawing.push_str(&colour(*text_colour));
                    for (x, y) in self.anchors(size, turned_bounds(width, *font_size, self.rotation)) {
                        // The middle of the line, and from there to the start of its baseline.
                        let (centre_x, centre_y) = (visible.x0 + x, visible.y1 - y);
                        let (along, down) = (-width / 2.0, -font_size * 0.35);
                        let start = (centre_x + along * cosine - down * sine, centre_y + along * sine + down * cosine);
                        drawing.push_str(&sheet.line(document, page, &self.lettering.fonts, text, *font_size, [cosine, sine, -sine, cosine, start.0, start.1])?);
                    }
                }
                (Mark::Image { scale }, Some((image, orientation, pixels))) => {
                    let name = resource_name(document, page, "XObject", "PlIm", image)?;
                    let bounds = turned_bounds(pixels.0, pixels.1, self.rotation);
                    let width = size.0 * scale * if self.place == Place::Mosaic { 0.6 } else { 1.0 };
                    let height = width * bounds.1 / bounds.0;
                    // The picture itself, before it is turned: so many points for each of its pixels.
                    let (shown_width, shown_height) = (pixels.0 * width / bounds.0, pixels.1 * width / bounds.0);
                    let upright = Matrix(placement(orientation, 0.0, 0.0, 1.0, 1.0));
                    for (x, y) in self.anchors(size, (width, height)) {
                        let (centre_x, centre_y) = (visible.x0 + x, visible.y1 - y);
                        let (a, b, c, d) = (shown_width * cosine, shown_width * sine, -shown_height * sine, shown_height * cosine);
                        let turned = Matrix([a, b, c, d, centre_x - (a + c) / 2.0, centre_y - (b + d) / 2.0]);
                        drawing.push_str(&format!("q {} cm /{name} Do Q\n", upright.then(&turned).0.map(short_number).join(" ")));
                    }
                }
                (Mark::Image { .. }, None) => return Err(EngineError::internal("the picture of the watermark could not be used")),
            }
            sheet.put(document, page, drawing, self.over)?;
            if sequence % 20 == 0 {
                let within = 0.9 * (sequence + 1) as f64 / targets.len() as f64;
                cx.progress((done as f64 + within) / cx.expected.max(done + 1) as f64, &format!("Stamping page {} of {}", sequence + 1, targets.len()));
            }
        }
        Ok(Some(vec![("stamped".to_string(), Value::from(targets.len()))]))
    }

    fn end(&mut self, _cx: &mut Context, files: usize) -> Outcome<Vec<(String, Value)>> {
        Ok(vec![("files".to_string(), Value::from(files))])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turned_box_needs_more_room() {
        let (width, height) = turned_bounds(100.0, 20.0, 90.0);
        assert!((width - 20.0).abs() < 1e-9 && (height - 100.0).abs() < 1e-9);
        let (width, height) = turned_bounds(100.0, 20.0, 0.0);
        assert_eq!((width, height), (100.0, 20.0));
        let (width, height) = turned_bounds(100.0, 100.0, 45.0);
        assert!((width - 141.4213562).abs() < 1e-6 && (height - width).abs() < 1e-9);
    }

    #[test]
    fn stamps_are_placed_by_the_grid_or_all_over_the_page() {
        let options = vec![("text".to_string(), Value::from("DRAFT")), ("position".to_string(), Value::from("bottom-right")), ("margin".to_string(), Value::Int(10))];
        let mark = Watermark::new(&options).unwrap();
        assert_eq!(mark.anchors((600.0, 800.0), (100.0, 40.0)), vec![(540.0, 770.0)]);
        let options = vec![("text".to_string(), Value::from("DRAFT")), ("position".to_string(), Value::from("mosaic"))];
        let mark = Watermark::new(&options).unwrap();
        assert_eq!(mark.anchors((600.0, 800.0), (0.0, 0.0)).len(), 12);
        assert_eq!(mark.anchors((800.0, 600.0), (0.0, 0.0)).len(), 9);
        assert_eq!(mark.anchors((600.0, 800.0), (0.0, 0.0))[0], (100.0, 100.0));
    }

    #[test]
    fn an_empty_text_is_refused() {
        let options = vec![("text".to_string(), Value::from("   "))];
        assert_eq!(Watermark::new(&options).err().map(|error| error.message), Some("Type the watermark text.".to_string()));
    }
}
