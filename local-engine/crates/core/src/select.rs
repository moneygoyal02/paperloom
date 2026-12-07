//! Remove pages, Extract pages and Organize PDF: a document with other pages than it had.

use std::collections::{BTreeMap, BTreeSet};

use lopdf::{Document, ObjectId};

use crate::error::{EngineError, Outcome};
use crate::merge::{assemble, take_over, Stated};
use crate::options::{as_int, entries, find, opt_bool, Options};
use crate::pages::{blank_page, copy_pages, page_copy, parse_pages, references_of, rotation, select_pages, visible_size};
use crate::pdf::Lock;
use crate::session::{Context, Draft, Tool};
use crate::tools::{one_file_only, open, Each, File};
use crate::{stem, InputFile, Value};

/// So many files at most come out of one task.
pub const MAX_OUTPUT_FILES: usize = 2000;

pub fn too_many_files(count: usize) -> EngineError {
    EngineError::new("LIMIT_EXCEEDED", format!("This would create {count} files. The limit is {MAX_OUTPUT_FILES} per task."))
}

// --------------------------------------------------------------------------- remove pages

pub struct RemovePages {
    /// The page list, as it was typed.
    pages: Option<Value>,
    stats: Vec<(String, Value)>,
}

impl RemovePages {
    pub fn new(options: &Options) -> Self {
        Self { pages: find(options, "pages").cloned(), stats: Vec::new() }
    }
}

impl Each for RemovePages {
    fn suffix(&self) -> &'static str {
        "-pages-removed"
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        let count = file.page_count();
        let doomed: BTreeSet<usize> = parse_pages(self.pages.as_ref(), count, "pages to remove")?.into_iter().collect();
        if doomed.len() >= count {
            return Err(EngineError::invalid("You selected every page. At least one page must remain in the document."));
        }
        let kept: Vec<usize> = (0..count).filter(|position| !doomed.contains(position)).collect();
        cx.progress(0.6, "Writing the new PDF");
        select_pages(file.document(), &kept)?;
        self.stats = vec![
            ("sourcePages".to_string(), Value::from(count)),
            ("removed".to_string(), Value::from(doomed.len())),
            ("pages".to_string(), Value::from(kept.len())),
        ];
        Ok(Some(vec![("pages".to_string(), Value::from(kept.len()))]))
    }

    fn end(&mut self, _cx: &mut Context, _files: usize) -> Outcome<Vec<(String, Value)>> {
        Ok(std::mem::take(&mut self.stats))
    }
}

// --------------------------------------------------------------------------- extract pages

pub struct ExtractPages {
    pages: Option<Value>,
    /// Every page becomes a file of its own.
    separate: bool,
    file: Option<File>,
    /// The pages that were asked for, counted from 0, in the order they were asked for.
    wanted: Vec<usize>,
    /// How many of them have been handed out.
    handed: usize,
    source_pages: usize,
    files: usize,
}

impl ExtractPages {
    pub fn new(options: &Options) -> Self {
        Self {
            pages: find(options, "pages").cloned(),
            separate: opt_bool(options, "separate", false),
            file: None,
            wanted: Vec::new(),
            handed: 0,
            source_pages: 0,
            files: 0,
        }
    }
}

impl Tool for ExtractPages {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        let file = open(cx, input, 0)?;
        self.files = 1;
        self.source_pages = file.page_count();
        self.wanted = parse_pages(self.pages.as_ref(), self.source_pages, "pages to extract")?;
        if self.separate && self.wanted.len() > MAX_OUTPUT_FILES {
            return Err(too_many_files(self.wanted.len()));
        }
        self.file = Some(file);
        Ok(())
    }

    fn next(&mut self, cx: &mut Context) -> Outcome<Option<Draft>> {
        if !self.separate {
            let Some(mut file) = self.file.take() else { return Ok(None) };
            cx.progress(0.6, "Writing the new PDF");
            select_pages(file.document(), &self.wanted)?;
            let seal = cx.keep(&file.opened);
            let name = format!("{}-extracted.pdf", stem(&file.name));
            return Ok(Some(Draft { name, document: file.opened.document, pages: self.wanted.len(), extra: Vec::new(), seal }));
        }
        let Some(&position) = self.wanted.get(self.handed) else {
            self.file = None;
            return Ok(None);
        };
        let Some(file) = self.file.as_ref() else { return Ok(None) };
        let base = stem(&file.name);
        let page = file.opened.pages[position];
        let part = copy_pages(&file.opened.document, &[page], &mut cx.env)?;
        let seal = cx.keep(&file.opened);
        self.handed += 1;
        cx.progress(0.95 * self.handed as f64 / self.wanted.len() as f64, &format!("Extracted {} of {} pages", self.handed, self.wanted.len()));
        Ok(Some(Draft { name: format!("{base}-page-{}.pdf", position + 1), document: part, pages: 1, extra: Vec::new(), seal }))
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(one_file_only());
        }
        Ok(vec![("sourcePages".to_string(), Value::from(self.source_pages)), ("extracted".to_string(), Value::from(self.wanted.len()))])
    }
}

// --------------------------------------------------------------------------- organize

enum Entry {
    /// An empty page; without a size it takes the size of the page before it.
    Blank { width: Option<f64>, height: Option<f64>, rotate: i64 },
    /// A page of one of the files: the file counted from 0, the page from 1.
    Page { source: i64, page: i64, rotate: i64 },
}

/// A4, for an empty page that has no page before it to take its size from.
const A4: (f64, f64) = (595.0, 842.0);

fn size_of(value: Option<&Value>) -> Option<f64> {
    let size = match value? {
        Value::Int(number) => *number as f64,
        Value::Float(number) => *number,
        Value::Text(text) => text.trim().parse().ok()?,
        _ => return None,
    };
    (size.is_finite() && size != 0.0).then_some(size)
}

pub struct Organize {
    plan: Vec<Entry>,
    /// Every page of the plan is a page of the first file: that file is rearranged as it is and
    /// keeps its bookmarks and links.
    in_place: bool,
    names: Vec<String>,
    first: Option<File>,
    /// How the first file was protected.
    lock: Option<Lock>,
    /// Where the pages of several files come together.
    result: Document,
    next_id: u32,
    /// The pages of each file that was taken over, by the place of the file.
    taken: BTreeMap<usize, Vec<ObjectId>>,
    /// What the catalogs of those files said: the fields that can be filled in, the layers that are shown.
    stated: Stated,
    written: bool,
    pages: usize,
}

impl Organize {
    pub fn new(options: &Options) -> Outcome<Self> {
        let listed = match find(options, "pages") {
            Some(Value::List(listed)) if !listed.is_empty() => listed,
            _ => return Err(EngineError::invalid("The page order is missing.")),
        };
        if listed.len() > 10_000 {
            return Err(EngineError::new("LIMIT_EXCEEDED", "A document can hold at most 10,000 pages in this tool."));
        }
        let mut plan = Vec::with_capacity(listed.len());
        for entry in listed {
            let Value::Map(_) = entry else { return Err(EngineError::invalid("The page order is not valid.")) };
            let entry = entries(Some(entry));
            let rotate = as_int(find(entry, "rotate"), 0).rem_euclid(360);
            if rotate % 90 != 0 {
                return Err(EngineError::invalid("Pages can only be rotated in steps of 90 degrees."));
            }
            plan.push(if opt_bool(entry, "blank", false) {
                Entry::Blank { width: size_of(find(entry, "width")), height: size_of(find(entry, "height")), rotate }
            } else {
                Entry::Page { source: as_int(find(entry, "source"), 0), page: as_int(find(entry, "page"), 0), rotate }
            });
        }
        let in_place = plan.iter().all(|entry| matches!(entry, Entry::Page { source: 0, .. }));
        Ok(Self {
            plan,
            in_place,
            names: Vec::new(),
            first: None,
            lock: None,
            result: Document::with_version("1.7"),
            next_id: 1,
            taken: BTreeMap::new(),
            stated: Stated::default(),
            written: false,
            pages: 0,
        })
    }

    /// Every page the plan takes from this file must be one of its pages.
    fn check_pages(&self, index: usize, name: &str, count: usize) -> Outcome<()> {
        for entry in &self.plan {
            if let Entry::Page { source, page, .. } = entry {
                if *source == index as i64 && (*page < 1 || *page > count as i64) {
                    return Err(EngineError::invalid(format!("Page {page} does not exist in “{name}”.")));
                }
            }
        }
        Ok(())
    }

    fn rotate(document: &mut Document, page: ObjectId, by: i64) -> Outcome<()> {
        if by != 0 {
            let turned = (rotation(document, page) + by).rem_euclid(360);
            document.get_dictionary_mut(page).map_err(EngineError::internal)?.set("Rotate", turned);
        }
        Ok(())
    }

    fn rearranged(&mut self, cx: &mut Context) -> Outcome<Document> {
        let mut file = self.first.take().ok_or_else(|| EngineError::internal("the file to rearrange is missing"))?;
        let positions: Vec<usize> = self.plan.iter().map(|entry| if let Entry::Page { page, .. } = entry { (*page - 1) as usize } else { 0 }).collect();
        cx.progress(0.5, &format!("Arranged {} of {} pages", positions.len(), positions.len()));
        let pages = select_pages(file.document(), &positions)?;
        for (entry, &page) in self.plan.iter().zip(&pages) {
            if let Entry::Page { rotate, .. } = entry {
                Self::rotate(file.document(), page, *rotate)?;
            }
        }
        Ok(file.opened.document)
    }

    fn assembled(&mut self, cx: &mut Context) -> Outcome<Document> {
        let mut result = std::mem::replace(&mut self.result, Document::with_version("1.7"));
        let mut used = BTreeSet::new();
        let mut pages: Vec<ObjectId> = Vec::with_capacity(self.plan.len());
        for entry in &self.plan {
            match entry {
                Entry::Blank { width, height, .. } => {
                    let reference = pages.last().map_or(A4, |&before| visible_size(&result, before));
                    let width = width.unwrap_or(reference.0).clamp(72.0, 14400.0);
                    let height = height.unwrap_or(reference.1).clamp(72.0, 14400.0);
                    pages.push(blank_page(&mut result, width, height));
                }
                Entry::Page { source, page, .. } => {
                    let original = self
                        .taken
                        .get(&(*source as usize))
                        .and_then(|taken| taken.get((*page - 1) as usize))
                        .copied()
                        .ok_or_else(|| EngineError::internal("a page of the plan was not taken over"))?;
                    pages.push(if used.insert(original) { original } else { page_copy(&mut result, original)? });
                }
            }
        }
        // What was taken over and is not used goes, so that nothing of it stays in the file.
        for &page in self.taken.values().flatten().filter(|page| !used.contains(page)) {
            let annotations = result.get_dictionary(page).map(|dictionary| references_of(dictionary, b"Annots", &result)).unwrap_or_default();
            for id in annotations {
                result.objects.remove(&id);
            }
            result.objects.remove(&page);
        }
        assemble(&mut result, &pages, &[], std::mem::take(&mut self.stated), cx)?;
        for (entry, &page) in self.plan.iter().zip(&pages) {
            let (Entry::Blank { rotate, .. } | Entry::Page { rotate, .. }) = entry;
            Self::rotate(&mut result, page, *rotate)?;
        }
        Ok(result)
    }
}

impl Tool for Organize {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        let index = self.names.len();
        self.names.push(input.name.clone());
        // A file the plan takes nothing from is not even opened.
        let used = self.plan.iter().any(|entry| matches!(entry, Entry::Page { source, .. } if *source == index as i64));
        if !used {
            return Ok(());
        }
        let file = open(cx, input, index)?;
        self.check_pages(index, &file.name, file.page_count())?;
        if index == 0 {
            self.lock = file.opened.lock.clone();
        }
        if self.in_place {
            self.first = Some(file);
        } else {
            let pages = take_over(&mut self.result, &mut self.next_id, file.opened.document, &mut self.stated)?;
            self.taken.insert(index, pages);
        }
        let total = cx.expected.max(self.names.len());
        cx.progress(0.8 * self.names.len() as f64 / total as f64, &format!("Read {} of {} files", self.names.len(), total));
        Ok(())
    }

    fn next(&mut self, cx: &mut Context) -> Outcome<Option<Draft>> {
        if !cx.complete || self.written {
            return Ok(None);
        }
        if self.names.is_empty() {
            return Err(EngineError::invalid("Add a PDF to organize."));
        }
        let files = self.names.len() as i64;
        if self.plan.iter().any(|entry| matches!(entry, Entry::Page { source, .. } if *source < 0 || *source >= files)) {
            return Err(EngineError::invalid("The page order refers to a file that is not part of the task."));
        }
        self.written = true;
        let document = if self.in_place { self.rearranged(cx)? } else { self.assembled(cx)? };
        self.pages = self.plan.len();
        cx.progress(0.9, "Writing the new PDF");
        // The result of one protected file stays protected; pages of several files are a new document.
        let seal = if self.names.len() == 1 { cx.keep_lock(self.lock.as_ref()) } else { None };
        Ok(Some(Draft { name: format!("{}-organized.pdf", stem(&self.names[0])), document, pages: self.pages, extra: Vec::new(), seal }))
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.names.is_empty() {
            return Err(EngineError::invalid("Add a PDF to organize."));
        }
        Ok(vec![("pages".to_string(), Value::from(self.pages)), ("files".to_string(), Value::from(self.names.len()))])
    }
}
