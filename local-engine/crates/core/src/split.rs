//! Split PDF: one document cut into several - by page ranges, every so many pages, every page,
//! by a size limit, or at its top-level bookmarks.

use crate::error::{EngineError, Outcome};
use crate::options::{as_int, as_text, find, opt_bool, opt_float, opt_int, opt_str, Options};
use crate::outline::read_outline;
use crate::pages::{copy_pages, parse_pages};
use crate::seal::{keep_protection, Seal};
use crate::select::{too_many_files, MAX_OUTPUT_FILES};
use crate::session::{measure, Context, Draft, Tool};
use crate::tools::{one_file_only, open, File};
use crate::{stem, InputFile, Value};

pub struct Split {
    /// Read when the file is there: what the groups are depends on its pages.
    options: Vec<(String, Value)>,
    file: Option<File>,
    /// The pages of each file to make, counted from 0.
    groups: Vec<Vec<usize>>,
    handed: usize,
    source_pages: usize,
    files: usize,
}

impl Split {
    pub fn new(options: &Options) -> Outcome<Self> {
        // Checked before a file is read, so that a wrong choice is reported at once.
        opt_str(options, "mode", "ranges", Some(&["ranges", "fixed", "each", "size", "bookmarks"]), 20)?;
        Ok(Self { options: options.to_vec(), file: None, groups: Vec::new(), handed: 0, source_pages: 0, files: 0 })
    }
}

/// A whole number, or nothing where the old engine wrote `value or default`: for 0, "" and nothing.
fn number_or_nothing(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::Text(text) if text.trim().is_empty() => None,
        value => Some(as_int(Some(value), 0)).filter(|number| *number != 0),
    }
}

/// The page ranges as they were given: as text ("1-3, 5"), or as a list of ranges.
fn range_groups(options: &Options, page_count: usize) -> Outcome<Vec<Vec<usize>>> {
    let mut groups = Vec::new();
    let group = |text: String| parse_pages(Some(&Value::Text(text)), page_count, "page ranges");
    match find(options, "ranges") {
        Some(Value::List(listed)) => {
            for entry in listed {
                groups.push(match entry {
                    Value::Map(range) => {
                        let first = number_or_nothing(find(range, "from")).unwrap_or(1);
                        let last = number_or_nothing(find(range, "to")).unwrap_or(page_count as i64);
                        group(format!("{first}-{last}"))?
                    }
                    other => group(as_text(other))?,
                });
            }
        }
        other => {
            let text = other.map(as_text).unwrap_or_default();
            for token in text.split([',', ';', '\n']).map(str::trim).filter(|token| !token.is_empty()) {
                groups.push(group(token.to_string())?);
            }
        }
    }
    if groups.is_empty() {
        return Err(EngineError::invalid("Add at least one page range, for example 1-3."));
    }
    Ok(groups)
}

/// What a file is called after its pages: `page-4`, `pages-2-5`, `pages-7-and-more`.
fn label(pages: &[usize]) -> String {
    let first = pages.first().copied().unwrap_or(0);
    let last = pages.last().copied().unwrap_or(0);
    if pages.len() == 1 {
        format!("page-{}", first + 1)
    } else if pages.iter().copied().eq(first..=last) {
        format!("pages-{}-{}", first + 1, last + 1)
    } else {
        format!("pages-{}-and-more", first + 1)
    }
}

/// The longest runs of pages whose file stays within `limit` bytes.
fn groups_by_size(cx: &mut Context, file: &File, limit: usize, protection: Option<&Seal>) -> Outcome<Vec<Vec<usize>>> {
    let pages = &file.opened.pages;
    let page_count = pages.len();
    let size = |cx: &mut Context, first: usize, last: usize| -> Outcome<usize> {
        let part = copy_pages(&file.opened.document, &pages[first..=last], &mut cx.env)?;
        measure(part, protection, &mut cx.env)
    };

    let mut groups = Vec::new();
    let mut start = 0;
    while start < page_count {
        if size(cx, start, start)? > limit {
            cx.note(format!("Page {} alone is larger than the size limit, so it is in a file of its own.", start + 1));
            groups.push(vec![start]);
            start += 1;
            continue;
        }
        // `fits` is known to fit; `misses`, once it is beyond `fits`, is known not to.
        let mut fits = start;
        let mut misses = start;
        let mut step = 1;
        while fits < page_count - 1 {
            let candidate = (fits + step).min(page_count - 1);
            if size(cx, start, candidate)? <= limit {
                fits = candidate;
                step *= 2;
            } else {
                misses = candidate;
                break;
            }
        }
        while misses > fits + 1 {
            let middle = (fits + misses) / 2;
            if size(cx, start, middle)? <= limit {
                fits = middle;
            } else {
                misses = middle;
            }
        }
        groups.push((start..=fits).collect());
        start = fits + 1;
        cx.progress(0.05 + 0.6 * start as f64 / page_count as f64, &format!("Measuring pages ({start} of {page_count})"));
    }
    Ok(groups)
}

impl Tool for Split {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        let file = open(cx, input, 0)?;
        self.files = 1;
        let page_count = file.page_count();
        self.source_pages = page_count;
        let options = &self.options[..];

        let groups: Vec<Vec<usize>> = match opt_str(options, "mode", "ranges", Some(&["ranges", "fixed", "each", "size", "bookmarks"]), 20)?.as_str() {
            "fixed" => {
                let every = opt_int(options, "every", 1, 1, 100_000)? as usize;
                (0..page_count).step_by(every).map(|start| (start..(start + every).min(page_count)).collect()).collect()
            }
            "each" => (0..page_count).map(|page| vec![page]).collect(),
            "size" => {
                let amount = opt_float(options, "maxSize", 5.0, Some(0.01), Some(100_000.0))?;
                let unit = opt_str(options, "sizeUnit", "MB", Some(&["KB", "MB"]), 20)?;
                let limit = (amount * if unit == "KB" { 1024.0 } else { 1024.0 * 1024.0 }) as usize;
                // Measured as the files will be written: a protected source gives protected files.
                let protection = file.opened.lock.as_ref().map(|lock| keep_protection(lock, &mut cx.env).0);
                groups_by_size(cx, &file, limit, protection.as_ref())?
            }
            "bookmarks" => {
                let mut starts: Vec<usize> = read_outline(&file.opened.document, &file.opened.pages)
                    .into_iter()
                    .filter(|entry| entry.level == 1)
                    .filter_map(|entry| entry.page.and_then(|page| file.opened.pages.iter().position(|&known| known == page)))
                    .collect();
                starts.sort_unstable();
                starts.dedup();
                if starts.is_empty() {
                    return Err(EngineError::new("NOTHING_TO_DO", "This PDF has no bookmarks to split by. Choose another split mode."));
                }
                if starts[0] != 0 {
                    starts.insert(0, 0);
                }
                let ends = starts.iter().skip(1).copied().chain([page_count]);
                starts.iter().zip(ends).map(|(&start, end)| (start..end).collect()).collect()
            }
            _ => {
                let groups = range_groups(options, page_count)?;
                if opt_bool(options, "mergeRanges", false) && groups.len() > 1 {
                    vec![groups.into_iter().flatten().collect()]
                } else {
                    groups
                }
            }
        };

        if groups.len() > MAX_OUTPUT_FILES {
            return Err(too_many_files(groups.len()));
        }
        if groups.len() == 1 && groups[0].iter().copied().eq(0..page_count) {
            return Err(EngineError::new("NOTHING_TO_DO", "These settings keep the whole document in one file, so there is nothing to split."));
        }
        self.groups = groups;
        self.file = Some(file);
        Ok(())
    }

    fn next(&mut self, cx: &mut Context) -> Outcome<Option<Draft>> {
        let Some(file) = self.file.as_ref() else { return Ok(None) };
        let Some(group) = self.groups.get(self.handed) else {
            self.file = None;
            return Ok(None);
        };
        let pages: Vec<_> = group.iter().map(|&position| file.opened.pages[position]).collect();
        let part = copy_pages(&file.opened.document, &pages, &mut cx.env)?;
        let seal = cx.keep(&file.opened);
        let name = format!("{}-{}.pdf", stem(&file.name), label(group));
        self.handed += 1;
        cx.progress(0.7 + 0.28 * self.handed as f64 / self.groups.len() as f64, &format!("Created {} of {} files", self.handed, self.groups.len()));
        Ok(Some(Draft { name, document: part, pages: pages.len(), extra: Vec::new(), seal }))
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(one_file_only());
        }
        Ok(vec![("sourcePages".to_string(), Value::from(self.source_pages)), ("files".to_string(), Value::from(self.groups.len()))])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_named_after_their_pages() {
        assert_eq!(label(&[3]), "page-4");
        assert_eq!(label(&[1, 2, 3, 4]), "pages-2-5");
        assert_eq!(label(&[6, 2, 3]), "pages-7-and-more");
        assert_eq!(label(&[2, 1, 0]), "pages-3-and-more");
    }

    #[test]
    fn ranges_are_read_as_text_and_as_a_list() {
        let text = vec![("ranges".to_string(), Value::from("1-2; 4\n6-"))];
        assert_eq!(range_groups(&text, 7).unwrap(), vec![vec![0, 1], vec![3], vec![5, 6]]);
        let listed = vec![(
            "ranges".to_string(),
            Value::List(vec![
                Value::Map(vec![("from".to_string(), Value::Int(3)), ("to".to_string(), Value::Int(3))]),
                Value::Map(vec![("from".to_string(), Value::Int(0))]),
                Value::from("2"),
            ]),
        )];
        assert_eq!(range_groups(&listed, 4).unwrap(), vec![vec![2], vec![0, 1, 2, 3], vec![1]]);
        assert_eq!(range_groups(&[], 4).unwrap_err().message, "Add at least one page range, for example 1-3.");
    }
}
