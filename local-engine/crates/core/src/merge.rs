//! Merge PDF: several documents joined into one, in the order they are given.

use lopdf::{dictionary, Document, Object, ObjectId};

use crate::error::{EngineError, Outcome};
use crate::host::Env;
use crate::outline::{read_outline, write_outline, OutlineEntry};
use crate::pdf::{compress_plain_streams, new_file_id, open_pdf, repaired_note, save_pdf, self_contained_page};
use crate::{stem, InputFile, JobResult, Output, Value};

#[derive(Debug, Clone, Default)]
pub struct MergeOptions {
    /// Add a bookmark for each file, with the file's own bookmarks underneath.
    pub file_bookmarks: bool,
}

/// Files are added one at a time; each is let go as soon as its pages have been taken over.
pub struct MergeJob {
    options: MergeOptions,
    env: Env,
    expected: usize,
    merged: Document,
    pages: Vec<ObjectId>,
    next_id: u32,
    outline: Vec<OutlineEntry>,
    files: usize,
    protected_input: bool,
    repaired: Vec<String>,
}

impl MergeJob {
    /// `expected` is the number of files that will be added; it is only used for progress.
    pub fn new(options: MergeOptions, expected: usize, env: Env) -> Self {
        Self {
            options,
            env,
            expected,
            merged: Document::with_version("1.7"),
            pages: Vec::new(),
            next_id: 1,
            outline: Vec::new(),
            files: 0,
            protected_input: false,
            repaired: Vec::new(),
        }
    }

    pub fn add(&mut self, input: InputFile) -> Outcome<()> {
        let opened = open_pdf(&input, self.files)?;
        let name = input.name;
        drop(input.bytes);

        let mut document = opened.document;
        compress_plain_streams(&mut document);
        self.protected_input |= opened.was_protected;
        if opened.repaired {
            self.repaired.push(name.clone());
        }

        // Give this file's objects numbers of their own before they join the others.
        document.renumber_objects_with(self.next_id);
        self.next_id = document.max_id + 1;
        let page_ids: Vec<ObjectId> = document.get_pages().into_values().collect();

        let level_shift = if self.options.file_bookmarks {
            self.outline.push(OutlineEntry { level: 1, title: stem(&name).to_string(), page: page_ids.first().copied() });
            1
        } else {
            0
        };
        for entry in read_outline(&document, &page_ids) {
            self.outline.push(OutlineEntry { level: entry.level + level_shift, ..entry });
        }

        // Size, rotation and resources may sit on parent nodes that do not come along.
        let mut moved_pages = Vec::with_capacity(page_ids.len());
        for &page in &page_ids {
            moved_pages.push((page, self_contained_page(&document, page)?));
        }

        for (id, object) in std::mem::take(&mut document.objects) {
            let kind = object.type_name().unwrap_or(b"");
            // The catalog and the page tree are built anew; the old outline is rewritten from its entries.
            if kind == b"Catalog" || kind == b"Pages" || kind == b"Page" || kind == b"Outlines" {
                continue;
            }
            self.merged.objects.insert(id, object);
        }
        for (id, page) in moved_pages {
            self.merged.objects.insert(id, Object::Dictionary(page));
            self.pages.push(id);
        }

        self.files += 1;
        let total = self.expected.max(self.files);
        self.env.report(0.9 * self.files as f64 / total as f64, &format!("Merged {} of {} files", self.files, total));
        Ok(())
    }

    pub fn finish(mut self) -> Outcome<JobResult> {
        if self.files < 2 {
            return Err(EngineError::invalid("Add at least two PDF files to merge."));
        }
        self.env.report(0.93, "Writing the merged PDF");

        self.merged.max_id = self.next_id.saturating_sub(1);
        let pages_id = self.merged.new_object_id();
        for &page in &self.pages {
            self.merged.get_dictionary_mut(page).map_err(EngineError::internal)?.set("Parent", pages_id);
        }
        self.merged.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => self.pages.iter().map(|&page| Object::Reference(page)).collect::<Vec<_>>(),
                "Count" => self.pages.len() as i64,
            }),
        );

        let mut catalog = dictionary! { "Type" => "Catalog", "Pages" => pages_id };
        if let Some(outlines) = write_outline(&mut self.merged, &self.outline) {
            catalog.set("Outlines", outlines);
        }
        let catalog_id = self.merged.add_object(catalog);
        self.merged.trailer.set("Root", catalog_id);
        let identifier = new_file_id(&mut self.env);
        self.merged.trailer.set("ID", identifier);

        self.merged.prune_objects();
        let bytes = save_pdf(&mut self.merged)?;

        let mut notes = Vec::new();
        if self.protected_input {
            notes.push(
                "At least one input was protected. The merged file is not password protected - use Protect PDF to lock it."
                    .to_string(),
            );
        }
        notes.extend(repaired_note(&self.repaired));
        self.env.report(1.0, "Done");

        Ok(JobResult {
            outputs: vec![Output::pdf("merged.pdf".to_string(), bytes, self.pages.len())],
            stats: vec![("pages".to_string(), Value::from(self.pages.len())), ("files".to_string(), Value::from(self.files))],
            notes,
        })
    }
}
