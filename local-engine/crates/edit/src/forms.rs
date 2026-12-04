//! Forms: the fields a reader can fill in, what they hold, and filling them.
//!
//! A field is two things in a PDF: its entry in the form of the document - a name, a kind, a
//! value - and what a page shows of it, a widget. A field with one widget is usually one object
//! that is both; a group of radio buttons is one field with a widget for every button below it.
//!
//! A widget does not draw its value by itself. It brings a picture of the field as it looks
//! with that value, and a reader shows the picture. So a value that is written here gets its
//! picture written with it: the text set in the font, size and colour the field asks for.

use std::collections::BTreeSet;

use paperloom_core::lopdf::{decode_text_string, dictionary, text_string, Dictionary, Document, Object, ObjectId};
use paperloom_core::options::{as_text, find, opt_bool, Options};
use paperloom_core::pages::{crop_box, number, rotation, visible_size, Rect};
use paperloom_core::pdf::{open_pdf, real};
use paperloom_core::session::Context;
use paperloom_core::text::{Embedded, ExtraFont, Face, Family, Fonts};
use paperloom_core::tools::{Each, File};
use paperloom_core::{plural, EngineError, InputFile, Outcome, Value};

use crate::annotations::{listed, rect_of};
use crate::elements::truthy;
use crate::letters::{tell_missing, Letters};
use crate::paint::{self, n, Names};
use crate::place::metrics;

const READ_ONLY: i64 = 1;
const REQUIRED: i64 = 1 << 1;
const MULTILINE: i64 = 1 << 12;
const PASSWORD: i64 = 1 << 13;
const RADIO: i64 = 1 << 15;
const PUSH_BUTTON: i64 = 1 << 16;
const COMBO: i64 = 1 << 17;
/// A drop-down that also takes typed text.
const EDITABLE: i64 = 1 << 18;
/// A text field that gives every character a cell of its own.
const COMB: i64 = 1 << 24;

/// How deep fields may hang below one another.
const DEPTH: usize = 32;
/// The value of a text field is at most this long.
const MAX_VALUE: usize = 20_000;
/// From one line to the next in a field of several lines, as a part of the font size.
pub(crate) const LEADING: f64 = 1.2;
/// The face that values are written in where a field does not say, and the one whose added
/// fonts serve every field of a job.
const FORM_FACE: Face = Face { family: Family::Sans, bold: false, italic: false };

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Text,
    Checkbox,
    Radio,
    Select,
    List,
    Signature,
    Button,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Kind::Text => "text",
            Kind::Checkbox => "checkbox",
            Kind::Radio => "radio",
            Kind::Select => "select",
            Kind::List => "list",
            Kind::Signature => "signature",
            Kind::Button => "button",
        }
    }
}

/// What a page shows of a field.
#[derive(Clone, Debug)]
pub struct Widget {
    pub id: ObjectId,
    /// The page it is on, counted from 0.
    pub page: usize,
    /// The field it belongs to: itself, or the field above it that has the name.
    pub field: ObjectId,
    pub kind: Kind,
    pub flags: i64,
    /// The whole name of the field, from the top of the form down.
    pub name: String,
}

fn parent_of(entries: &Dictionary) -> Option<ObjectId> {
    entries.get(b"Parent").ok().and_then(|parent| parent.as_reference().ok())
}

/// An entry of a field, looked for on the field itself and then on the fields above it.
fn inherited<'a>(document: &'a Document, id: ObjectId, key: &[u8]) -> Option<&'a Object> {
    let mut current = Some(id);
    for _ in 0..DEPTH {
        let entries = document.get_dictionary(current?).ok()?;
        if let Some((_, value)) = entries.get(key).ok().and_then(|value| document.dereference(value).ok()) {
            if !matches!(value, Object::Null) {
                return Some(value);
            }
        }
        current = parent_of(entries);
    }
    None
}

pub(crate) fn text_of(object: &Object) -> Option<String> {
    match object {
        Object::String(..) => decode_text_string(object).ok(),
        Object::Name(name) => Some(String::from_utf8_lossy(name).into_owned()),
        _ => None,
    }
}

/// The name of a field: the names from the top of the form down to it, with dots between.
fn full_name(document: &Document, id: ObjectId) -> String {
    let mut parts = Vec::new();
    let mut current = Some(id);
    for _ in 0..DEPTH {
        let Some(entries) = current.and_then(|id| document.get_dictionary(id).ok()) else { break };
        parts.extend(entries.get(b"T").ok().and_then(text_of));
        current = parent_of(entries);
    }
    parts.reverse();
    parts.join(".")
}

/// The field a widget belongs to: the widget itself when it has a name, else the first one
/// above it that has.
fn field_of(document: &Document, widget: ObjectId) -> ObjectId {
    let mut current = Some(widget);
    for _ in 0..DEPTH {
        let Some(id) = current else { break };
        let Ok(entries) = document.get_dictionary(id) else { break };
        if entries.has(b"T") {
            return id;
        }
        current = parent_of(entries);
    }
    widget
}

fn kind_of(document: &Document, id: ObjectId) -> (Kind, i64) {
    let flags = inherited(document, id, b"Ff").and_then(number).map_or(0, |flags| flags as i64);
    let kind = match inherited(document, id, b"FT").and_then(|kind| kind.as_name().ok()) {
        Some(b"Tx") => Kind::Text,
        Some(b"Ch") if flags & COMBO != 0 => Kind::Select,
        Some(b"Ch") => Kind::List,
        Some(b"Sig") => Kind::Signature,
        Some(b"Btn") if flags & PUSH_BUTTON != 0 => Kind::Button,
        Some(b"Btn") if flags & RADIO != 0 => Kind::Radio,
        Some(b"Btn") => Kind::Checkbox,
        _ => Kind::Button,
    };
    (kind, flags)
}

fn is_widget(entries: &Dictionary) -> bool {
    entries.get(b"Subtype").and_then(Object::as_name).is_ok_and(|subtype| subtype == b"Widget")
}

/// Every widget of the pages, in the order of the pages.
pub fn widgets(document: &Document, pages: &[ObjectId]) -> Vec<Widget> {
    let mut found = Vec::new();
    for (index, &page) in pages.iter().enumerate() {
        for entry in listed(document, page) {
            let Object::Reference(id) = entry else { continue };
            if !document.get_dictionary(id).is_ok_and(is_widget) {
                continue;
            }
            let (kind, flags) = kind_of(document, id);
            found.push(Widget { id, page: index, field: field_of(document, id), kind, flags, name: full_name(document, id) });
        }
    }
    found
}

/// The form of the document, as its catalog names it.
fn form_of(document: &Document) -> Option<&Dictionary> {
    let form = document.catalog().ok()?.get(b"AcroForm").ok()?;
    document.dereference(form).ok()?.1.as_dict().ok()
}

fn has_xfa(document: &Document) -> bool {
    form_of(document).is_some_and(|form| form.get(b"XFA").is_ok_and(|forms| !matches!(forms, Object::Null)))
}

/// The pictures a widget has for its states - "Off" and the name of its "on" - or nothing
/// for a widget that has one picture only.
fn states_of<'a>(document: &'a Document, widget: &'a Dictionary) -> Option<&'a Dictionary> {
    let looks = document.dereference(widget.get(b"AP").ok()?).ok()?.1.as_dict().ok()?;
    match document.dereference(looks.get(b"N").ok()?).ok()?.1 {
        Object::Dictionary(states) => Some(states),
        _ => None,
    }
}

/// The name of the state in which a check box or radio button is on.
fn on_state(document: &Document, widget: ObjectId) -> Option<String> {
    let entries = document.get_dictionary(widget).ok()?;
    states_of(document, entries)?.iter().map(|(name, _)| name).find(|name| name.as_slice() != b"Off").map(|name| String::from_utf8_lossy(name).into_owned())
}

/// The value of a field as text; nothing for a field without one.
fn value_of(document: &Document, field: ObjectId) -> Option<String> {
    match inherited(document, field, b"V")? {
        Object::Array(items) => items.first().and_then(|item| document.dereference(item).ok()).and_then(|(_, item)| text_of(item)),
        value => text_of(value),
    }
}

/// What a drop-down or a list offers: for every choice what is stored, and what is shown.
fn choices_of(document: &Document, field: ObjectId) -> Vec<(String, String)> {
    let Some(Object::Array(options)) = inherited(document, field, b"Opt") else { return Vec::new() };
    options
        .iter()
        .filter_map(|option| document.dereference(option).ok())
        .filter_map(|(_, option)| match option {
            Object::Array(pair) => {
                let texts: Vec<String> = pair.iter().filter_map(|part| document.dereference(part).ok()).filter_map(|(_, part)| text_of(part)).collect();
                Some((texts.first()?.clone(), texts.last()?.clone()))
            }
            single => text_of(single).map(|text| (text.clone(), text)),
        })
        .collect()
}

fn max_length(document: &Document, field: ObjectId) -> usize {
    inherited(document, field, b"MaxLen").and_then(number).filter(|length| *length > 0.0).map_or(0, |length| length as usize)
}

// --------------------------------------------------------------------------- how a field writes

/// What a field says about the text it shows: the font, its size (0 for "as large as fits"),
/// and the numbers of its colour.
#[derive(Debug, PartialEq)]
pub(crate) struct Typed {
    pub(crate) font: Option<String>,
    pub(crate) size: f64,
    pub(crate) colour: Vec<f64>,
}

/// Read the few instructions a field uses to say how its text looks: `/Helv 11 Tf 0 g`.
pub(crate) fn typed(appearance: &str) -> Typed {
    let mut typed = Typed { font: None, size: 0.0, colour: vec![0.0] };
    let mut operands: Vec<&str> = Vec::new();
    for token in appearance.split_ascii_whitespace() {
        match token {
            "Tf" => {
                if let [.., font, size] = operands.as_slice() {
                    typed.font = font.strip_prefix('/').map(str::to_string);
                    typed.size = size.parse::<f64>().ok().filter(|size| size.is_finite() && *size >= 0.0).unwrap_or(0.0);
                }
                operands.clear();
            }
            "g" | "rg" | "k" => {
                let wanted = match token {
                    "g" => 1,
                    "rg" => 3,
                    _ => 4,
                };
                let numbers: Vec<f64> = operands.iter().rev().take(wanted).rev().filter_map(|operand| operand.parse::<f64>().ok()).filter(|part| part.is_finite()).collect();
                if numbers.len() == wanted {
                    typed.colour = numbers;
                }
                operands.clear();
            }
            operand if operand.starts_with('/') || operand.parse::<f64>().is_ok() => operands.push(operand),
            _ => operands.clear(),
        }
    }
    typed
}

/// The instruction that sets a colour given by one, three or four numbers.
pub(crate) fn colour_instruction(parts: &[f64], line: bool) -> Option<String> {
    let name = match (parts.len(), line) {
        (1, false) => "g",
        (1, true) => "G",
        (3, false) => "rg",
        (3, true) => "RG",
        (4, false) => "k",
        (4, true) => "K",
        _ => return None,
    };
    Some(format!("{} {name}\n", parts.iter().map(|part| n(part.clamp(0.0, 1.0))).collect::<Vec<_>>().join(" ")))
}

/// The built-in face that is closest to a font of this name.
pub(crate) fn face_named(name: &str) -> Face {
    // A font that holds only part of its characters carries six letters in front of its name.
    let name = name.split_once('+').map_or(name, |(_, rest)| rest).to_ascii_lowercase();
    // The short names forms use for the built-in fonts: Helv, HeBo, TiRo, TiBI, Cour, CoOb ...
    let short = name.len() == 4;
    let family = if name.contains("cour") || name.contains("mono") || name.contains("consol") || (short && name.starts_with("co")) {
        Family::Mono
    } else if name.contains("times") || name.contains("roman") || name.contains("georgia") || name.contains("garamond") || name.contains("minion") || (name.contains("serif") && !name.contains("sans")) || (short && name.starts_with("ti")) {
        Family::Serif
    } else {
        Family::Sans
    };
    let bold = name.contains("bold") || name.contains("black") || name.contains("heavy") || (short && (name.ends_with("bo") || name.ends_with("bi")));
    let italic = name.contains("italic") || name.contains("oblique") || (short && (name.ends_with("it") || name.ends_with("bi") || name.ends_with("ob")));
    Face { family, bold, italic }
}

/// The fonts that values are written with, in one document.
pub struct FieldFonts {
    /// Fonts for the characters the built-in ones lack.
    added: Vec<ExtraFont>,
    faces: Vec<(Face, Fonts, Embedded)>,
    /// Characters of values that no font here could draw.
    missing: BTreeSet<char>,
}

impl FieldFonts {
    pub fn new(added: Vec<ExtraFont>) -> Self {
        Self { added, faces: Vec::new(), missing: BTreeSet::new() }
    }

    fn position(&mut self, face: Face) -> usize {
        if let Some(position) = self.faces.iter().position(|(known, _, _)| *known == face) {
            return position;
        }
        let mut fonts = Fonts::new(face);
        for font in &self.added {
            fonts.add(font.clone());
        }
        self.faces.push((face, fonts, Embedded::default()));
        self.faces.len() - 1
    }

    /// Say which characters could not be drawn, if there were any.
    pub fn tell(&self, cx: &mut Context) {
        tell_missing(cx, &self.missing.iter().collect::<String>());
    }
}

/// What a widget shows.
enum Shown<'a> {
    Line(&'a str),
    Lines(&'a str),
    /// Every character in a cell of its own, of so many cells.
    Comb(&'a str, usize),
    /// The choices of a list, and the one that is chosen.
    List(&'a [String], Option<usize>),
    /// The words on a button: one line, in its middle.
    Caption(&'a str),
}

/// The box of a widget and what is drawn around its value.
struct Layout {
    width: f64,
    height: f64,
    /// How the picture is turned inside the widget, where the widget is.
    matrix: Option<[f64; 6]>,
    border: f64,
    style: u8,
    background: Option<String>,
    border_colour: Option<String>,
}

fn numbers_in(document: &Document, entries: &Dictionary, key: &[u8]) -> Vec<f64> {
    entries
        .get(key)
        .ok()
        .and_then(|list| document.dereference(list).ok())
        .and_then(|(_, list)| list.as_array().ok())
        .map(|list| list.iter().filter_map(|part| document.dereference(part).ok()).filter_map(|(_, part)| number(part)).collect())
        .unwrap_or_default()
}

fn dictionary_in<'a>(document: &'a Document, entries: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
    document.dereference(entries.get(key).ok()?).ok()?.1.as_dict().ok()
}

fn layout_of(document: &Document, widget: &Dictionary, rect: &Rect) -> Layout {
    let looks = dictionary_in(document, widget, b"MK");
    let turned = looks.and_then(|looks| looks.get(b"R").ok()).and_then(number).map_or(0, |turned| (turned as i64).rem_euclid(360));
    let (width, height, matrix) = match turned {
        90 => (rect.height(), rect.width(), Some([0.0, 1.0, -1.0, 0.0, 0.0, 0.0])),
        180 => (rect.width(), rect.height(), Some([-1.0, 0.0, 0.0, -1.0, 0.0, 0.0])),
        270 => (rect.height(), rect.width(), Some([0.0, -1.0, 1.0, 0.0, 0.0, 0.0])),
        _ => (rect.width(), rect.height(), None),
    };
    let background = looks.and_then(|looks| colour_instruction(&numbers_in(document, looks, b"BG"), false));
    let border_colour = looks.and_then(|looks| colour_instruction(&numbers_in(document, looks, b"BC"), true));
    let style = dictionary_in(document, widget, b"BS");
    let stated = style.and_then(|style| style.get(b"W").ok()).and_then(number).or_else(|| numbers_in(document, widget, b"Border").get(2).copied());
    // A border has a width of 1 unless the field says otherwise - and is drawn only in a colour.
    let border = if border_colour.is_some() { stated.filter(|width| width.is_finite() && *width >= 0.0).unwrap_or(1.0).min(width.min(height) / 2.0) } else { 0.0 };
    let style = style.and_then(|style| style.get(b"S").ok()).and_then(|style| style.as_name().ok()).and_then(|style| style.first().copied()).unwrap_or(b'S');
    Layout { width, height, matrix, border, style, background, border_colour }
}

/// What stands behind the value of a widget: its ground and its border, as the widget asks
/// for them. A radio button has them `round`.
fn frame(layout: &Layout, round: bool) -> String {
    let (width, height) = (layout.width, layout.height);
    let half = layout.border / 2.0;
    // The path around the widget, `inset` away from its edge.
    let path = |inset: f64| {
        if round {
            paint::ellipse_path(&Rect { x0: inset, y0: inset, x1: width - inset, y1: height - inset })
        } else {
            format!("{} {} {} {} re ", n(inset), n(inset), n(width - 2.0 * inset), n(height - 2.0 * inset))
        }
    };
    let mut drawing = String::new();
    if let Some(background) = &layout.background {
        drawing.push_str(&format!("{background}{}f\n", path(0.0)));
    }
    if let (Some(colour), true) = (&layout.border_colour, layout.border > 0.0) {
        drawing.push_str(&format!("{colour}{} w\n", n(layout.border)));
        match layout.style {
            b'U' if !round => drawing.push_str(&format!("0 {} m {} {} l S\n", n(half), n(width), n(half))),
            b'D' => drawing.push_str(&format!("[3] 0 d {}S [] 0 d\n", path(half))),
            _ => drawing.push_str(&format!("{}S\n", path(half))),
        }
    }
    drawing
}

/// The text-look of a field: what it says itself, or what the form says for all its fields.
fn typed_of(document: &Document, widget: ObjectId) -> (Typed, i64) {
    let form = form_of(document);
    let stated = inherited(document, widget, b"DA").or_else(|| form.and_then(|form| form.get(b"DA").ok())).and_then(text_of).unwrap_or_default();
    let alignment = inherited(document, widget, b"Q").or_else(|| form.and_then(|form| form.get(b"Q").ok())).and_then(number).map_or(0, |alignment| alignment as i64);
    (typed(&stated), alignment)
}

/// The built-in face for the font a field names: by what the form says the font is, or by its name.
fn face_of(document: &Document, font: Option<&str>) -> Face {
    let Some(font) = font else { return FORM_FACE };
    let described = form_of(document)
        .and_then(|form| dictionary_in(document, form, b"DR"))
        .and_then(|resources| dictionary_in(document, resources, b"Font"))
        .and_then(|fonts| dictionary_in(document, fonts, font.as_bytes()))
        .and_then(|font| font.get(b"BaseFont").ok())
        .and_then(|name| name.as_name().ok())
        .map(|name| String::from_utf8_lossy(name).into_owned());
    face_named(described.as_deref().unwrap_or(font))
}

/// Write the picture of a widget that shows text, and make it the widget's picture.
fn write_look(document: &mut Document, fonts: &mut FieldFonts, widget: ObjectId, shown: Shown) -> Outcome<()> {
    let entries = document.get_dictionary(widget).map_err(EngineError::internal)?.clone();
    let Some(rect) = rect_of(document, &entries, b"Rect").filter(|rect| !rect.is_empty()) else { return Ok(()) };
    let layout = layout_of(document, &entries, &rect);
    let (typed, alignment) = typed_of(document, widget);
    let alignment = if matches!(shown, Shown::Caption(_)) { 1 } else { alignment };
    let face = face_of(document, typed.font.as_deref());
    let (width, height) = (layout.width, layout.height);

    let mut drawing = frame(&layout, false);
    // A field in cells shows the cells: a line between each two of them.
    if let (Shown::Comb(_, cells), true) = (&shown, layout.border_colour.is_some() && layout.border > 0.0) {
        for cell in 1..*cells {
            let x = width * cell as f64 / *cells as f64;
            drawing.push_str(&format!("{} {} m {} {} l S\n", n(x), n(layout.border), n(x), n(height - layout.border)));
        }
    }
    // What the value may fill: inside the border, and a little away from it.
    let inset = if matches!(layout.style, b'B' | b'I') { 2.0 * layout.border } else { layout.border }.max(1.0);
    let (inner_width, inner_height) = ((width - 2.0 * inset).max(0.0), (height - 2.0 * inset).max(0.0));
    let padding = inset + 1.0;
    let room = (width - 2.0 * padding).max(1.0);
    drawing.push_str(&format!("/Tx BMC\nq\n{} {} {} {} re W n\n", n(inset), n(inset), n(inner_width), n(inner_height)));

    let position = fonts.position(face);
    let (_, face_fonts, embedded) = &mut fonts.faces[position];
    let (ascent, descent) = metrics(face.family);
    let mut names = Names::own();
    let mut behind = String::new();
    let mut text = String::new();
    let mut drawn = String::new();
    let start = |line_width: f64| match alignment {
        1 => (width - line_width) / 2.0,
        2 => width - padding - line_width,
        _ => padding,
    };
    // A line that stands in the middle of the height of the field.
    let level = |size: f64| inset + (inner_height - (ascent + descent) * size) / 2.0 + descent * size;
    match shown {
        Shown::Line(value) | Shown::Caption(value) => {
            let value: String = value.chars().map(|character| if character == '\n' || character == '\r' { ' ' } else { character }).collect();
            let mut size = if typed.size > 0.0 { typed.size } else { (inner_height / 1.35).max(4.0) };
            if typed.size == 0.0 {
                // As large as the height allows, and smaller when the value is longer than the field.
                let natural = face_fonts.width(&value, size);
                if natural > room {
                    size = (size * room / natural).max(4.0);
                }
            }
            let line_width = face_fonts.width(&value, size);
            text.push_str(&paint::text_line(document, &mut names, face_fonts, embedded, &value, size, start(line_width), level(size))?);
            drawn.push_str(&value);
        }
        Shown::Lines(value) => {
            let mut size = if typed.size > 0.0 { typed.size } else { 12.0 };
            let mut lines = paint::wrap(face_fonts, value, size, room);
            while typed.size == 0.0 && size > 4.0 && lines.len() as f64 * size * LEADING > inner_height - 2.0 {
                size -= 0.5;
                lines = paint::wrap(face_fonts, value, size, room);
            }
            let first = height - padding - ascent * size;
            for (row, line) in lines.iter().enumerate() {
                let baseline = first - row as f64 * size * LEADING;
                if baseline < -size {
                    break;
                }
                if !line.trim().is_empty() {
                    text.push_str(&paint::text_line(document, &mut names, face_fonts, embedded, line, size, start(face_fonts.width(line, size)), baseline)?);
                }
            }
            drawn.push_str(value);
        }
        Shown::Comb(value, cells) => {
            let cell = width / cells.max(1) as f64;
            let size = if typed.size > 0.0 { typed.size } else { (inner_height / 1.35).max(4.0).min(cell * 1.4) };
            for (place, character) in value.chars().take(cells).enumerate() {
                let one = character.to_string();
                let x = cell * place as f64 + (cell - face_fonts.width(&one, size)) / 2.0;
                text.push_str(&paint::text_line(document, &mut names, face_fonts, embedded, &one, size, x, level(size))?);
            }
            drawn.push_str(value);
        }
        Shown::List(options, chosen) => {
            let size = if typed.size > 0.0 { typed.size } else { 12.0 };
            let step = size * LEADING;
            let visible = ((inner_height / step).floor() as usize).max(1);
            // The choice that is made is in view.
            let top = chosen.map_or(0, |chosen| (chosen + 1).saturating_sub(visible));
            // Only rows that fit whole: half a row at the lower edge reads as half a word.
            for (row, option) in options.iter().enumerate().skip(top).take(visible) {
                let upper = height - inset - (row - top) as f64 * step;
                if chosen == Some(row) {
                    behind.push_str(&format!("0.6 0.757 0.855 rg {} {} {} {} re f\n", n(inset), n(upper - step), n(inner_width), n(step)));
                }
                text.push_str(&paint::text_line(document, &mut names, face_fonts, embedded, option, size, padding, upper - (step - (ascent + descent) * size) / 2.0 - ascent * size)?);
                drawn.push_str(option);
            }
        }
    }
    fonts.missing.extend(fonts.faces[position].1.missing(&drawn).chars());

    drawing.push_str(&behind);
    drawing.push_str("BT\n");
    drawing.push_str(&colour_instruction(&typed.colour, false).unwrap_or_else(|| "0 g\n".to_string()));
    drawing.push_str(&text);
    drawing.push_str("ET\nQ\nEMC\n");

    let mut head = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Form",
        "BBox" => vec![real(0.0), real(0.0), real(width), real(height)],
        "Resources" => names.into_resources(),
    };
    if let Some(matrix) = layout.matrix {
        head.set("Matrix", matrix.iter().map(|part| real(*part)).collect::<Vec<Object>>());
    }
    let look = document.add_object(paint::stream(head, drawing.into_bytes()));
    set_look(document, widget, look)
}

/// Make `look` the picture a widget shows.
fn set_look(document: &mut Document, widget: ObjectId, look: ObjectId) -> Outcome<()> {
    let present = document.get_dictionary(widget).map_err(EngineError::internal)?.get(b"AP").ok().cloned();
    match present {
        Some(Object::Reference(looks)) if document.get_dictionary(looks).is_ok() => {
            document.get_dictionary_mut(looks).map_err(EngineError::internal)?.set("N", look);
        }
        Some(Object::Dictionary(mut looks)) => {
            looks.set("N", look);
            document.get_dictionary_mut(widget).map_err(EngineError::internal)?.set("AP", looks);
        }
        _ => document.get_dictionary_mut(widget).map_err(EngineError::internal)?.set("AP", dictionary! { "N" => look }),
    }
    Ok(())
}

/// Write the picture of a text field, a drop-down or a list anew from the value it holds.
fn refresh(document: &mut Document, fonts: &mut FieldFonts, widget: &Widget) -> Outcome<()> {
    let value = value_of(document, widget.field).unwrap_or_default();
    match widget.kind {
        Kind::Text => {
            // A password is kept by the field and never shown.
            let value = if widget.flags & PASSWORD != 0 { "*".repeat(value.chars().count()) } else { value };
            let cells = max_length(document, widget.field);
            let shown = if widget.flags & MULTILINE != 0 {
                Shown::Lines(&value)
            } else if widget.flags & COMB != 0 && cells > 0 && widget.flags & PASSWORD == 0 {
                Shown::Comb(&value, cells)
            } else {
                Shown::Line(&value)
            };
            write_look(document, fonts, widget.id, shown)
        }
        Kind::Select => {
            let label = choices_of(document, widget.field).into_iter().find(|(stored, _)| *stored == value).map_or(value, |(_, label)| label);
            write_look(document, fonts, widget.id, Shown::Line(&label))
        }
        Kind::List => {
            let choices = choices_of(document, widget.field);
            let chosen = choices.iter().position(|(stored, _)| *stored == value);
            let labels: Vec<String> = choices.into_iter().map(|(_, label)| label).collect();
            write_look(document, fonts, widget.id, Shown::List(&labels, chosen))
        }
        _ => Ok(()),
    }
}

/// An empty picture, and the picture of a mark, for a check box or radio button that brings none.
fn button_looks(document: &mut Document, widget: ObjectId, kind: Kind) -> Outcome<(ObjectId, ObjectId)> {
    let entries = document.get_dictionary(widget).map_err(EngineError::internal)?.clone();
    let rect = rect_of(document, &entries, b"Rect").unwrap_or(Rect { x0: 0.0, y0: 0.0, x1: 12.0, y1: 12.0 });
    let (width, height) = (rect.width(), rect.height());
    let (typed, _) = typed_of(document, widget);
    let smaller = width.min(height);
    let mark = if kind == Kind::Radio {
        let radius = smaller * 0.25;
        let dot = Rect { x0: width / 2.0 - radius, y0: height / 2.0 - radius, x1: width / 2.0 + radius, y1: height / 2.0 + radius };
        format!("q\n{}{}f\nQ\n", colour_instruction(&typed.colour, false).unwrap_or_default(), paint::ellipse_path(&dot))
    } else {
        let tick = [(width * 0.22, height * 0.52), (width * 0.42, height * 0.28), (width * 0.8, height * 0.76)];
        format!("q\n{}{} w 1 J 1 j\n{}S\nQ\n", colour_instruction(&typed.colour, true).unwrap_or_default(), n((smaller * 0.12).max(1.0)), paint::polyline(&tick))
    };
    // Behind the mark, and where there is none: the ground and the border the widget asks for.
    let behind = frame(&layout_of(document, &entries, &rect), kind == Kind::Radio);
    let head = || dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![real(0.0), real(0.0), real(width), real(height)] };
    let off = document.add_object(paint::stream(head(), behind.clone().into_bytes()));
    let on = document.add_object(paint::stream(head(), (behind + &mark).into_bytes()));
    Ok((off, on))
}

/// Put a check box or a radio button into a state: "Off", or the name of its "on".
fn set_state(document: &mut Document, widget: ObjectId, kind: Kind, state: &str) -> Outcome<()> {
    let known = document.get_dictionary(widget).ok().and_then(|entries| states_of(document, entries)).is_some_and(|states| states.has(state.as_bytes()));
    if !known && state != "Off" {
        // The widget has no picture for this state: without one, a reader would show nothing.
        let (off, on) = button_looks(document, widget, kind)?;
        let mut states = document.get_dictionary(widget).ok().and_then(|entries| states_of(document, entries)).cloned().unwrap_or_default();
        if !states.has(b"Off") {
            states.set("Off", off);
        }
        states.set(state, on);
        let present = document.get_dictionary(widget).map_err(EngineError::internal)?.get(b"AP").ok().cloned();
        let mut looks = match present {
            Some(Object::Reference(looks)) => document.get_dictionary(looks).cloned().unwrap_or_default(),
            Some(Object::Dictionary(looks)) => looks,
            _ => Dictionary::new(),
        };
        looks.set("N", states);
        document.get_dictionary_mut(widget).map_err(EngineError::internal)?.set("AP", looks);
    }
    document.get_dictionary_mut(widget).map_err(EngineError::internal)?.set("AS", Object::Name(state.as_bytes().to_vec()));
    Ok(())
}

/// Whether an annotation brings a picture of itself: one picture, or one for each of its states.
pub fn has_look(document: &Document, entries: &Dictionary) -> bool {
    dictionary_in(document, entries, b"AP").and_then(|looks| looks.get(b"N").ok()).and_then(|look| document.dereference(look).ok()).is_some_and(|(_, look)| match look {
        Object::Stream(_) => true,
        Object::Dictionary(states) => !states.is_empty(),
        _ => false,
    })
}

/// Whether a reader would have to draw this widget itself: it brings no picture, or its form
/// asks readers to draw what its fields hold.
pub(crate) fn wants_look(document: &Document, widget: &Widget, reader_draws: bool) -> bool {
    let has_look = document.get_dictionary(widget.id).is_ok_and(|entries| has_look(document, entries));
    match widget.kind {
        Kind::Text | Kind::Select | Kind::List => reader_draws || !has_look,
        Kind::Checkbox | Kind::Radio | Kind::Button => !has_look,
        Kind::Signature => false,
    }
}

/// Give a picture to every widget that a reader would have to draw itself: one that has none
/// of its own, and - where the form leaves drawing its fields to the reader - every field that
/// holds text. What the field holds is then what the page shows: its value, and the ground,
/// the border and the words its description asks for. Done before the fields of a form are
/// made part of their pages, and before a page is drawn or read.
pub fn ensure_looks(document: &mut Document, pages: &[ObjectId], fonts: &mut FieldFonts) -> Outcome<()> {
    let reader_draws = reader_draws(document);
    for widget in widgets(document, pages) {
        if !wants_look(document, &widget, reader_draws) && !matches!(widget.kind, Kind::Checkbox | Kind::Radio) {
            continue;
        }
        let Ok(entries) = document.get_dictionary(widget.id) else { continue };
        match widget.kind {
            Kind::Text | Kind::Select | Kind::List => refresh(document, fonts, &widget)?,
            Kind::Checkbox | Kind::Radio => {
                let state = entries.get(b"AS").ok().and_then(text_of).or_else(|| if widget.kind == Kind::Checkbox { value_of(document, widget.field) } else { None });
                match state.filter(|state| state != "Off" && !state.is_empty()) {
                    Some(state) => set_state(document, widget.id, widget.kind, &state)?,
                    // Off, and without a picture of itself: it shows its ground and its border.
                    None if !has_look(document, entries) => {
                        let (off, _) = button_looks(document, widget.id, widget.kind)?;
                        let entries = document.get_dictionary_mut(widget.id).map_err(EngineError::internal)?;
                        entries.set("AP", dictionary! { "N" => dictionary! { "Off" => off } });
                        entries.set("AS", "Off");
                    }
                    None => {}
                }
            }
            Kind::Button => {
                // The words on a button stand in its description, not in a value.
                let words = dictionary_in(document, entries, b"MK").and_then(|described| described.get(b"CA").ok()).and_then(text_of).unwrap_or_default();
                write_look(document, fonts, widget.id, Shown::Caption(&words))?;
            }
            Kind::Signature => {}
        }
    }
    Ok(())
}

// --------------------------------------------------------------------------- what the interface asks

/// Where a rectangle of a page lies in the page as it is shown: left, top, width and height
/// as parts of the page.
fn shown_rect(document: &Document, page: ObjectId, rect: &Rect) -> [f64; 4] {
    let crop = crop_box(document, page);
    let turned = rotation(document, page);
    let shown = |x: f64, y: f64| match turned {
        90 => (y - crop.y0, x - crop.x0),
        180 => (crop.x1 - x, y - crop.y0),
        270 => (crop.y1 - y, crop.x1 - x),
        _ => (x - crop.x0, crop.y1 - y),
    };
    let (first, second) = (shown(rect.x0, rect.y0), shown(rect.x1, rect.y1));
    let (width, height) = visible_size(document, page);
    let (left, top) = (first.0.min(second.0), first.1.min(second.1));
    [left / width, top / height, (first.0 - second.0).abs() / width, (first.1 - second.1).abs() / height]
}

/// The fields of a form as the interface shows them: `fields`, `xfa` and `pages`.
pub fn describe(input: &InputFile) -> Outcome<Vec<(String, Value)>> {
    let opened = open_pdf(input, 0)?;
    let document = &opened.document;
    let mut fields = Vec::new();
    for widget in widgets(document, &opened.pages) {
        let Ok(entries) = document.get_dictionary(widget.id) else { continue };
        let rect = rect_of(document, entries, b"Rect").unwrap_or(Rect { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 });
        let label = inherited(document, widget.id, b"TU").and_then(text_of).unwrap_or_default();
        let mut entry = vec![
            ("name".to_string(), Value::from(widget.name.as_str())),
            ("label".to_string(), Value::from(label)),
            ("type".to_string(), Value::from(widget.kind.label())),
            ("page".to_string(), Value::from(widget.page + 1)),
            ("rect".to_string(), Value::List(shown_rect(document, opened.pages[widget.page], &rect).iter().map(|part| Value::Float(*part)).collect())),
            ("readOnly".to_string(), Value::from(widget.flags & READ_ONLY != 0)),
            ("required".to_string(), Value::from(widget.flags & REQUIRED != 0)),
        ];
        let value = value_of(document, widget.field).unwrap_or_default();
        match widget.kind {
            Kind::Text => {
                entry.push(("value".to_string(), Value::from(value)));
                entry.push(("multiline".to_string(), Value::from(widget.flags & MULTILINE != 0)));
                entry.push(("password".to_string(), Value::from(widget.flags & PASSWORD != 0)));
                entry.push(("maxLength".to_string(), Value::from(max_length(document, widget.field))));
                entry.push(("fontSize".to_string(), Value::Float(typed_of(document, widget.id).0.size)));
            }
            Kind::Checkbox | Kind::Radio => {
                // A radio button is on when its own state says so; a check box when its field does.
                let state = if widget.kind == Kind::Radio { entries.get(b"AS").ok().and_then(text_of).filter(|state| !state.is_empty()).unwrap_or(value) } else { value };
                entry.push(("onState".to_string(), Value::from(on_state(document, widget.id).unwrap_or_else(|| "Yes".to_string()))));
                entry.push(("checked".to_string(), Value::from(!state.is_empty() && state != "Off")));
                entry.push(("value".to_string(), Value::from(state)));
            }
            Kind::Select | Kind::List => {
                let options = choices_of(document, widget.field)
                    .into_iter()
                    .map(|(stored, label)| Value::Map(vec![("value".to_string(), Value::from(stored)), ("label".to_string(), Value::from(label))]))
                    .collect();
                entry.push(("options".to_string(), Value::List(options)));
                entry.push(("value".to_string(), Value::from(value)));
            }
            Kind::Signature | Kind::Button => {}
        }
        fields.push(Value::Map(entry));
    }
    let xfa = fields.is_empty() && has_xfa(document);
    Ok(vec![("fields".to_string(), Value::List(fields)), ("xfa".to_string(), Value::from(xfa)), ("pages".to_string(), Value::from(opened.pages.len()))])
}

// --------------------------------------------------------------------------- filling

/// Fill PDF forms: the values a visitor typed, written into the fields.
pub struct Fill {
    values: Vec<(String, Value)>,
    /// Make the fields part of their pages when they are filled.
    flatten: bool,
    letters: Letters,
    pages: usize,
    widgets: usize,
    filled: usize,
}

impl Fill {
    pub fn new(options: &Options) -> Outcome<Self> {
        let Some(Value::Map(values)) = find(options, "values") else { return Err(EngineError::invalid("The form values are missing.")) };
        let mut letters = Letters::default();
        letters.add(FORM_FACE, "");
        for (_, value) in values {
            if let Value::Text(text) = value {
                letters.add(FORM_FACE, text);
            }
        }
        Ok(Self { values: values.clone(), flatten: opt_bool(options, "flatten", false), letters, pages: 0, widgets: 0, filled: 0 })
    }
}

/// What a value given for a field is as text.
fn given_text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        other => as_text(other),
    }
}

/// The form of the document, to be changed.
fn form_mut(document: &mut Document) -> Option<&mut Dictionary> {
    match document.catalog().ok()?.get(b"AcroForm").ok()?.clone() {
        Object::Reference(form) => document.get_dictionary_mut(form).ok(),
        Object::Dictionary(_) => match document.catalog_mut().ok()?.get_mut(b"AcroForm").ok()? {
            Object::Dictionary(form) => Some(form),
            _ => None,
        },
        _ => None,
    }
}

/// Whether the form leaves drawing its fields to the reader.
pub(crate) fn reader_draws(document: &Document) -> bool {
    form_of(document).and_then(|form| form.get(b"NeedAppearances").ok()).and_then(|flag| flag.as_bool().ok()).unwrap_or(false)
}

/// Take away what a form says a second time in another form language (XFA). A reader that
/// knows that language shows it instead of the fields - with the values it had before.
fn drop_second_form(document: &mut Document) {
    if let Some(form) = form_mut(document) {
        form.remove(b"XFA");
    }
    if let Ok(catalog) = document.catalog_mut() {
        catalog.remove(b"NeedsRendering");
    }
}

impl Each for Fill {
    fn suffix(&self) -> &'static str {
        "-filled"
    }

    fn font_wanted(&self) -> Option<(&'static str, String)> {
        self.letters.wanted()
    }

    fn font(&mut self, font: Option<ExtraFont>) {
        self.letters.font(font);
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        let pages = file.opened.pages.clone();
        let document = file.document();
        let all = widgets(document, &pages);
        self.pages = pages.len();
        self.widgets = all.len();

        // The widgets of each field, in the order the fields come on the pages.
        let mut fields: Vec<(ObjectId, Vec<usize>)> = Vec::new();
        for (position, widget) in all.iter().enumerate() {
            match fields.iter_mut().find(|(field, _)| *field == widget.field) {
                Some((_, members)) => members.push(position),
                None => fields.push((widget.field, vec![position])),
            }
        }

        let mut fonts = FieldFonts::new(self.letters.added_to(FORM_FACE).to_vec());
        let mut read_only = 0;
        let mut filled = 0;
        let total = fields.len().max(1);
        for (done, (field, members)) in fields.iter().enumerate() {
            let first = &all[members[0]];
            let Some((_, value)) = self.values.iter().find(|(name, _)| *name == first.name) else { continue };
            if !matches!(first.kind, Kind::Text | Kind::Checkbox | Kind::Radio | Kind::Select | Kind::List) {
                continue;
            }
            if first.flags & READ_ONLY != 0 {
                read_only += members.len();
                continue;
            }
            let name = first.name.as_str();
            match first.kind {
                Kind::Text => {
                    let text = given_text(value);
                    let length = text.chars().count();
                    let limit = max_length(document, *field);
                    if limit > 0 && length > limit {
                        return Err(EngineError::invalid(format!("The value for “{name}” is longer than the {limit} characters this field allows.")));
                    }
                    if length > MAX_VALUE {
                        return Err(EngineError::new("LIMIT_EXCEEDED", format!("The value for “{name}” is too long.")));
                    }
                    let entries = document.get_dictionary_mut(*field).map_err(EngineError::internal)?;
                    entries.set("V", text_string(&text));
                    // A second form of the value, with its own formatting, would be the old one.
                    entries.remove(b"RV");
                    for &member in members {
                        refresh(document, &mut fonts, &all[member])?;
                    }
                }
                Kind::Checkbox => {
                    let on = truthy(Some(value)) && !matches!(given_text(value).to_lowercase().as_str(), "off" | "false" | "0" | "no");
                    let mut stored = "Off".to_string();
                    for &member in members {
                        let state = if on { on_state(document, all[member].id).unwrap_or_else(|| "Yes".to_string()) } else { "Off".to_string() };
                        set_state(document, all[member].id, Kind::Checkbox, &state)?;
                        if on && stored == "Off" {
                            stored = state;
                        }
                    }
                    document.get_dictionary_mut(*field).map_err(EngineError::internal)?.set("V", Object::Name(stored.into_bytes()));
                }
                Kind::Radio => {
                    let wanted = if truthy(Some(value)) { given_text(value) } else { String::new() };
                    let mut stored = "Off".to_string();
                    for &member in members {
                        let own = on_state(document, all[member].id);
                        let on = !wanted.is_empty() && own.as_deref() == Some(wanted.as_str());
                        set_state(document, all[member].id, Kind::Radio, if on { &wanted } else { "Off" })?;
                        if on {
                            stored = wanted.clone();
                        }
                    }
                    document.get_dictionary_mut(*field).map_err(EngineError::internal)?.set("V", Object::Name(stored.into_bytes()));
                }
                Kind::Select | Kind::List => {
                    let text = given_text(value);
                    let choices = choices_of(document, *field);
                    let chosen = choices.iter().position(|(stored, _)| *stored == text).or_else(|| choices.iter().position(|(_, label)| *label == text));
                    let typed_in = first.kind == Kind::Select && first.flags & EDITABLE != 0;
                    if !text.is_empty() && !choices.is_empty() && chosen.is_none() && !typed_in {
                        let offered: Vec<&str> = choices.iter().take(12).map(|(_, label)| label.as_str()).collect();
                        return Err(EngineError::invalid(format!("“{text}” is not one of the choices for “{name}”. Choose one of: {}.", offered.join(", "))));
                    }
                    let stored = chosen.map_or(text, |chosen| choices[chosen].0.clone());
                    let entries = document.get_dictionary_mut(*field).map_err(EngineError::internal)?;
                    entries.set("V", text_string(&stored));
                    // Which of its choices a list shows as chosen, by their places.
                    match chosen {
                        Some(chosen) if first.kind == Kind::List => entries.set("I", vec![Object::Integer(chosen as i64)]),
                        _ => {
                            entries.remove(b"I");
                        }
                    }
                    for &member in members {
                        refresh(document, &mut fonts, &all[member])?;
                    }
                }
                Kind::Signature | Kind::Button => {}
            }
            filled += members.len();
            if done % 20 == 0 {
                cx.progress(0.8 * (done + 1) as f64 / total as f64, &format!("Filling field {} of {}", done + 1, fields.len()));
            }
        }

        if all.is_empty() {
            return Err(EngineError::new(
                "NO_FORM_FIELDS",
                if has_xfa(document) {
                    "This PDF uses an XFA (Adobe LiveCycle) form, which is not supported."
                } else {
                    "This PDF has no fillable form fields. Use the Add text tool to type on top of a flat form."
                },
            ));
        }
        if filled == 0 {
            return Err(EngineError::new("NOTHING_TO_DO", "No field values were provided, so the form was not changed."));
        }
        self.filled = filled;
        if read_only > 0 {
            cx.note(format!("{} could not be changed.", plural(read_only, "read-only field")));
        }
        if reader_draws(document) {
            // The form left drawing its fields to the reader, and each reader draws them its own
            // way - some would draw over what was just written. Every field gets its picture
            // here instead, from what it holds, and the form stops asking.
            ensure_looks(document, &pages, &mut fonts)?;
            if let Some(form) = form_mut(document) {
                form.set("NeedAppearances", false);
            }
        }
        fonts.tell(cx);
        drop_second_form(document);
        let calculates = form_of(document).and_then(|form| dictionary_or_list_length(document, form, b"CO")).is_some_and(|fields| fields > 0);
        if self.flatten {
            crate::bake::bake(document, &pages, false, true)?;
            cx.note("The form was flattened: the values are now part of the page and can no longer be edited.");
        } else if calculates {
            cx.note("This form works some of its fields out from others with a script. That is not done here: open the result in a PDF reader to bring those fields up to date.");
        }
        cx.progress(0.9, "Writing the PDF");
        Ok(Some(Vec::new()))
    }

    fn end(&mut self, _cx: &mut Context, _files: usize) -> Outcome<Vec<(String, Value)>> {
        Ok(vec![
            ("pages".to_string(), Value::from(self.pages)),
            ("fields".to_string(), Value::from(self.widgets)),
            ("filled".to_string(), Value::from(self.filled)),
            ("flattened".to_string(), Value::from(self.flatten)),
        ])
    }
}

/// How many entries the list under `key` has.
fn dictionary_or_list_length(document: &Document, entries: &Dictionary, key: &[u8]) -> Option<usize> {
    document.dereference(entries.get(key).ok()?).ok()?.1.as_array().ok().map(Vec::len)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn how_a_field_writes_is_read_from_its_few_instructions() {
        assert_eq!(typed("0 0 0 rg /Helv 0 Tf"), Typed { font: Some("Helv".to_string()), size: 0.0, colour: vec![0.0, 0.0, 0.0] });
        assert_eq!(typed("/TiBo 11.5 Tf 0.2 g"), Typed { font: Some("TiBo".to_string()), size: 11.5, colour: vec![0.2] });
        assert_eq!(typed("0 0 0 1 k /F1 9 Tf"), Typed { font: Some("F1".to_string()), size: 9.0, colour: vec![0.0, 0.0, 0.0, 1.0] });
        // Anything else is passed over; what is not a number is not a colour.
        assert_eq!(typed("q 1 0 0 1 0 0 cm (x) rg /Cour -3 Tf"), Typed { font: Some("Cour".to_string()), size: 0.0, colour: vec![0.0] });
        assert_eq!(typed(""), Typed { font: None, size: 0.0, colour: vec![0.0] });
    }

    #[test]
    fn colours_are_written_as_they_were_given() {
        assert_eq!(colour_instruction(&[0.5], false).as_deref(), Some("0.5 g\n"));
        assert_eq!(colour_instruction(&[1.0, 0.0, 0.0], true).as_deref(), Some("1 0 0 RG\n"));
        assert_eq!(colour_instruction(&[0.0, 0.0, 0.0, 1.0], false).as_deref(), Some("0 0 0 1 k\n"));
        assert_eq!(colour_instruction(&[], false), None);
        assert_eq!(colour_instruction(&[7.0], true).as_deref(), Some("1 G\n"));
    }

    #[test]
    fn a_font_is_matched_to_the_built_in_face_closest_to_it() {
        let face = |family, bold, italic| Face { family, bold, italic };
        assert_eq!(face_named("Helv"), face(Family::Sans, false, false));
        assert_eq!(face_named("HeBo"), face(Family::Sans, true, false));
        assert_eq!(face_named("TiBI"), face(Family::Serif, true, true));
        assert_eq!(face_named("CoOb"), face(Family::Mono, false, true));
        assert_eq!(face_named("ABCDEF+TimesNewRomanPS-BoldItalicMT"), face(Family::Serif, true, true));
        assert_eq!(face_named("ArialMT"), face(Family::Sans, false, false));
        assert_eq!(face_named("CourierNewPS-BoldMT"), face(Family::Mono, true, false));
        assert_eq!(face_named("Helvetica"), face(Family::Sans, false, false));
    }

    /// A form with one field of each kind on one page of 600 x 800.
    fn form() -> (Document, Vec<ObjectId>) {
        let mut document = Document::with_version("1.7");
        let page = document.new_object_id();
        let rect = |x: f64, y: f64, width: f64, height: f64| vec![real(x), real(y), real(x + width), real(y + height)];
        let name = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => text_string("name"), "Rect" => rect(100.0, 700.0, 200.0, 20.0), "DA" => Object::string_literal("/Helv 0 Tf 0 g"), "TU" => text_string("Your name"), "P" => page });
        let agree = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "FT" => "Btn", "T" => text_string("agree"), "Rect" => rect(100.0, 650.0, 14.0, 14.0), "V" => "Off", "AS" => "Off", "P" => page });
        let group = document.new_object_id();
        let off = document.add_object(paint::stream(dictionary! { "Subtype" => "Form", "BBox" => rect(0.0, 0.0, 14.0, 14.0) }, Vec::new()));
        let button = |document: &mut Document, state: &str, x: f64| {
            let mut states = Dictionary::new();
            states.set(state, off);
            states.set("Off", off);
            document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "Parent" => group, "Rect" => rect(x, 600.0, 14.0, 14.0), "AS" => "Off", "AP" => dictionary! { "N" => states }, "P" => page })
        };
        let basic = button(&mut document, "basic", 100.0);
        let pro = button(&mut document, "pro", 200.0);
        document.objects.insert(group, Object::Dictionary(dictionary! { "FT" => "Btn", "Ff" => RADIO, "T" => text_string("plan"), "V" => "Off", "Kids" => vec![Object::Reference(basic), Object::Reference(pro)] }));
        let country = document.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Widget", "FT" => "Ch", "Ff" => COMBO, "T" => text_string("country"), "Rect" => rect(100.0, 550.0, 140.0, 20.0),
            "Opt" => vec![text_string("Norway"), Object::Array(vec![text_string("ES"), text_string("Spain")])], "V" => text_string("Norway"), "P" => page
        });
        let locked = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "Ff" => READ_ONLY, "T" => text_string("locked"), "Rect" => rect(100.0, 500.0, 200.0, 20.0), "V" => text_string("fixed"), "P" => page });
        let all = vec![name, agree, basic, pro, country, locked];
        document.objects.insert(page, Object::Dictionary(dictionary! { "Type" => "Page", "MediaBox" => rect(0.0, 0.0, 600.0, 800.0), "Annots" => all.iter().map(|id| Object::Reference(*id)).collect::<Vec<Object>>() }));
        let fields = vec![name, agree, group, country, locked];
        let form = document.add_object(dictionary! { "Fields" => fields.iter().map(|id| Object::Reference(*id)).collect::<Vec<Object>>() });
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "AcroForm" => form });
        document.trailer.set("Root", catalog);
        (document, vec![page])
    }

    #[test]
    fn the_widgets_of_a_form_with_their_fields_and_kinds() {
        let (document, pages) = form();
        let found = widgets(&document, &pages);
        assert_eq!(found.iter().map(|widget| (widget.name.as_str(), widget.kind)).collect::<Vec<_>>(), vec![
            ("name", Kind::Text),
            ("agree", Kind::Checkbox),
            ("plan", Kind::Radio),
            ("plan", Kind::Radio),
            ("country", Kind::Select),
            ("locked", Kind::Text),
        ]);
        // Both buttons belong to the group above them; every other widget is its own field.
        assert_eq!(found[2].field, found[3].field);
        assert_ne!(found[2].field, found[2].id);
        assert_eq!(found[0].field, found[0].id);
        assert_eq!(on_state(&document, found[3].id).as_deref(), Some("pro"));
        assert_eq!(choices_of(&document, found[4].field), vec![("Norway".to_string(), "Norway".to_string()), ("ES".to_string(), "Spain".to_string())]);
        assert!(found[5].flags & READ_ONLY != 0);
    }

    #[test]
    fn a_rectangle_of_a_turned_page_is_found_where_the_page_shows_it() {
        let mut document = Document::with_version("1.7");
        let page = document.add_object(dictionary! { "Type" => "Page", "MediaBox" => vec![real(0.0), real(0.0), real(600.0), real(800.0)], "Rotate" => 90 });
        // Near the lower left corner of the page itself: on the page as shown, turned clockwise, that is the upper left.
        let shown = shown_rect(&document, page, &Rect { x0: 10.0, y0: 20.0, x1: 110.0, y1: 40.0 });
        let expected = [20.0 / 800.0, 10.0 / 600.0, 20.0 / 800.0, 100.0 / 600.0];
        assert!(shown.iter().zip(expected).all(|(got, wanted)| (got - wanted).abs() < 1e-9), "{shown:?}");
        document.get_dictionary_mut(page).unwrap().set("Rotate", 0);
        let upright = shown_rect(&document, page, &Rect { x0: 10.0, y0: 20.0, x1: 110.0, y1: 40.0 });
        assert!((upright[1] - 760.0 / 800.0).abs() < 1e-9 && (upright[2] - 100.0 / 600.0).abs() < 1e-9);
    }

    #[test]
    fn a_text_field_gets_the_picture_of_its_value() {
        let (mut document, pages) = form();
        let name = widgets(&document, &pages)[0].clone();
        document.get_dictionary_mut(name.field).unwrap().set("V", text_string("Ada (Lovelace)"));
        let mut fonts = FieldFonts::new(Vec::new());
        refresh(&mut document, &mut fonts, &name).unwrap();
        let look = document.get_dictionary(name.id).unwrap().get(b"AP").and_then(Object::as_dict).and_then(|looks| looks.get(b"N")).and_then(Object::as_reference).unwrap();
        let stream = document.get_object(look).and_then(Object::as_stream).unwrap();
        let drawing = String::from_utf8(stream.get_plain_content().unwrap()).unwrap();
        // As large as the height allows: 18 of 20 points are inside the field, and a line takes 1.35 times its size.
        assert!(drawing.contains("/PlF1 13.3333 Tf\n(Ada \\(Lovelace\\)) Tj"), "{drawing}");
        assert!(drawing.starts_with("/Tx BMC\nq\n1 1 198 18 re W n\nBT\n0 g\n1 0 0 1 2 "), "{drawing}");
        assert!(stream.dict.get(b"Resources").and_then(Object::as_dict).unwrap().has(b"Font"));
        assert!(fonts.missing.is_empty());
    }

    #[test]
    fn a_button_without_a_picture_for_its_state_gets_one() {
        let (mut document, pages) = form();
        let agree = widgets(&document, &pages)[1].clone();
        assert_eq!(on_state(&document, agree.id), None);
        set_state(&mut document, agree.id, Kind::Checkbox, "Yes").unwrap();
        let entries = document.get_dictionary(agree.id).unwrap();
        assert_eq!(entries.get(b"AS").and_then(Object::as_name).unwrap(), b"Yes");
        assert_eq!(on_state(&document, agree.id).as_deref(), Some("Yes"));
        assert!(states_of(&document, entries).unwrap().has(b"Off"));
    }
}
