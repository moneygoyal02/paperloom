//! Pages: which ones are meant, how large they are as they are shown, and taking a document apart.

use std::collections::{BTreeMap, BTreeSet};

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};

use crate::error::{EngineError, Outcome};
use crate::host::Env;
use crate::options::{as_text, opt_int, Options};
use crate::outline::{read_outline, write_outline, OutlineEntry};
use crate::pdf::{inherited, new_file_id, real, self_contained_page};
use crate::value::Value;

// --------------------------------------------------------------------------- which pages

/// Turn "1-3, 7, 10-" (counted from 1, order kept) into page positions counted from 0.
///
/// Also understands "all", "odd", "even", "last" and ranges that run backwards, such as "9-5".
pub fn parse_pages(spec: Option<&Value>, page_count: usize, what: &str) -> Outcome<Vec<usize>> {
    let nothing = || EngineError::invalid(format!("No {what} were selected."));
    let tokens: Vec<String> = match spec {
        None => return Err(nothing()),
        Some(Value::List(items)) => items.iter().map(as_text).collect(),
        Some(other) => as_text(other)
            .split(|character: char| character == ',' || character == ';' || character.is_whitespace())
            .filter(|token| !token.is_empty())
            .map(str::to_string)
            .collect(),
    };
    if tokens.is_empty() {
        return Err(nothing());
    }
    if tokens.len() > 50_000 {
        return Err(EngineError::invalid("The page selection is too long."));
    }

    let resolve = |text: &str| -> Outcome<usize> {
        if text == "last" {
            return Ok(page_count);
        }
        if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(EngineError::invalid(format!("“{text}” is not a page number. Use a form like 1-3, 5, 8-.")));
        }
        match text.parse::<usize>() {
            Ok(number) if number >= 1 && number <= page_count => Ok(number),
            _ => Err(EngineError::invalid(format!(
                "Page {} does not exist. This document has {page_count} page{}.",
                text.trim_start_matches('0').parse::<u128>().map(|number| number.to_string()).unwrap_or_else(|_| "0".to_string()),
                if page_count == 1 { "" } else { "s" }
            ))),
        }
    };

    let mut pages = Vec::new();
    for raw in &tokens {
        let token = raw.trim().to_lowercase();
        match token.as_str() {
            "all" => pages.extend(0..page_count),
            "odd" => pages.extend((0..page_count).step_by(2)),
            "even" => pages.extend((1..page_count).step_by(2)),
            _ => match token.split_once('-') {
                Some((left, right)) => {
                    let first = if left.is_empty() { 1 } else { resolve(left)? };
                    let last = if right.is_empty() { page_count } else { resolve(right)? };
                    if last >= first {
                        pages.extend((first..=last).map(|number| number - 1));
                    } else {
                        pages.extend((last..=first).rev().map(|number| number - 1));
                    }
                }
                None => pages.push(resolve(&token)? - 1),
            },
        }
        if pages.len() > 2_000_000 {
            return Err(EngineError::invalid("The page selection is too long."));
        }
    }
    Ok(pages)
}

/// The pages from "fromPage" to "toPage", both counted from 1 and both included; 0 or nothing means "from the start" or "to the end".
pub fn page_window(options: &Options, page_count: usize) -> Outcome<std::ops::Range<usize>> {
    let first = match opt_int(options, "fromPage", 1, 0, 1_000_000)? {
        0 => 1,
        number => number as usize,
    };
    let last = match opt_int(options, "toPage", 0, 0, 1_000_000)? {
        0 => page_count,
        number => number as usize,
    };
    let first = first.clamp(1, page_count.max(1));
    let last = last.clamp(1, page_count.max(1));
    if last < first {
        return Err(EngineError::invalid("The last page must not be before the first page."));
    }
    Ok(first - 1..last)
}

// --------------------------------------------------------------------------- how large

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

impl Rect {
    pub fn new(x0: f64, y0: f64, x1: f64, y1: f64) -> Self {
        Self { x0: x0.min(x1), y0: y0.min(y1), x1: x0.max(x1), y1: y0.max(y1) }
    }

    pub fn width(&self) -> f64 {
        self.x1 - self.x0
    }

    pub fn height(&self) -> f64 {
        self.y1 - self.y0
    }

    pub fn is_empty(&self) -> bool {
        !(self.x1 > self.x0 && self.y1 > self.y0)
    }

    pub fn intersect(&self, other: &Rect) -> Rect {
        Rect { x0: self.x0.max(other.x0), y0: self.y0.max(other.y0), x1: self.x1.min(other.x1), y1: self.y1.min(other.y1) }
    }

    pub fn to_object(&self) -> Object {
        Object::Array(vec![real(self.x0), real(self.y0), real(self.x1), real(self.y1)])
    }

    /// The smallest upright rectangle around this one after `matrix` has moved it.
    pub fn transformed(&self, matrix: &Matrix) -> Rect {
        let (ax, ay) = matrix.apply(self.x0, self.y0);
        let (bx, by) = matrix.apply(self.x1, self.y1);
        Rect::new(ax, ay, bx, by)
    }
}

/// A transformation as PDF writes it: `x' = a x + c y + e`, `y' = b x + d y + f`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Matrix(pub [f64; 6]);

impl Matrix {
    pub fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        let [a, b, c, d, e, f] = self.0;
        (a * x + c * y + e, b * x + d * y + f)
    }

    /// First this transformation, then `next`.
    pub fn then(&self, next: &Matrix) -> Matrix {
        let [a, b, c, d, e, f] = self.0;
        let [na, nb, nc, nd, ne, nf] = next.0;
        Matrix([a * na + b * nc, a * nb + b * nd, c * na + d * nc, c * nb + d * nd, e * na + f * nc + ne, e * nb + f * nd + nf])
    }
}

/// A number, whether it is written as a whole number or not.
pub fn number(object: &Object) -> Option<f64> {
    match object {
        Object::Integer(value) => Some(*value as f64),
        Object::Real(value) => Some(f64::from(*value)),
        _ => None,
    }
}

fn numbers(document: &Document, object: &Object) -> Option<Vec<f64>> {
    let (_, object) = document.dereference(object).ok()?;
    object.as_array().ok()?.iter().map(|part| document.dereference(part).ok().and_then(|(_, part)| number(part))).collect()
}

fn rect_of(document: &Document, object: &Object) -> Option<Rect> {
    let parts = numbers(document, object)?;
    (parts.len() >= 4 && parts.iter().all(|part| part.is_finite())).then(|| Rect::new(parts[0], parts[1], parts[2], parts[3]))
}

/// US Letter, which readers assume for a page that does not say how large it is.
const DEFAULT_PAGE: Rect = Rect { x0: 0.0, y0: 0.0, x1: 612.0, y1: 792.0 };

pub fn media_box(document: &Document, page: ObjectId) -> Rect {
    inherited(document, page, b"MediaBox").and_then(|value| rect_of(document, &value)).filter(|rect| !rect.is_empty()).unwrap_or(DEFAULT_PAGE)
}

/// The part of the page a reader shows, in the page's own coordinates.
pub fn crop_box(document: &Document, page: ObjectId) -> Rect {
    let media = media_box(document, page);
    inherited(document, page, b"CropBox")
        .and_then(|value| rect_of(document, &value))
        .map(|crop| crop.intersect(&media))
        .filter(|crop| !crop.is_empty())
        .unwrap_or(media)
}

/// How far the page is turned clockwise when it is shown: 0, 90, 180 or 270.
pub fn rotation(document: &Document, page: ObjectId) -> i64 {
    let turned = inherited(document, page, b"Rotate")
        .and_then(|value| document.dereference(&value).ok().and_then(|(_, value)| number(value)))
        .map_or(0, |value| value as i64);
    let turned = turned.rem_euclid(360);
    if turned % 90 == 0 {
        turned
    } else {
        0
    }
}

/// Width and height of the page as it is shown.
pub fn visible_size(document: &Document, page: ObjectId) -> (f64, f64) {
    let crop = crop_box(document, page);
    if rotation(document, page) % 180 == 0 {
        (crop.width(), crop.height())
    } else {
        (crop.height(), crop.width())
    }
}

/// Where a point of the page as it is shown - x to the right, y down, from the top left corner -
/// lies in the page's own coordinates.
pub fn shown_to_own(crop: &Rect, rotation: i64, x: f64, y: f64) -> (f64, f64) {
    match rotation {
        90 => (crop.x0 + y, crop.y0 + x),
        180 => (crop.x1 - x, crop.y0 + y),
        270 => (crop.x1 - y, crop.y1 - x),
        _ => (crop.x0 + x, crop.y1 - y),
    }
}

// --------------------------------------------------------------------------- the content of a page

/// Small streams that many pages of one document share.
#[derive(Default)]
pub struct Shared {
    streams: BTreeMap<Vec<u8>, ObjectId>,
}

impl Shared {
    /// The stream with this content, made once for the document.
    pub fn stream(&mut self, document: &mut Document, content: &[u8]) -> ObjectId {
        if let Some(&id) = self.streams.get(content) {
            return id;
        }
        let id = document.add_object(Stream::new(Dictionary::new(), content.to_vec()));
        self.streams.insert(content.to_vec(), id);
        id
    }
}

/// Put `under` before what the page draws and `over` after it. What the page draws itself is
/// enclosed, so that nothing it sets - a colour, a transformation - reaches what is added.
pub fn add_layers(document: &mut Document, shared: &mut Shared, page: ObjectId, under: Option<ObjectId>, over: Option<ObjectId>) -> Outcome<()> {
    let mut contents = Vec::new();
    contents.extend(under.map(Object::Reference));
    contents.push(Object::Reference(shared.stream(document, b"q")));
    contents.extend(document.get_page_contents(page).into_iter().map(Object::Reference));
    contents.push(Object::Reference(shared.stream(document, b"Q")));
    contents.extend(over.map(Object::Reference));
    document.get_dictionary_mut(page).map_err(EngineError::internal)?.set("Contents", contents);
    Ok(())
}

/// Give the page a named resource: `category` is "Font", "XObject" or "ExtGState".
pub fn add_resource(document: &mut Document, page: ObjectId, category: &str, name: &str, target: ObjectId) -> Outcome<()> {
    let category = category.as_bytes();
    let reference_in = |dictionary: &Dictionary, key: &[u8]| match dictionary.get(key) {
        Ok(Object::Reference(id)) => Some(*id),
        _ => None,
    };

    // The page gets resources of its own when it took them from a parent or has none.
    let own = document.get_dictionary(page).map_err(EngineError::internal)?.has(b"Resources");
    if !own {
        let taken = inherited(document, page, b"Resources").unwrap_or_else(|| Object::Dictionary(Dictionary::new()));
        document.get_dictionary_mut(page).map_err(EngineError::internal)?.set("Resources", taken);
    }
    let mut holder = reference_in(document.get_dictionary(page).map_err(EngineError::internal)?, b"Resources");
    if holder.is_some_and(|id| document.get_dictionary(id).is_err()) {
        holder = None;
    }
    let is_dictionary = match holder {
        Some(_) => true,
        None => matches!(document.get_dictionary(page).map_err(EngineError::internal)?.get(b"Resources"), Ok(Object::Dictionary(_))),
    };
    if !is_dictionary {
        document.get_dictionary_mut(page).map_err(EngineError::internal)?.set("Resources", Dictionary::new());
    }

    let resources = |document: &Document| -> Outcome<Dictionary> {
        // Only looked at, never kept: the copy is of the small dictionary of names.
        match holder {
            Some(id) => document.get_dictionary(id).cloned(),
            None => document.get_dictionary(page).and_then(|page| page.get(b"Resources")).and_then(Object::as_dict).cloned(),
        }
        .map_err(EngineError::internal)
    };
    let group = reference_in(&resources(document)?, category).filter(|id| document.get_dictionary(*id).is_ok());
    if let Some(group) = group {
        document.get_dictionary_mut(group).map_err(EngineError::internal)?.set(name, target);
        return Ok(());
    }
    let resources = match holder {
        Some(id) => document.get_dictionary_mut(id),
        None => document.get_dictionary_mut(page).and_then(|page| page.get_mut(b"Resources")).and_then(Object::as_dict_mut),
    }
    .map_err(EngineError::internal)?;
    match resources.get_mut(category) {
        Ok(Object::Dictionary(group)) => group.set(name, target),
        _ => resources.set(category, dictionary! { name => target }),
    }
    Ok(())
}

/// The name under which the page knows `target` among its resources of this category. A page
/// that does not know it yet gets a name for it that starts with `prefix` and is not taken.
pub fn resource_name(document: &mut Document, page: ObjectId, category: &str, prefix: &str, target: ObjectId) -> Outcome<String> {
    let mut taken: Vec<Vec<u8>> = Vec::new();
    let resources = inherited(document, page, b"Resources");
    let group = resources
        .as_ref()
        .and_then(|resources| document.dereference(resources).ok())
        .and_then(|(_, resources)| resources.as_dict().ok())
        .and_then(|resources| resources.get(category.as_bytes()).ok())
        .and_then(|group| document.dereference(group).ok())
        .and_then(|(_, group)| group.as_dict().ok());
    if let Some(group) = group {
        for (name, value) in group.iter() {
            if value.as_reference().is_ok_and(|id| id == target) {
                return Ok(String::from_utf8_lossy(name).into_owned());
            }
            taken.push(name.clone());
        }
    }
    let name = (1..).map(|number| format!("{prefix}{number}")).find(|name| !taken.iter().any(|known| known == name.as_bytes())).unwrap_or_default();
    add_resource(document, page, category, &name, target)?;
    Ok(name)
}

/// Turn a page upright: afterwards it is not rotated any more and looks as before.
///
/// What the page draws is turned instead, and so are its boxes and the places of its annotations.
/// Text that is added afterwards can then be placed as it will be read.
pub fn make_upright(document: &mut Document, shared: &mut Shared, page: ObjectId) -> Outcome<()> {
    let turned = rotation(document, page);
    if turned == 0 {
        return Ok(());
    }
    let crop = crop_box(document, page);
    let matrix = Matrix(match turned {
        90 => [0.0, -1.0, 1.0, 0.0, -crop.y0, crop.x1],
        180 => [-1.0, 0.0, 0.0, -1.0, crop.x1, crop.y1],
        _ => [0.0, 1.0, -1.0, 0.0, crop.y1, -crop.x0],
    });

    let mut dictionary = self_contained_page(document, page)?;
    for key in [&b"MediaBox"[..], b"CropBox", b"BleedBox", b"TrimBox", b"ArtBox"] {
        if let Some(rect) = dictionary.get(key).ok().and_then(|value| rect_of(document, value)) {
            dictionary.set(key, rect.transformed(&matrix).to_object());
        }
    }
    dictionary.set("Rotate", 0);
    let annotations: Vec<Object> = dictionary
        .get(b"Annots")
        .ok()
        .and_then(|annotations| document.dereference(annotations).ok())
        .and_then(|(_, annotations)| annotations.as_array().ok())
        .cloned()
        .unwrap_or_default();
    document.objects.insert(page, Object::Dictionary(dictionary));

    let text = format!("q {} cm", matrix.0.map(short_number).join(" "));
    let mut contents = vec![Object::Reference(shared.stream(document, text.as_bytes()))];
    contents.extend(document.get_page_contents(page).into_iter().map(Object::Reference));
    contents.push(Object::Reference(shared.stream(document, b"Q")));
    document.get_dictionary_mut(page).map_err(EngineError::internal)?.set("Contents", contents);

    let mut adjusted = BTreeSet::new();
    for annotation in annotations {
        let Object::Reference(id) = annotation else { continue };
        turn_annotation(document, id, &matrix, &mut adjusted);
    }
    Ok(())
}

/// A number as it is written into a page: up to four decimals, no trailing zeros.
pub fn short_number(value: f64) -> String {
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

fn turn_points(document: &Document, value: &Object, matrix: &Matrix) -> Option<Object> {
    let parts = numbers(document, value)?;
    let mut turned = Vec::with_capacity(parts.len());
    for pair in parts.chunks(2) {
        if let [x, y] = pair {
            let (x, y) = matrix.apply(*x, *y);
            turned.push(real(x));
            turned.push(real(y));
        }
    }
    Some(Object::Array(turned))
}

fn turn_annotation(document: &mut Document, id: ObjectId, matrix: &Matrix, adjusted: &mut BTreeSet<ObjectId>) {
    let Ok(annotation) = document.get_dictionary(id) else { return };
    let mut changes: Vec<(&[u8], Object)> = Vec::new();
    if let Some(rect) = annotation.get(b"Rect").ok().and_then(|value| rect_of(document, value)) {
        changes.push((b"Rect", rect.transformed(matrix).to_object()));
    }
    for key in [&b"QuadPoints"[..], b"Vertices", b"L", b"CL"] {
        if let Some(points) = annotation.get(key).ok().and_then(|value| turn_points(document, value, matrix)) {
            changes.push((key, points));
        }
    }
    if let Some(strokes) = annotation.get(b"InkList").ok().and_then(|value| document.dereference(value).ok()).and_then(|(_, value)| value.as_array().ok()) {
        let turned: Vec<Object> = strokes.iter().filter_map(|stroke| turn_points(document, stroke, matrix)).collect();
        changes.push((b"InkList", Object::Array(turned)));
    }
    // What the annotation looks like is drawn by streams of its own; they are turned with it.
    let mut appearances = Vec::new();
    if let Some(appearance) = annotation.get(b"AP").ok().and_then(|value| document.dereference(value).ok()).and_then(|(_, value)| value.as_dict().ok()) {
        for (_, state) in appearance.iter() {
            match state {
                Object::Reference(stream) => match document.get_object(*stream) {
                    Ok(Object::Dictionary(states)) => appearances.extend(states.iter().filter_map(|(_, state)| state.as_reference().ok())),
                    _ => appearances.push(*stream),
                },
                Object::Dictionary(states) => appearances.extend(states.iter().filter_map(|(_, state)| state.as_reference().ok())),
                _ => {}
            }
        }
    }
    if let Ok(annotation) = document.get_dictionary_mut(id) {
        for (key, value) in changes {
            annotation.set(key, value);
        }
    }
    for stream in appearances {
        if !adjusted.insert(stream) {
            continue;
        }
        let before = match document.get_object(stream) {
            Ok(Object::Stream(form)) => form.dict.get(b"Matrix").ok().and_then(|value| numbers(document, value)),
            _ => continue,
        };
        let before = match before.as_deref() {
            Some([a, b, c, d, e, f]) => Matrix([*a, *b, *c, *d, *e, *f]),
            _ => Matrix([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]),
        };
        if let Ok(Object::Stream(form)) = document.get_object_mut(stream) {
            form.dict.set("Matrix", Object::Array(before.then(matrix).0.map(real).to_vec()));
        }
    }
}

// --------------------------------------------------------------------------- taking pages out

/// An empty page of this size, not yet part of any page tree.
pub fn blank_page(document: &mut Document, width: f64, height: f64) -> ObjectId {
    document.add_object(dictionary! {
        "Type" => "Page",
        "MediaBox" => vec![real(0.0), real(0.0), real(width), real(height)],
        "Resources" => Dictionary::new(),
    })
}

/// A second copy of a page for a document that shows the page twice. The copy has no annotations:
/// an annotation belongs to one page.
pub fn page_copy(document: &mut Document, page: ObjectId) -> Outcome<ObjectId> {
    let mut dictionary = self_contained_page(document, page)?;
    dictionary.remove(b"Annots");
    dictionary.remove(b"Parent");
    Ok(document.add_object(dictionary))
}

/// The objects an entry of a dictionary lists, such as the annotations of a page.
pub fn references_of(dictionary: &Dictionary, key: &[u8], document: &Document) -> Vec<ObjectId> {
    dictionary
        .get(key)
        .ok()
        .and_then(|value| document.dereference(value).ok())
        .and_then(|(_, value)| value.as_array().ok())
        .map(|items| items.iter().filter_map(|item| item.as_reference().ok()).collect())
        .unwrap_or_default()
}

/// Make `pages` the pages of the document, in this order, under a new page tree. Every page in the
/// list must be an object of the document and may appear only once.
pub fn set_pages(document: &mut Document, pages: &[ObjectId]) -> Outcome<()> {
    // Size, rotation and resources may sit on the nodes of the old tree, which goes.
    for &page in pages {
        let dictionary = self_contained_page(document, page)?;
        document.objects.insert(page, Object::Dictionary(dictionary));
    }
    let old_nodes: Vec<ObjectId> =
        document.objects.iter().filter(|(_, object)| object.as_dict().is_ok_and(|node| node.has_type(b"Pages"))).map(|(&id, _)| id).collect();
    for id in old_nodes {
        document.objects.remove(&id);
    }
    let tree = document.new_object_id();
    for &page in pages {
        document.get_dictionary_mut(page).map_err(EngineError::internal)?.set("Parent", tree);
    }
    document.objects.insert(
        tree,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => pages.iter().map(|&page| Object::Reference(page)).collect::<Vec<_>>(),
            "Count" => pages.len() as i64,
        }),
    );
    document.catalog_mut().map_err(EngineError::internal)?.set("Pages", tree);
    Ok(())
}

/// Remove from the form of the document every field that no longer exists.
fn drop_missing_fields(document: &mut Document) {
    fn survives(document: &mut Document, id: ObjectId, depth: usize) -> bool {
        let Ok(field) = document.get_dictionary(id) else { return false };
        if !field.has(b"Kids") || depth > 32 {
            return true;
        }
        let kids = references_of(field, b"Kids", document);
        let kept: Vec<Object> = kids.into_iter().filter(|&kid| survives(document, kid, depth + 1)).map(Object::Reference).collect();
        let empty = kept.is_empty();
        if let Ok(field) = document.get_dictionary_mut(id) {
            field.set("Kids", kept);
        }
        !empty
    }

    let Some(form) = document.catalog().ok().and_then(|catalog| catalog.get(b"AcroForm").ok()).cloned() else { return };
    let (holder, fields) = match document.dereference(&form) {
        Ok((holder, Object::Dictionary(form))) => (holder, references_of(form, b"Fields", document)),
        _ => return,
    };
    let kept: Vec<Object> = fields.into_iter().filter(|&field| survives(document, field, 0)).map(Object::Reference).collect();
    let form = match holder {
        Some(id) => document.get_dictionary_mut(id).ok(),
        None => document.catalog_mut().ok().and_then(|catalog| catalog.get_mut(b"AcroForm").ok()).and_then(|form| form.as_dict_mut().ok()),
    };
    if let Some(form) = form {
        form.set("Fields", kept);
        form.remove(b"CO");
    }
}

/// Leave only the pages at `wanted` (positions counted from 0, in this order) in the document.
/// A page that is listed more than once is copied. Bookmarks that open a remaining page are kept.
///
/// The pages that go are removed as objects, and with them whatever only they used, so that
/// nothing of a removed page is left in the file - also not where something else still pointed
/// at it.
pub fn select_pages(document: &mut Document, wanted: &[usize]) -> Outcome<Vec<ObjectId>> {
    let all: Vec<ObjectId> = document.get_pages().into_values().collect();
    let outline = read_outline(document, &all);

    let mut used = BTreeSet::new();
    let mut pages = Vec::with_capacity(wanted.len());
    for &position in wanted {
        let page = *all.get(position).ok_or_else(|| EngineError::internal("a page that does not exist was asked for"))?;
        pages.push(if used.insert(page) { page } else { page_copy(document, page)? });
    }
    let reordered = pages.len() != all.len() || pages.iter().zip(&all).any(|(now, before)| now != before);

    let mut gone = Vec::new();
    for &page in all.iter().filter(|page| !used.contains(page)) {
        if let Ok(dictionary) = document.get_dictionary(page) {
            gone.extend(references_of(dictionary, b"Annots", document));
        }
        gone.push(page);
    }
    let dropped = !gone.is_empty();
    set_pages(document, &pages)?;
    for id in gone {
        document.objects.remove(&id);
    }

    {
        let catalog = document.catalog_mut().map_err(EngineError::internal)?;
        catalog.remove(b"Outlines");
        if reordered {
            // Page labels count pages in their old order.
            catalog.remove(b"PageLabels");
        }
        if dropped {
            // The structure of a tagged document and its article threads name pages that are gone.
            for key in [&b"StructTreeRoot"[..], b"MarkInfo", b"Threads", b"OpenAction"] {
                catalog.remove(key);
            }
        }
    }
    if dropped {
        drop_missing_fields(document);
    }
    let kept: Vec<OutlineEntry> = outline.into_iter().filter(|entry| entry.page.is_some_and(|page| used.contains(&page))).collect();
    if let Some(outlines) = write_outline(document, &kept) {
        document.catalog_mut().map_err(EngineError::internal)?.set("Outlines", outlines);
    }
    document.prune_objects();
    Ok(pages)
}

/// What a document says about its layers: which there are, and which of them a reader shows
/// (`/OCProperties`). It stands in the catalog, so pages that go into another document leave it
/// behind - and a layer their file keeps switched off would show.
pub fn layers_of(document: &Document) -> Option<&Dictionary> {
    document.dereference(document.catalog().ok()?.get(b"OCProperties").ok()?).ok()?.1.as_dict().ok()
}

/// A new document with copies of the given pages of `source` and of everything they use.
///
/// Other pages are never followed, however a page may point at them: through a link, a form
/// field with a second widget, the structure of a tagged document.
pub fn copy_pages(source: &Document, pages: &[ObjectId], env: &mut Env) -> Outcome<Document> {
    let mut copy = Document::with_version(source.version.clone());
    copy.max_id = source.max_id;

    let chosen: BTreeSet<ObjectId> = pages.iter().copied().collect();
    let mut waiting: Vec<ObjectId> = Vec::new();
    let mut seen: BTreeSet<ObjectId> = chosen.clone();

    fn collect(object: &Object, seen: &mut BTreeSet<ObjectId>, waiting: &mut Vec<ObjectId>) {
        match object {
            Object::Reference(id) => {
                if seen.insert(*id) {
                    waiting.push(*id);
                }
            }
            Object::Array(items) => items.iter().for_each(|item| collect(item, seen, waiting)),
            Object::Dictionary(dictionary) => dictionary.iter().for_each(|(_, value)| collect(value, seen, waiting)),
            Object::Stream(stream) => stream.dict.iter().for_each(|(_, value)| collect(value, seen, waiting)),
            _ => {}
        }
    }

    /// Copy what is waiting, and what that leads to.
    fn follow(source: &Document, copy: &mut Document, seen: &mut BTreeSet<ObjectId>, waiting: &mut Vec<ObjectId>) {
        while let Some(id) = waiting.pop() {
            let Ok(object) = source.get_object(id) else { continue };
            // Another page, or a node of the page tree: not part of this document.
            if object.as_dict().is_ok_and(|dictionary| dictionary.has_type(b"Page") || dictionary.has_type(b"Pages")) {
                continue;
            }
            collect(object, seen, waiting);
            copy.objects.insert(id, object.clone());
        }
    }

    for &page in &chosen {
        let mut dictionary = self_contained_page(source, page)?;
        dictionary.remove(b"Parent");
        let page_object = Object::Dictionary(dictionary);
        collect(&page_object, &mut seen, &mut waiting);
        copy.objects.insert(page, page_object);
    }
    follow(source, &mut copy, &mut seen, &mut waiting);

    // A page that is listed twice gets a second object.
    let mut used = BTreeSet::new();
    let mut ordered = Vec::with_capacity(pages.len());
    for &page in pages {
        ordered.push(if used.insert(page) { page } else { page_copy(&mut copy, page)? });
    }

    let catalog = copy.add_object(dictionary! { "Type" => "Catalog" });
    copy.trailer.set("Root", catalog);
    set_pages(&mut copy, &ordered)?;

    // The form: its fields were copied where a page shows them; the rest of it comes along.
    if let Some(form) = source.catalog().ok().and_then(|catalog| catalog.get(b"AcroForm").ok()).and_then(|form| source.dereference(form).ok()) {
        if let (_, Object::Dictionary(form)) = form {
            let mut form = form.clone();
            let fields: Vec<Object> = references_of(&form, b"Fields", source).into_iter().filter(|field| copy.objects.contains_key(field)).map(Object::Reference).collect();
            if !fields.is_empty() {
                form.set("Fields", fields);
                form.remove(b"CO");
                let form = Object::Dictionary(form);
                collect(&form, &mut seen, &mut waiting);
                follow(source, &mut copy, &mut seen, &mut waiting);
                copy.catalog_mut().map_err(EngineError::internal)?.set("AcroForm", form);
            }
        }
    }
    // The layers: which of them a reader shows stands in the catalog, like the form. It comes
    // along when a page has a layer - without it, a reader would show the hidden ones too.
    if let Some(layers) = layers_of(source).filter(|layers| references_of(layers, b"OCGs", source).iter().any(|layer| copy.objects.contains_key(layer))) {
        let layers = Object::Dictionary(layers.clone());
        collect(&layers, &mut seen, &mut waiting);
        follow(source, &mut copy, &mut seen, &mut waiting);
        copy.catalog_mut().map_err(EngineError::internal)?.set("OCProperties", layers);
    }
    let identifier = new_file_id(env);
    copy.trailer.set("ID", identifier);
    Ok(copy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pages(spec: &str, count: usize) -> Outcome<Vec<usize>> {
        parse_pages(Some(&Value::from(spec)), count, "pages")
    }

    #[test]
    fn page_lists_are_read_like_before() {
        assert_eq!(pages("1-3, 7, 10-", 12).unwrap(), vec![0, 1, 2, 6, 9, 10, 11]);
        assert_eq!(pages("9, 2-3, last", 12).unwrap(), vec![8, 1, 2, 11]);
        assert_eq!(pages("odd", 5).unwrap(), vec![0, 2, 4]);
        assert_eq!(pages("even;all", 3).unwrap(), vec![1, 0, 1, 2]);
        assert_eq!(pages("3-1", 5).unwrap(), vec![2, 1, 0]);
        assert_eq!(pages("-2", 5).unwrap(), vec![0, 1]);
        assert_eq!(pages("", 5).unwrap_err().message, "No pages were selected.");
        assert_eq!(pages("abc", 5).unwrap_err().message, "“abc” is not a page number. Use a form like 1-3, 5, 8-.");
        assert_eq!(pages("0", 5).unwrap_err().message, "Page 0 does not exist. This document has 5 pages.");
        assert_eq!(pages("2", 1).unwrap_err().message, "Page 2 does not exist. This document has 1 page.");
        let list = Value::List(vec![Value::Int(2), Value::from("4-5")]);
        assert_eq!(parse_pages(Some(&list), 6, "pages").unwrap(), vec![1, 3, 4]);
        assert_eq!(parse_pages(None, 6, "pages to remove").unwrap_err().message, "No pages to remove were selected.");
    }

    #[test]
    fn a_shown_point_is_found_on_the_page_for_every_rotation() {
        // A page of 200 x 100 whose visible part starts at (10, 20).
        let crop = Rect::new(10.0, 20.0, 210.0, 120.0);
        // The top left corner of what is shown.
        assert_eq!(shown_to_own(&crop, 0, 0.0, 0.0), (10.0, 120.0));
        assert_eq!(shown_to_own(&crop, 90, 0.0, 0.0), (10.0, 20.0));
        assert_eq!(shown_to_own(&crop, 180, 0.0, 0.0), (210.0, 20.0));
        assert_eq!(shown_to_own(&crop, 270, 0.0, 0.0), (210.0, 120.0));
        // Turned by 90 degrees the page is shown 100 wide and 200 high; its bottom right corner:
        assert_eq!(shown_to_own(&crop, 90, 100.0, 200.0), (210.0, 120.0));
    }

    #[test]
    fn matrices_follow_each_other() {
        let quarter = Matrix([0.0, -1.0, 1.0, 0.0, 0.0, 100.0]);
        let shift = Matrix([1.0, 0.0, 0.0, 1.0, 5.0, 7.0]);
        let both = quarter.then(&shift);
        let (x, y) = quarter.apply(30.0, 40.0);
        assert_eq!(both.apply(30.0, 40.0), shift.apply(x, y));
        assert_eq!(short_number(12.50004), "12.5");
        assert_eq!(short_number(-0.00001), "0");
    }
}
