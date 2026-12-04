//! The pictures a reader draws by itself.
//!
//! A field of a form, a mark on text, a stamp: each lies on a page as an annotation, and most
//! bring a picture of themselves. Some do not - a form may leave drawing its fields to the
//! reader, a simple program may write a remark as a few numbers and nothing else - and a
//! reader then draws them as it sees fit. The renderer of this engine draws the picture an
//! annotation brings and nothing else, so such a field or remark was missing from pages that
//! were drawn or read (docs/15-phase-3c-verification.md, section 11).
//!
//! Here they are lent the pictures this engine draws for them - the same that Flatten PDF
//! makes part of a page (`bake.rs`) - for as long as the renderer needs to read the file, and
//! taken back afterwards: a tool that looks at pages and then writes the document must not
//! write pictures into it that nobody asked for.

use paperloom_core::lopdf::{dictionary, Dictionary, Document, Object, ObjectId};
use paperloom_core::pages::{number, Rect};
use paperloom_core::text::{Embedded, Face, Family, Fonts};
use paperloom_core::Outcome;

use crate::annotations::{can_be_drawn, colour_of, listed, note_drawing, numbers_of, picture, picture_for, rect_of, NOTE_SIDE};
use crate::bake::NOT_SHOWN;
use crate::forms::{ensure_looks, face_named, has_look, reader_draws, text_of, typed, wants_look, widgets, FieldFonts, LEADING};
use crate::paint::{self, n, Names, States};
use crate::place::metrics;

/// The remarks whose look is the reader's choice. Flatten PDF leaves them as they are and
/// says so; a page that is drawn or read shows them as this engine draws them.
fn is_readers_choice(subtype: &[u8]) -> bool {
    matches!(subtype, b"Text" | b"Stamp" | b"FreeText")
}

/// The picture of a remark whose look is the reader's choice: a note as a small sheet, a
/// stamp as its name in a frame, a typed comment as its words in its box.
fn chosen_picture(document: &mut Document, states: &mut States, entries: &Dictionary) -> Outcome<Option<ObjectId>> {
    let Some(frame) = rect_of(document, entries, b"Rect") else { return Ok(None) };
    let opacity = entries.get(b"CA").ok().and_then(number).filter(|opacity| opacity.is_finite()).map_or(1.0, |opacity| opacity.clamp(0.0, 1.0));
    let colour = colour_of(document, entries, b"C");
    let mut names = Names::own();
    let drawing = match entries.get(b"Subtype").and_then(Object::as_name).unwrap_or_default() {
        // The sheet stands in the upper left corner of the box of the note, and is no larger than the box.
        b"Text" => {
            let scale = (frame.width().min(frame.height()) / NOTE_SIDE).min(1.0);
            let sheet = note_drawing(&Rect { x0: 0.0, y0: 0.0, x1: NOTE_SIDE, y1: NOTE_SIDE }, colour.unwrap_or([1.0, 0.82, 0.0]));
            format!("q {} 0 0 {} {} {} cm\n{sheet}Q\n", n(scale), n(scale), n(frame.x0), n(frame.y1 - NOTE_SIDE * scale))
        }
        // The words of a stamp are its name: "Approved", "NotApproved", "ForPublicRelease".
        b"Stamp" => {
            let name = entries.get(b"Name").ok().and_then(text_of).unwrap_or_else(|| "Draft".to_string());
            let mut words = String::new();
            for (place, letter) in name.chars().enumerate() {
                if place > 0 && letter.is_uppercase() {
                    words.push(' ');
                }
                words.extend(letter.to_uppercase());
            }
            let colour = colour.unwrap_or([0.78, 0.1, 0.1]);
            let fonts = Fonts::new(Face { family: Family::Sans, bold: true, italic: false });
            let line = (frame.width().min(frame.height()) / 12.0).clamp(0.5, 2.0);
            let room = (frame.width() - 6.0 * line).max(1.0);
            let size = (frame.height() * 0.5).min(room / fonts.width(&words, 1.0).max(0.01));
            let (ascent, descent) = metrics(Family::Sans);
            let mut drawing = paint::stroke_colour(colour);
            drawing.push_str(&paint::pen(line));
            drawing.push_str(&paint::rect_path(&paint::inside(&frame, line)));
            drawing.push_str("S\nBT\n");
            drawing.push_str(&paint::fill_colour(colour));
            let (left, level) = (frame.x0 + (frame.width() - fonts.width(&words, size)) / 2.0, frame.y0 + (frame.height() - (ascent + descent) * size) / 2.0 + descent * size);
            drawing.push_str(&paint::text_line(document, &mut names, &fonts, &mut Embedded::default(), &words, size, left, level)?);
            drawing.push_str("ET\n");
            drawing
        }
        // The words of a typed comment, in the face, the size and the colour it names.
        b"FreeText" => {
            let words = entries.get(b"Contents").ok().and_then(text_of).unwrap_or_default();
            let stated = typed(&entries.get(b"DA").ok().and_then(text_of).unwrap_or_default());
            let face = stated.font.as_deref().map_or(Face { family: Family::Sans, bold: false, italic: false }, face_named);
            let fonts = Fonts::new(face);
            let size = if stated.size > 0.0 { stated.size } else { 12.0 };
            let ink = match stated.colour.as_slice() {
                [red, green, blue] => [*red, *green, *blue],
                [grey] => [*grey; 3],
                _ => [0.0; 3],
            };
            // A border has a width of 1 unless the comment says otherwise.
            let width = document
                .dereference(entries.get(b"BS").unwrap_or(&Object::Null))
                .ok()
                .and_then(|(_, style)| style.as_dict().ok())
                .and_then(|style| style.get(b"W").ok())
                .and_then(number)
                .or_else(|| numbers_of(document, entries, b"Border").and_then(|parts| parts.get(2).copied()))
                .filter(|width| width.is_finite() && *width >= 0.0)
                .unwrap_or(1.0);
            let aligned = entries.get(b"Q").ok().and_then(number).map_or(0, |aligned| aligned as i64);
            let mut drawing = String::new();
            if let Some(ground) = colour {
                drawing.push_str(&paint::fill_colour(ground));
                drawing.push_str(&paint::rect_path(&frame));
                drawing.push_str("f\n");
            }
            if width > 0.0 {
                drawing.push_str(&paint::stroke_colour(ink));
                drawing.push_str(&paint::pen(width));
                drawing.push_str(&paint::rect_path(&paint::inside(&frame, width)));
                drawing.push_str("S\n");
            }
            let padding = width + 2.0;
            let room = (frame.width() - 2.0 * padding).max(1.0);
            let (ascent, _) = metrics(face.family);
            drawing.push_str("q\n");
            drawing.push_str(&paint::rect_path(&frame));
            drawing.push_str("W n\nBT\n");
            drawing.push_str(&paint::fill_colour(ink));
            let mut embedded = Embedded::default();
            for (row, line) in paint::wrap(&fonts, &words, size, room).iter().enumerate() {
                let level = frame.y1 - padding - ascent * size - row as f64 * size * LEADING;
                if level < frame.y0 - size {
                    break;
                }
                let free = room - fonts.width(line, size);
                let left = frame.x0 + padding + if aligned == 1 { free / 2.0 } else if aligned == 2 { free } else { 0.0 };
                drawing.push_str(&paint::text_line(document, &mut names, &fonts, &mut embedded, line, size, left, level)?);
            }
            drawing.push_str("ET\nQ\n");
            drawing
        }
        _ => return Ok(None),
    };
    let mut whole = states.apply(document, &mut names, opacity, false)?;
    whole.push_str(&drawing);
    Ok(Some(picture(document, &frame, whole, names)))
}

/// The annotations of the pages that are not fields, are shown, bring no picture of
/// themselves, and are of a kind this engine can draw.
fn remarks_without_look(document: &Document, pages: &[ObjectId]) -> Vec<ObjectId> {
    let mut found = Vec::new();
    for &page in pages {
        for entry in listed(document, page) {
            let Object::Reference(id) = entry else { continue };
            let Ok(entries) = document.get_dictionary(id) else { continue };
            let subtype = entries.get(b"Subtype").and_then(Object::as_name).unwrap_or_default();
            let hidden = entries.get(b"F").ok().and_then(number).is_some_and(|flags| flags as i64 & NOT_SHOWN != 0);
            if subtype != b"Widget" && (can_be_drawn(subtype) || is_readers_choice(subtype)) && !hidden && !has_look(document, entries) {
                found.push(id);
            }
        }
    }
    found
}

/// What was lent to a document, and what the document was before.
pub struct Lent {
    /// The highest number an object of the document had.
    last: u32,
    /// The objects that were changed, as they were.
    before: Vec<(ObjectId, Object)>,
}

impl Lent {
    /// Take the pictures back: the document is what it was.
    pub fn take_back(self, document: &mut Document) {
        let last = self.last;
        document.objects.retain(|id, _| id.0 <= last);
        document.objects.extend(self.before);
        document.max_id = last;
    }
}

/// Give every field and every remark of these pages that a reader would have to draw itself
/// the picture this engine draws for it. Nothing when no page has one - which is the case
/// for nearly every file, and costs a look at the lists of annotations.
pub fn lend(document: &mut Document, pages: &[ObjectId]) -> Option<Lent> {
    let reader_draws = reader_draws(document);
    let fields = widgets(document, pages);
    let remarks = remarks_without_look(document, pages);
    if remarks.is_empty() && !fields.iter().any(|widget| wants_look(document, widget, reader_draws)) {
        return None;
    }
    // What may be changed: the annotations themselves, and the list of pictures of one that
    // keeps it apart.
    let mut before = Vec::new();
    for id in fields.iter().map(|widget| widget.id).chain(remarks.iter().copied()) {
        let Ok(object) = document.get_object(id) else { continue };
        if let Some(looks) = object.as_dict().ok().and_then(|entries| entries.get(b"AP").ok()).and_then(|looks| looks.as_reference().ok()) {
            if let Ok(apart) = document.get_object(looks) {
                before.push((looks, apart.clone()));
            }
        }
        before.push((id, object.clone()));
    }
    let lent = Lent { last: document.max_id, before };

    // A picture that cannot be made is a field or a remark that stays as it was: not drawn.
    let _ = ensure_looks(document, pages, &mut FieldFonts::new(Vec::new()));
    let mut states = States::default();
    for id in remarks {
        let Ok(entries) = document.get_dictionary(id).cloned() else { continue };
        let look = match picture_for(document, &mut states, &entries) {
            Ok(None) => chosen_picture(document, &mut states, &entries),
            look => look,
        };
        if let Ok(Some(look)) = look {
            if let Ok(entries) = document.get_dictionary_mut(id) {
                entries.set("AP", dictionary! { "N" => look });
            }
        }
    }
    Some(lent)
}
