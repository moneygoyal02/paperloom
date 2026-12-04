//! Flatten PDF: annotations and form fields made part of the page.
//!
//! An annotation - a remark, a mark, a field of a form - lies on a page and brings a picture of
//! itself. Flattening draws that picture into the page and takes the annotation away: what could
//! be edited, answered or removed is then what the page shows, like everything else on it.
//!
//! Links stay what they are; they have nothing to show. So do annotations that hold something a
//! page cannot: a file that is attached, a sound, a film.

use paperloom_core::lopdf::{Dictionary, Document, Object, ObjectId};
use paperloom_core::options::{opt_bool, opt_int, Options};
use paperloom_core::pages::{add_layers, number, resource_name, Matrix, Rect, Shared};
use paperloom_core::session::Context;
use paperloom_core::tools::{Each, File};
use paperloom_core::{EngineError, Outcome, Value};

use crate::annotations::{listed, picture_for, rect_of};
use crate::forms::{ensure_looks, FieldFonts};
use crate::paint::{n, States};

/// Hidden, or not shown on a screen: an annotation with one of these flags has no place on the page.
pub(crate) const NOT_SHOWN: i64 = 2 | 32;

fn subtype_of(entries: &Dictionary) -> &[u8] {
    entries.get(b"Subtype").and_then(Object::as_name).unwrap_or_default()
}

/// The annotations that hold something a page cannot show.
fn holds_something(subtype: &[u8]) -> bool {
    matches!(subtype, b"FileAttachment" | b"Sound" | b"Movie" | b"Screen" | b"3D" | b"RichMedia")
}

/// What a document has that can be flattened.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Counted {
    /// Remarks and marks: every annotation but links, the windows of notes, and form fields.
    pub annotations: usize,
    /// What pages show of form fields.
    pub widgets: usize,
}

pub fn count(document: &Document, pages: &[ObjectId]) -> Counted {
    let mut counted = Counted::default();
    for &page in pages {
        for entry in listed(document, page) {
            let entries = match &entry {
                Object::Reference(id) => document.get_dictionary(*id).ok(),
                Object::Dictionary(entries) => Some(entries),
                _ => None,
            };
            match entries.map(subtype_of) {
                Some(b"Widget") => counted.widgets += 1,
                Some(b"Link") | Some(b"Popup") | None => {}
                Some(_) => counted.annotations += 1,
            }
        }
    }
    counted
}

/// What flattening did.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Baked {
    /// Annotations and fields that are part of their page now.
    pub drawn: usize,
    /// Annotations that have no picture of themselves and were left as they are.
    pub without_look: usize,
}

/// The picture an annotation shows: its one picture, or the one of the state it is in.
fn look_of(document: &Document, entries: &Dictionary) -> Option<ObjectId> {
    let looks = document.dereference(entries.get(b"AP").ok()?).ok()?.1.as_dict().ok()?;
    let normal = looks.get(b"N").ok()?;
    match document.dereference(normal).ok()? {
        (Some(id), Object::Stream(_)) => Some(id),
        (_, Object::Dictionary(states)) => {
            let state = entries.get(b"AS").ok().and_then(|state| state.as_name().ok())?;
            let chosen = states.get(state).ok()?.as_reference().ok()?;
            matches!(document.get_object(chosen), Ok(Object::Stream(_))).then_some(chosen)
        }
        _ => None,
    }
}

/// The instruction that draws the picture of an annotation where the annotation is: the box
/// of the picture, moved as the picture says, is fitted to the rectangle of the annotation.
fn placed(document: &Document, look: ObjectId, rect: &Rect) -> Option<[f64; 6]> {
    let Ok(Object::Stream(stream)) = document.get_object(look) else { return None };
    let numbers = |key: &[u8]| -> Option<Vec<f64>> {
        let (_, list) = document.dereference(stream.dict.get(key).ok()?).ok()?;
        list.as_array().ok()?.iter().map(|part| document.dereference(part).ok().and_then(|(_, part)| number(part))).collect()
    };
    let frame = numbers(b"BBox").filter(|parts| parts.len() >= 4).map_or(Rect { x0: 0.0, y0: 0.0, x1: rect.width(), y1: rect.height() }, |parts| Rect::new(parts[0], parts[1], parts[2], parts[3]));
    let matrix = match numbers(b"Matrix").as_deref() {
        Some([a, b, c, d, e, f]) => Matrix([*a, *b, *c, *d, *e, *f]),
        _ => Matrix([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]),
    };
    let corners = [matrix.apply(frame.x0, frame.y0), matrix.apply(frame.x1, frame.y0), matrix.apply(frame.x0, frame.y1), matrix.apply(frame.x1, frame.y1)];
    let moved = crate::paint::bounds(corners)?;
    if !(moved.x0.is_finite() && moved.y0.is_finite() && moved.x1.is_finite() && moved.y1.is_finite()) {
        return None;
    }
    // A picture without width or height is drawn as it is.
    let across = if moved.width() > 0.0 { rect.width() / moved.width() } else { 1.0 };
    let up = if moved.height() > 0.0 { rect.height() / moved.height() } else { 1.0 };
    Some([across, 0.0, 0.0, up, rect.x0 - across * moved.x0, rect.y0 - up * moved.y0])
}

/// Make annotations (`annotations`) and form fields (`widgets`) part of their pages.
pub fn bake(document: &mut Document, pages: &[ObjectId], annotations: bool, widgets: bool) -> Outcome<Baked> {
    let mut baked = Baked::default();
    let mut shared = Shared::default();
    let mut states = States::default();
    if widgets {
        // A field shows a picture of its value; one that leaves the drawing to the reader gets it now.
        ensure_looks(document, pages, &mut FieldFonts::new(Vec::new()))?;
    }
    for &page in pages {
        let present = listed(document, page);
        if present.is_empty() {
            continue;
        }
        let mut kept: Vec<Object> = Vec::with_capacity(present.len());
        let mut drawing = String::new();
        for entry in present {
            let entries = match &entry {
                Object::Reference(id) => document.get_dictionary(*id).ok().cloned(),
                Object::Dictionary(entries) => Some(entries.clone()),
                _ => None,
            };
            let Some(entries) = entries else {
                kept.push(entry);
                continue;
            };
            let subtype = subtype_of(&entries).to_vec();
            let is_widget = subtype.as_slice() == b"Widget";
            if subtype.as_slice() == b"Link" || holds_something(&subtype) || (is_widget && !widgets) || (!is_widget && !annotations) {
                kept.push(entry);
                continue;
            }
            // The window a note opens goes with its note; what is hidden is not on the page.
            let flags = entries.get(b"F").ok().and_then(number).map_or(0, |flags| flags as i64);
            if subtype.as_slice() == b"Popup" || flags & NOT_SHOWN != 0 {
                continue;
            }
            let look = match look_of(document, &entries) {
                Some(look) => Some(look),
                None if is_widget => None,
                None => picture_for(document, &mut states, &entries)?,
            };
            let rect = rect_of(document, &entries, b"Rect");
            match (look, rect) {
                (Some(look), Some(rect)) => {
                    if let Some(matrix) = placed(document, look, &rect) {
                        // A picture that is drawn by name has to say what it is.
                        if let Ok(Object::Stream(stream)) = document.get_object_mut(look) {
                            stream.dict.set("Type", "XObject");
                            stream.dict.set("Subtype", "Form");
                        }
                        let name = resource_name(document, page, "XObject", "PlAn", look)?;
                        drawing.push_str(&format!("q {} cm /{name} Do Q\n", matrix.map(n).join(" ")));
                    }
                    baked.drawn += 1;
                }
                // A field without a picture shows nothing; it goes with its form.
                _ if is_widget => {}
                _ => {
                    kept.push(entry);
                    baked.without_look += 1;
                }
            }
        }
        if !drawing.is_empty() {
            let stream = shared.stream(document, drawing.as_bytes());
            add_layers(document, &mut shared, page, None, Some(stream))?;
        }
        let entries = document.get_dictionary_mut(page).map_err(EngineError::internal)?;
        if kept.is_empty() {
            entries.remove(b"Annots");
        } else {
            entries.set("Annots", kept);
        }
    }
    if widgets {
        // No field is left on any page: the form of the document goes with them.
        if let Ok(catalog) = document.catalog_mut() {
            catalog.remove(b"AcroForm");
            catalog.remove(b"NeedsRendering");
        }
    }
    Ok(baked)
}

/// The note for annotations that could not be flattened.
pub fn tell_left(cx: &mut Context, name: &str, baked: &Baked) {
    match baked.without_look {
        0 => {}
        1 => cx.note(format!("One annotation in “{name}” has no picture of itself and could not be flattened. It was left as it is.")),
        count => cx.note(format!("{count} annotations in “{name}” have no picture of themselves and could not be flattened. They were left as they are.")),
    }
}

/// What Flatten PDF was asked to do.
pub struct Wanted {
    pub forms: bool,
    pub annotations: bool,
    /// Turn every page into a picture.
    pub rasterize: bool,
    pub dpi: f64,
}

impl Wanted {
    pub fn new(options: &Options) -> Outcome<Self> {
        let wanted = Self {
            forms: opt_bool(options, "forms", true),
            annotations: opt_bool(options, "annotations", true),
            rasterize: opt_bool(options, "rasterize", false),
            dpi: opt_int(options, "dpi", 200, 72, 600)? as f64,
        };
        if !(wanted.forms || wanted.annotations || wanted.rasterize) {
            return Err(EngineError::invalid("Choose at least one thing to flatten."));
        }
        Ok(wanted)
    }
}

/// Flatten PDF, for every file of the job.
pub struct Flatten {
    wanted: Wanted,
    flattened: usize,
    annotations: usize,
    widgets: usize,
}

impl Flatten {
    pub fn new(options: &Options) -> Outcome<Self> {
        let wanted = Wanted::new(options)?;
        if wanted.rasterize {
            return Err(crate::cannot_see_pages("Turning pages into pictures"));
        }
        Ok(Self { wanted, flattened: 0, annotations: 0, widgets: 0 })
    }
}

impl Each for Flatten {
    fn suffix(&self) -> &'static str {
        "-flattened"
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        let pages = file.opened.pages.clone();
        let counted = count(&file.opened.document, &pages);
        let relevant = if self.wanted.annotations { counted.annotations } else { 0 } + if self.wanted.forms { counted.widgets } else { 0 };
        if relevant == 0 {
            // A file with nothing to flatten gives no result. Its name is kept by the job, not here.
            cx.remember(&file.name);
            return Ok(None);
        }
        let baked = bake(file.document(), &pages, self.wanted.annotations, self.wanted.forms)?;
        tell_left(cx, &file.name, &baked);
        self.flattened += 1;
        if self.wanted.annotations {
            self.annotations += counted.annotations;
        }
        if self.wanted.forms {
            self.widgets += counted.widgets;
        }
        let total = cx.expected.max(file.index + 1);
        cx.progress(0.95 * (file.index + 1) as f64 / total as f64, &format!("Flattened {} of {} files", file.index + 1, total));
        Ok(Some(vec![("annotations".to_string(), Value::from(counted.annotations)), ("formFields".to_string(), Value::from(counted.widgets))]))
    }

    fn end(&mut self, cx: &mut Context, _files: usize) -> Outcome<Vec<(String, Value)>> {
        if self.flattened == 0 {
            let kinds: Vec<&str> = [("form fields", self.wanted.forms), ("annotations", self.wanted.annotations)].iter().filter(|(_, asked)| *asked).map(|(kind, _)| *kind).collect();
            return Err(EngineError::new(
                "NOTHING_TO_DO",
                format!("No {} were found, so there is nothing to flatten. Turn on “Flatten to images” to flatten the whole page.", kinds.join(" or ")),
            ));
        }
        tell_left_out(cx);
        Ok(vec![
            ("files".to_string(), Value::from(self.flattened)),
            ("annotations".to_string(), Value::from(self.annotations)),
            ("formFields".to_string(), Value::from(self.widgets)),
            ("rasterized".to_string(), Value::from(false)),
        ])
    }
}

/// The note for the files of a job that had nothing to flatten.
pub fn tell_left_out(cx: &mut Context) {
    let untouched = cx.remembered();
    if !untouched.is_empty() {
        let listed: Vec<&str> = untouched.iter().take(10).map(String::as_str).collect();
        cx.note(format!("Nothing to flatten, so left out of the result: {}", listed.join(", ")));
    }
}

#[cfg(test)]
mod tests {
    use paperloom_core::lopdf::{dictionary, Stream};
    use paperloom_core::pdf::real;

    use super::*;

    fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<Object> {
        vec![real(x0), real(y0), real(x1), real(y1)]
    }

    /// A page with a link, a highlight that has its picture, a stamp that has none, the window
    /// of a note, a hidden square and an attached file.
    fn page_with_annotations() -> (Document, ObjectId, ObjectId) {
        let mut document = Document::with_version("1.7");
        let look = document.add_object(Stream::new(dictionary! { "BBox" => rect(0.0, 0.0, 50.0, 10.0), "Matrix" => vec![real(1.0), real(0.0), real(0.0), real(1.0), real(5.0), real(0.0)] }, b"1 1 0 rg 0 0 50 10 re f".to_vec()));
        let link = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Link", "Rect" => rect(0.0, 0.0, 10.0, 10.0) });
        let highlight = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Highlight", "Rect" => rect(100.0, 700.0, 200.0, 720.0), "AP" => dictionary! { "N" => look } });
        let stamp = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Stamp", "Rect" => rect(0.0, 0.0, 10.0, 10.0) });
        let window = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Popup", "Rect" => rect(0.0, 0.0, 10.0, 10.0) });
        let hidden = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Square", "F" => 2, "Rect" => rect(0.0, 0.0, 10.0, 10.0), "AP" => dictionary! { "N" => look } });
        let attached = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "FileAttachment", "Rect" => rect(0.0, 0.0, 10.0, 10.0), "AP" => dictionary! { "N" => look } });
        let content = document.add_object(Stream::new(Dictionary::new(), b"0 g".to_vec()));
        let annotations: Vec<Object> = [link, highlight, stamp, window, hidden, attached].iter().map(|id| Object::Reference(*id)).collect();
        let page = document.add_object(dictionary! { "Type" => "Page", "MediaBox" => rect(0.0, 0.0, 600.0, 800.0), "Contents" => content, "Annots" => annotations });
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "AcroForm" => dictionary! { "Fields" => Vec::<Object>::new() } });
        document.trailer.set("Root", catalog);
        (document, page, look)
    }

    #[test]
    fn what_can_be_flattened_is_counted() {
        let (document, page, _) = page_with_annotations();
        // The highlight, the stamp, the hidden square and the attached file; not the link, not the window.
        assert_eq!(count(&document, &[page]), Counted { annotations: 4, widgets: 0 });
    }

    #[test]
    fn annotations_become_part_of_the_page() {
        let (mut document, page, look) = page_with_annotations();
        let baked = bake(&mut document, &[page], true, false).unwrap();
        assert_eq!(baked, Baked { drawn: 1, without_look: 1 });
        // The link, the stamp without a picture and the attached file stay.
        let left: Vec<Vec<u8>> = listed(&document, page).iter().map(|entry| subtype_of(document.get_dictionary(entry.as_reference().unwrap()).unwrap()).to_vec()).collect();
        assert_eq!(left, vec![b"Link".to_vec(), b"Stamp".to_vec(), b"FileAttachment".to_vec()]);
        // The picture of the highlight is drawn after what the page drew itself: its box of
        // 50 x 10, moved 5 to the right by the picture, fitted to the rectangle of 100 x 20.
        let contents = document.get_page_contents(page);
        let last = String::from_utf8(document.get_object(*contents.last().unwrap()).and_then(Object::as_stream).unwrap().content.clone()).unwrap();
        assert_eq!(last, "q 2 0 0 2 90 700 cm /PlAn1 Do Q\n");
        assert_eq!(document.get_object(look).and_then(Object::as_stream).unwrap().dict.get(b"Subtype").and_then(Object::as_name).unwrap(), b"Form");
        // The form of the document is not touched when only annotations are flattened.
        assert!(document.catalog().unwrap().has(b"AcroForm"));
    }

    #[test]
    fn a_widget_shows_the_picture_of_the_state_it_is_in() {
        let mut document = Document::with_version("1.7");
        let on = document.add_object(Stream::new(dictionary! { "BBox" => rect(0.0, 0.0, 14.0, 14.0) }, b"0 g 4 4 6 6 re f".to_vec()));
        let off = document.add_object(Stream::new(dictionary! { "BBox" => rect(0.0, 0.0, 14.0, 14.0) }, Vec::new()));
        let mut states = Dictionary::new();
        states.set("pro", on);
        states.set("Off", off);
        let widget = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "FT" => "Btn", "T" => Object::string_literal("plan"), "Rect" => rect(10.0, 10.0, 24.0, 24.0), "AS" => "pro", "AP" => dictionary! { "N" => states } });
        let page = document.add_object(dictionary! { "Type" => "Page", "MediaBox" => rect(0.0, 0.0, 600.0, 800.0), "Annots" => vec![Object::Reference(widget)] });
        let form = document.add_object(dictionary! { "Fields" => vec![Object::Reference(widget)] });
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "AcroForm" => form });
        document.trailer.set("Root", catalog);

        assert_eq!(look_of(&document, document.get_dictionary(widget).unwrap()), Some(on));
        // Asked for annotations only, the field stays a field.
        assert_eq!(bake(&mut document, &[page], true, false).unwrap(), Baked::default());
        assert_eq!(listed(&document, page).len(), 1);
        assert_eq!(bake(&mut document, &[page], false, true).unwrap(), Baked { drawn: 1, without_look: 0 });
        assert!(listed(&document, page).is_empty());
        assert!(!document.catalog().unwrap().has(b"AcroForm"));
    }

    #[test]
    fn what_is_asked_of_flatten() {
        let options = |entries: &[(&str, Value)]| -> Vec<(String, Value)> { entries.iter().map(|(key, value)| (key.to_string(), value.clone())).collect() };
        assert_eq!(Wanted::new(&options(&[("forms", Value::Bool(false)), ("annotations", Value::Bool(false))])).err().unwrap().message, "Choose at least one thing to flatten.");
        let wanted = Wanted::new(&[]).unwrap();
        assert!(wanted.forms && wanted.annotations && !wanted.rasterize && wanted.dpi == 200.0);
        assert!(Wanted::new(&options(&[("dpi", Value::Int(50))])).is_err());
        // Pages as pictures are the work of the module that draws pages.
        let refused = Flatten::new(&options(&[("rasterize", Value::Bool(true))])).err().unwrap();
        assert_eq!(refused.code, "UNSUPPORTED_ON_DEVICE");
        assert_eq!(refused.message, "Turning pages into pictures is not available on this device yet.");
    }
}
