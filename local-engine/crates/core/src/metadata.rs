//! Remove metadata: what a document says about itself and its author, taken out for good.

use lopdf::{decode_text_string, Dictionary, Document, Object};

use crate::error::{EngineError, Outcome};
use crate::options::{opt_bool, Options};
use crate::pdf::open_pdf;
use crate::session::Context;
use crate::tools::{Each, File};
use crate::{InputFile, Value};

/// The entries of the document information, and what the interface calls them.
const FIELDS: [(&[u8], &str); 9] = [
    (b"Title", "Title"),
    (b"Author", "Author"),
    (b"Subject", "Subject"),
    (b"Keywords", "Keywords"),
    (b"Creator", "Creator"),
    (b"Producer", "Producer"),
    (b"CreationDate", "Created"),
    (b"ModDate", "Modified"),
    (b"Trapped", "Trapped"),
];

fn dictionary_at<'a>(document: &'a Document, holder: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
    holder.get(key).ok().and_then(|value| document.dereference(value).ok()).and_then(|(_, value)| value.as_dict().ok())
}

/// The document information that is filled in, by the names the interface shows.
pub fn read_metadata(document: &Document) -> Vec<(String, Value)> {
    let Some(information) = dictionary_at(document, &document.trailer, b"Info") else { return Vec::new() };
    let mut found = Vec::new();
    for (key, label) in FIELDS {
        let Some((_, value)) = information.get(key).ok().and_then(|value| document.dereference(value).ok()) else { continue };
        let text = match value {
            Object::Name(name) => String::from_utf8_lossy(name).into_owned(),
            other => decode_text_string(other).unwrap_or_default(),
        };
        if !text.is_empty() {
            found.push((label.to_string(), Value::Text(text.chars().take(300).collect())));
        }
    }
    found
}

/// True when the document carries XMP metadata.
pub fn has_xmp(document: &Document) -> bool {
    document
        .catalog()
        .ok()
        .and_then(|catalog| catalog.get(b"Metadata").ok())
        .and_then(|value| document.dereference(value).ok())
        .is_some_and(|(_, value)| matches!(value, Object::Stream(stream) if stream.content.iter().any(|byte| !byte.is_ascii_whitespace())))
}

/// How many files are attached to the document as a whole.
pub fn attachment_count(document: &Document) -> usize {
    fn count(document: &Document, node: &Dictionary, depth: usize) -> usize {
        if depth > 32 {
            return 0;
        }
        let list = |key: &[u8]| node.get(key).ok().and_then(|value| document.dereference(value).ok()).and_then(|(_, value)| value.as_array().ok());
        let own = list(b"Names").map_or(0, |names| names.len() / 2);
        let below: usize = list(b"Kids")
            .map(|kids| kids.iter().filter_map(|kid| document.dereference(kid).ok()).filter_map(|(_, kid)| kid.as_dict().ok()).map(|kid| count(document, kid, depth + 1)).sum())
            .unwrap_or(0);
        own + below
    }
    document
        .catalog()
        .ok()
        .and_then(|catalog| dictionary_at(document, catalog, b"Names"))
        .and_then(|names| dictionary_at(document, names, b"EmbeddedFiles"))
        .map_or(0, |tree| count(document, tree, 0))
}

/// What the interface shows about a file before metadata is removed from it.
pub fn document_info(input: &InputFile) -> Outcome<Vec<(String, Value)>> {
    let opened = open_pdf(input, 0)?;
    Ok(vec![
        ("pages".to_string(), Value::from(opened.pages.len())),
        ("encrypted".to_string(), Value::from(opened.was_protected)),
        ("metadata".to_string(), Value::Map(read_metadata(&opened.document))),
        ("hasXmp".to_string(), Value::from(has_xmp(&opened.document))),
        ("attachments".to_string(), Value::from(attachment_count(&opened.document))),
        ("repaired".to_string(), Value::from(opened.repaired)),
    ])
}

/// Empty every script inside a value, however deep it sits.
fn silence_scripts(value: &mut Object) {
    match value {
        Object::Dictionary(dictionary) => silence_in(dictionary),
        Object::Stream(stream) => silence_in(&mut stream.dict),
        Object::Array(items) => items.iter_mut().for_each(silence_scripts),
        _ => {}
    }
}

fn silence_in(dictionary: &mut Dictionary) {
    if dictionary.get(b"S").and_then(Object::as_name).is_ok_and(|kind| kind == b"JavaScript") {
        dictionary.set("JS", Object::string_literal(""));
    }
    dictionary.iter_mut().for_each(|(_, value)| silence_scripts(value));
}

fn scrub(document: &mut Document, thumbnails: bool, attachments: bool, javascript: bool) {
    if let Some(Object::Reference(id)) = document.trailer.remove(b"Info") {
        document.objects.remove(&id);
    }
    let mut attached = Vec::new();
    for (&id, object) in document.objects.iter_mut() {
        let dictionary = match object {
            Object::Dictionary(dictionary) => dictionary,
            Object::Stream(stream) => &mut stream.dict,
            _ => continue,
        };
        // XMP can sit on anything: the document, a page, a picture.
        dictionary.remove(b"Metadata");
        if thumbnails {
            dictionary.remove(b"Thumb");
        }
        if attachments {
            dictionary.remove(b"AF");
            if dictionary.get(b"Subtype").and_then(Object::as_name).is_ok_and(|kind| kind == b"FileAttachment") {
                attached.push(id);
            }
        }
        if javascript {
            silence_in(dictionary);
        }
    }
    if javascript {
        for object in document.objects.values_mut() {
            if let Object::Array(_) = object {
                silence_scripts(object);
            }
        }
    }
    for id in &attached {
        document.objects.remove(id);
    }

    // What the document lists by name: attached files and scripts.
    let names = document.catalog().ok().and_then(|catalog| catalog.get(b"Names").ok()).cloned();
    let drop_named = |names: &mut Dictionary| {
        if attachments {
            names.remove(b"EmbeddedFiles");
        }
        if javascript {
            names.remove(b"JavaScript");
        }
    };
    match names {
        Some(Object::Reference(id)) => {
            if let Ok(names) = document.get_dictionary_mut(id) {
                drop_named(names);
            }
        }
        Some(Object::Dictionary(_)) => {
            if let Some(names) = document.catalog_mut().ok().and_then(|catalog| catalog.get_mut(b"Names").ok()).and_then(|names| names.as_dict_mut().ok()) {
                drop_named(names);
            }
        }
        _ => {}
    }
    if let Ok(catalog) = document.catalog_mut() {
        if attachments {
            catalog.remove(b"Collection");
        }
        if javascript {
            catalog.remove(b"AA");
        }
    }
    if !attached.is_empty() {
        // The pages no longer show the attachments that are gone.
        let pages: Vec<_> = document.get_pages().into_values().collect();
        for page in pages {
            let Ok(dictionary) = document.get_dictionary(page) else { continue };
            let Some(list) = dictionary.get(b"Annots").ok().and_then(|value| value.as_array().ok()) else { continue };
            let kept: Vec<Object> = list.iter().filter(|item| !matches!(item, Object::Reference(id) if attached.contains(id))).cloned().collect();
            if kept.len() != list.len() {
                if let Ok(dictionary) = document.get_dictionary_mut(page) {
                    dictionary.set("Annots", kept);
                }
            }
        }
    }
}

pub struct RemoveMetadata {
    attachments: bool,
    javascript: bool,
    thumbnails: bool,
    cleaned: usize,
    first: Option<Vec<(String, Value)>>,
    any_xmp: bool,
    attachments_removed: usize,
    done: usize,
}

impl RemoveMetadata {
    pub fn new(options: &Options) -> Self {
        Self {
            attachments: opt_bool(options, "attachments", false),
            javascript: opt_bool(options, "javascript", false),
            thumbnails: opt_bool(options, "thumbnails", true),
            cleaned: 0,
            first: None,
            any_xmp: false,
            attachments_removed: 0,
            done: 0,
        }
    }
}

impl Each for RemoveMetadata {
    fn suffix(&self) -> &'static str {
        "-no-metadata"
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        let before = read_metadata(file.document());
        let xmp = has_xmp(file.document());
        let attachments = if self.attachments { attachment_count(file.document()) } else { 0 };
        if !before.is_empty() || xmp || attachments > 0 || self.javascript {
            scrub(file.document(), self.thumbnails, self.attachments, self.javascript);
            if !before.is_empty() || xmp || attachments > 0 {
                self.cleaned += 1;
            }
        }
        let extra = vec![
            ("removedFields".to_string(), Value::from(before.len())),
            ("xmpRemoved".to_string(), Value::from(xmp)),
            ("attachmentsRemoved".to_string(), Value::from(attachments)),
        ];
        // What was removed is listed for a job of one file. With more files it would only lie
        // in memory behind the first of them while the others come and go (see `kept.rs`).
        if self.done == 0 && cx.expected <= 1 {
            self.first = Some(before);
        }
        self.any_xmp |= xmp;
        self.attachments_removed += attachments;
        self.done += 1;
        let total = cx.expected.max(self.done);
        cx.progress(0.95 * self.done as f64 / total as f64, &format!("Cleaned {} of {} files", self.done, total));
        Ok(Some(extra))
    }

    fn end(&mut self, _cx: &mut Context, files: usize) -> Outcome<Vec<(String, Value)>> {
        if self.cleaned == 0 {
            let which = if files == 1 { "this PDF" } else { "these PDFs" };
            return Err(EngineError::new("NOTHING_TO_DO", format!("No metadata was found in {which}, so there is nothing to remove.")));
        }
        let removed = match (files, self.first.take()) {
            (1, Some(first)) => Value::Map(first),
            _ => Value::Null,
        };
        Ok(vec![
            ("files".to_string(), Value::from(files)),
            ("removed".to_string(), removed),
            ("xmpRemoved".to_string(), Value::from(self.any_xmp)),
            ("attachmentsRemoved".to_string(), Value::from(self.attachments_removed)),
        ])
    }
}
