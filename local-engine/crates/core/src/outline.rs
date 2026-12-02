//! Bookmarks: reading the outline of a document and writing a new one.

use std::collections::BTreeSet;

use lopdf::{decode_text_string, text_string, Dictionary, Document, Object, ObjectId};

use crate::pdf::real;

/// One bookmark: how deep it sits (1 is the top level), its text, and the page it opens.
#[derive(Debug, Clone, PartialEq)]
pub struct OutlineEntry {
    pub level: usize,
    pub title: String,
    pub page: Option<ObjectId>,
}

const MAX_ENTRIES: usize = 50_000;
const MAX_DEPTH: usize = 32;

/// The bookmarks of a document in reading order. A bookmark whose target is not one of `pages`
/// (another file, a missing page) keeps its text and loses its target.
pub fn read_outline(document: &Document, pages: &[ObjectId]) -> Vec<OutlineEntry> {
    let mut entries = Vec::new();
    let known: BTreeSet<ObjectId> = pages.iter().copied().collect();
    let first = document
        .catalog()
        .ok()
        .and_then(|catalog| catalog.get(b"Outlines").ok())
        .and_then(|outlines| dictionary_of(document, outlines))
        .and_then(|outlines| outlines.get(b"First").ok())
        .and_then(|first| first.as_reference().ok());
    if let Some(first) = first {
        let mut seen = BTreeSet::new();
        walk(document, first, 1, &known, &mut seen, &mut entries);
    }
    entries
}

fn walk(
    document: &Document, first: ObjectId, level: usize, known: &BTreeSet<ObjectId>, seen: &mut BTreeSet<ObjectId>,
    entries: &mut Vec<OutlineEntry>,
) {
    let mut current = Some(first);
    while let Some(id) = current {
        if entries.len() >= MAX_ENTRIES || !seen.insert(id) {
            return;
        }
        let Ok(item) = document.get_dictionary(id) else { return };
        let title = item
            .get(b"Title")
            .ok()
            .and_then(|title| document.dereference(title).ok())
            .and_then(|(_, title)| decode_text_string(title).ok())
            .unwrap_or_default();
        let page = destination_of(document, item).filter(|page| known.contains(page));
        entries.push(OutlineEntry { level, title, page });

        if level < MAX_DEPTH {
            if let Some(child) = item.get(b"First").ok().and_then(|child| child.as_reference().ok()) {
                walk(document, child, level + 1, known, seen, entries);
            }
        }
        current = item.get(b"Next").ok().and_then(|next| next.as_reference().ok());
    }
}

fn dictionary_of<'a>(document: &'a Document, object: &'a Object) -> Option<&'a Dictionary> {
    document.dereference(object).ok().and_then(|(_, object)| object.as_dict().ok())
}

/// The page a bookmark opens, from its destination or from a "go to" action.
fn destination_of(document: &Document, item: &Dictionary) -> Option<ObjectId> {
    if let Ok(destination) = item.get(b"Dest") {
        return resolve_destination(document, destination, 0);
    }
    let action = dictionary_of(document, item.get(b"A").ok()?)?;
    let kind = action.get(b"S").ok().and_then(|kind| kind.as_name().ok())?;
    if kind != b"GoTo" {
        return None;
    }
    resolve_destination(document, action.get(b"D").ok()?, 0)
}

fn resolve_destination(document: &Document, destination: &Object, depth: usize) -> Option<ObjectId> {
    if depth > 8 {
        return None;
    }
    let (_, object) = document.dereference(destination).ok()?;
    match object {
        Object::Array(parts) => parts.first()?.as_reference().ok(),
        Object::Dictionary(dictionary) => resolve_destination(document, dictionary.get(b"D").ok()?, depth + 1),
        Object::Name(name) => {
            let catalog = document.catalog().ok()?;
            let named = dictionary_of(document, catalog.get(b"Dests").ok()?)?;
            resolve_destination(document, named.get(name).ok()?, depth + 1)
        }
        Object::String(name, _) => {
            let catalog = document.catalog().ok()?;
            let names = dictionary_of(document, catalog.get(b"Names").ok()?)?;
            let tree = dictionary_of(document, names.get(b"Dests").ok()?)?;
            resolve_destination(document, name_tree_lookup(document, tree, name, 0)?, depth + 1)
        }
        _ => None,
    }
}

/// Find a key in a name tree, following the limits that say which branch can hold it.
fn name_tree_lookup<'a>(document: &'a Document, node: &'a Dictionary, key: &[u8], depth: usize) -> Option<&'a Object> {
    if depth > MAX_DEPTH {
        return None;
    }
    if let Some(limits) = node.get(b"Limits").ok().and_then(|limits| array_of(document, limits)) {
        let bound = |position: usize| limits.get(position).and_then(|bound| document.dereference(bound).ok()).and_then(|(_, bound)| bound.as_str().ok());
        if let (Some(low), Some(high)) = (bound(0), bound(1)) {
            if key < low || key > high {
                return None;
            }
        }
    }
    if let Some(names) = node.get(b"Names").ok().and_then(|names| array_of(document, names)) {
        for pair in names.chunks(2) {
            if let [name, value] = pair {
                let matches = document.dereference(name).ok().and_then(|(_, name)| name.as_str().ok()).is_some_and(|name| name == key);
                if matches {
                    return Some(value);
                }
            }
        }
    }
    if let Some(kids) = node.get(b"Kids").ok().and_then(|kids| array_of(document, kids)) {
        for kid in kids {
            if let Some(found) = dictionary_of(document, kid).and_then(|kid| name_tree_lookup(document, kid, key, depth + 1)) {
                return Some(found);
            }
        }
    }
    None
}

fn array_of<'a>(document: &'a Document, object: &'a Object) -> Option<&'a Vec<Object>> {
    document.dereference(object).ok().and_then(|(_, object)| object.as_array().ok())
}

struct Node {
    parent: Option<usize>,
    position: usize,
    children: Vec<usize>,
}

/// Write `entries` as the outline of `document` and return the object to put in the catalog.
/// Nothing is written for an empty list.
///
/// Every item is closed, so a reader shows the top level and lets the visitor open the rest.
pub fn write_outline(document: &mut Document, entries: &[OutlineEntry]) -> Option<ObjectId> {
    if entries.is_empty() {
        return None;
    }

    let mut nodes: Vec<Node> = Vec::with_capacity(entries.len());
    let mut top: Vec<usize> = Vec::new();
    let mut open: Vec<(usize, usize)> = Vec::new(); // (level, node) of the items the next one may sit under
    for entry in entries {
        // An item can be at most one level deeper than the item before it.
        let deepest = open.last().map(|(level, _)| level + 1).unwrap_or(1);
        let level = entry.level.clamp(1, deepest);
        while open.last().is_some_and(|(open_level, _)| *open_level >= level) {
            open.pop();
        }
        let parent = open.last().map(|(_, node)| *node);
        let index = nodes.len();
        let position = match parent {
            Some(parent) => {
                nodes[parent].children.push(index);
                nodes[parent].children.len() - 1
            }
            None => {
                top.push(index);
                top.len() - 1
            }
        };
        nodes.push(Node { parent, position, children: Vec::new() });
        open.push((level, index));
    }

    let root = document.new_object_id();
    let ids: Vec<ObjectId> = nodes.iter().map(|_| document.new_object_id()).collect();

    for (index, node) in nodes.iter().enumerate() {
        let siblings = match node.parent {
            Some(parent) => &nodes[parent].children,
            None => &top,
        };
        let mut item = Dictionary::new();
        item.set("Title", text_string(&entries[index].title));
        item.set("Parent", Object::Reference(node.parent.map(|parent| ids[parent]).unwrap_or(root)));
        if node.position > 0 {
            item.set("Prev", Object::Reference(ids[siblings[node.position - 1]]));
        }
        if node.position + 1 < siblings.len() {
            item.set("Next", Object::Reference(ids[siblings[node.position + 1]]));
        }
        if let (Some(first), Some(last)) = (node.children.first(), node.children.last()) {
            item.set("First", Object::Reference(ids[*first]));
            item.set("Last", Object::Reference(ids[*last]));
            item.set("Count", -(node.children.len() as i64));
        }
        if let Some(page) = entries[index].page {
            item.set("Dest", destination_for(document, page));
        }
        document.objects.insert(ids[index], Object::Dictionary(item));
    }

    let mut outlines = Dictionary::new();
    outlines.set("Type", "Outlines");
    outlines.set("First", Object::Reference(ids[top[0]]));
    outlines.set("Last", Object::Reference(ids[top[top.len() - 1]]));
    outlines.set("Count", top.len() as i64);
    document.objects.insert(root, Object::Dictionary(outlines));
    Some(root)
}

/// The top left corner of the page at the reader's current zoom; the whole page where that corner
/// is not simply the top of the page box (rotated pages).
fn destination_for(document: &Document, page: ObjectId) -> Object {
    let corner = document.get_dictionary(page).ok().and_then(|dictionary| {
        let rotated = dictionary.get(b"Rotate").ok().and_then(|rotate| rotate.as_i64().ok()).unwrap_or(0) % 360 != 0;
        if rotated {
            return None;
        }
        let page_box = dictionary.get(b"CropBox").or_else(|_| dictionary.get(b"MediaBox")).ok()?;
        let numbers: Vec<f64> = page_box.as_array().ok()?.iter().filter_map(|number| number.as_float().ok().map(f64::from)).collect();
        if numbers.len() != 4 {
            return None;
        }
        Some((numbers[0].min(numbers[2]), numbers[1].max(numbers[3])))
    });
    match corner {
        Some((left, top)) => Object::Array(vec![Object::Reference(page), "XYZ".into(), real(left), real(top), Object::Null]),
        None => Object::Array(vec![Object::Reference(page), "Fit".into()]),
    }
}
