//! Merge PDF: several documents joined into one, in the order they are given.

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId};

use crate::error::{EngineError, Outcome};
use crate::forms::{form_of, Forms};
use crate::options::{opt_bool, Options};
use crate::outline::{read_outline, write_outline, OutlineEntry};
use crate::pages::{layers_of, references_of};
use crate::pdf::{compress_plain_streams, later_version, new_file_id, open_pdf, self_contained_page};
use crate::session::{Context, Draft, Tool};
use crate::{stem, InputFile, Value};

/// Files are added one at a time; each is let go as soon as its pages have been taken over.
pub struct Merge {
    /// Add a bookmark for each file, with the file's own bookmarks underneath.
    file_bookmarks: bool,
    merged: Document,
    pages: Vec<ObjectId>,
    next_id: u32,
    outline: Vec<OutlineEntry>,
    /// What the catalogs of the files said.
    stated: Stated,
    files: usize,
    written: bool,
}

/// What the catalog of a file says about its pages, which the pages do not bring along when
/// they are taken over into another document.
#[derive(Default)]
pub struct Stated {
    /// The fields of the files that can be filled in.
    pub forms: Forms,
    /// What each file says about its layers: which there are, and which of them it shows.
    pub layers: Vec<Dictionary>,
}

impl Merge {
    pub fn new(options: &Options) -> Self {
        Self {
            file_bookmarks: opt_bool(options, "fileBookmarks", false),
            merged: Document::with_version("1.7"),
            pages: Vec::new(),
            next_id: 1,
            outline: Vec::new(),
            stated: Stated::default(),
            files: 0,
            written: false,
        }
    }
}

/// Bring the objects of `document` into `target`, with numbers of their own, and return its pages.
/// The catalog, the page tree and the outline stay behind; the pages can stand on their own. What
/// the catalog says about the fields of a form and about layers is noted in `stated` before it goes.
pub fn take_over(target: &mut Document, next_id: &mut u32, mut document: Document, stated: &mut Stated) -> Outcome<Vec<ObjectId>> {
    target.version = later_version(&target.version, &document.version);
    document.renumber_objects_with(*next_id);
    *next_id = document.max_id + 1;
    let page_ids: Vec<ObjectId> = document.get_pages().into_values().collect();
    stated.forms.add(form_of(&document));
    stated.layers.extend(layers_of(&document).cloned());

    // Size, rotation and resources may sit on parent nodes that do not come along.
    let mut moved_pages = Vec::with_capacity(page_ids.len());
    for &page in &page_ids {
        moved_pages.push((page, self_contained_page(&document, page)?));
    }
    for (id, object) in std::mem::take(&mut document.objects) {
        let kind = object.type_name().unwrap_or(b"");
        if kind == b"Catalog" || kind == b"Pages" || kind == b"Page" || kind == b"Outlines" {
            continue;
        }
        target.objects.insert(id, object);
    }
    for (id, mut page) in moved_pages {
        page.remove(b"Parent");
        target.objects.insert(id, Object::Dictionary(page));
    }
    target.max_id = next_id.saturating_sub(1);
    Ok(page_ids)
}

/// What several files say about their layers, as the one statement of a document that holds
/// pages of them all: every layer of each file, and switched off those that its file does not
/// show - without it, a reader would show them. The order in which a reader lists the layers,
/// those of which only one can be on, and those that are locked follow file after file.
pub fn join_layers(document: &Document, stated: &[Dictionary]) -> Option<Dictionary> {
    let listed = |entries: &Dictionary, key: &[u8]| -> Vec<Object> { references_of(entries, key, document).into_iter().map(Object::Reference).collect() };
    let mut all = Vec::new();
    let mut off = Vec::new();
    let mut usual = Dictionary::new();
    for layers in stated {
        let of_file = listed(layers, b"OCGs");
        if let Some((_, Object::Dictionary(said))) = layers.get(b"D").ok().and_then(|said| document.dereference(said).ok()) {
            // A file either names the layers that are off, or says that all are off but those it names.
            if said.get(b"BaseState").and_then(Object::as_name).is_ok_and(|state| state == b"OFF") {
                let on = listed(said, b"ON");
                off.extend(of_file.iter().filter(|layer| !on.contains(layer)).cloned());
            } else {
                off.extend(listed(said, b"OFF"));
            }
            for key in [&b"Order"[..], b"RBGroups", b"Locked", b"AS"] {
                if let Some((_, Object::Array(more))) = said.get(key).ok().and_then(|more| document.dereference(more).ok()) {
                    match usual.get_mut(key) {
                        Ok(Object::Array(known)) => known.extend(more.iter().cloned()),
                        _ => usual.set(key, more.clone()),
                    }
                }
            }
        }
        all.extend(of_file);
    }
    if all.is_empty() {
        return None;
    }
    usual.set("OFF", off);
    Some(dictionary! { "OCGs" => all, "D" => usual })
}

/// Give `document` a page tree with these pages and a catalog, and a fresh identifier. The
/// fields that the pages show are listed again, so that they can still be filled in, and the
/// layers that the files do not show stay switched off.
pub fn assemble(document: &mut Document, pages: &[ObjectId], outline: &[OutlineEntry], stated: Stated, cx: &mut Context) -> Outcome<()> {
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
    let mut catalog = dictionary! { "Type" => "Catalog", "Pages" => tree };
    if let Some(outlines) = write_outline(document, outline) {
        catalog.set("Outlines", outlines);
    }
    let (form, renamed) = stated.forms.write(document, pages);
    if let Some(form) = form {
        catalog.set("AcroForm", form);
    }
    if let Some(layers) = join_layers(document, &stated.layers) {
        catalog.set("OCProperties", layers);
    }
    if renamed > 0 {
        cx.note("Form fields with the same name in more than one file were given names of their own, so that each keeps what was filled in.");
    }
    let catalog = document.add_object(catalog);
    document.trailer.set("Root", catalog);
    let identifier = new_file_id(&mut cx.env);
    document.trailer.set("ID", identifier);
    Ok(())
}

impl Tool for Merge {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        let opened = open_pdf(&input, self.files)?;
        let name = input.name;
        drop(input.bytes);
        cx.opened(&name, &opened);
        if opened.was_protected {
            cx.note("At least one input was protected. The merged file is not password protected - use Protect PDF to lock it.");
        }
        let mut document = opened.document;
        compress_plain_streams(&mut document);

        // The bookmarks are read before the file's objects get their new numbers ... and so are
        // the pages they open: both are found again by position.
        let before: Vec<ObjectId> = document.get_pages().into_values().collect();
        let entries = read_outline(&document, &before);
        let positions: Vec<Option<usize>> = entries.iter().map(|entry| entry.page.and_then(|page| before.iter().position(|&known| known == page))).collect();

        let page_ids = take_over(&mut self.merged, &mut self.next_id, document, &mut self.stated)?;
        let level_shift = if self.file_bookmarks {
            self.outline.push(OutlineEntry { level: 1, title: stem(&name), page: page_ids.first().copied() });
            1
        } else {
            0
        };
        for (entry, position) in entries.into_iter().zip(positions) {
            self.outline.push(OutlineEntry { level: entry.level + level_shift, title: entry.title, page: position.and_then(|position| page_ids.get(position).copied()) });
        }
        self.pages.extend(page_ids);

        self.files += 1;
        let total = cx.expected.max(self.files);
        cx.progress(0.9 * self.files as f64 / total as f64, &format!("Merged {} of {} files", self.files, total));
        Ok(())
    }

    fn next(&mut self, cx: &mut Context) -> Outcome<Option<Draft>> {
        if !cx.complete || self.written {
            return Ok(None);
        }
        if self.files < 2 {
            return Err(EngineError::invalid("Add at least two PDF files to merge."));
        }
        self.written = true;
        cx.progress(0.93, "Writing the merged PDF");
        let mut merged = std::mem::replace(&mut self.merged, Document::with_version("1.7"));
        assemble(&mut merged, &self.pages, &self.outline, std::mem::take(&mut self.stated), cx)?;
        Ok(Some(Draft::new("merged.pdf".to_string(), merged, self.pages.len())))
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files < 2 {
            return Err(EngineError::invalid("Add at least two PDF files to merge."));
        }
        Ok(vec![("pages".to_string(), Value::from(self.pages.len())), ("files".to_string(), Value::from(self.files))])
    }
}
