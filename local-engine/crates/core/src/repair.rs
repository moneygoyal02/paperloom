//! Repair PDF: what can still be read of a damaged file, written as a clean new file.
//!
//! The file is read leniently - a broken or missing table of objects is rebuilt by scanning the
//! file for its objects - and then every page that is still there goes into a new page tree.
//! What was found, and what could not be recovered, is reported.

use lopdf::{Document, Object, ObjectId};

use crate::error::{EngineError, Outcome};
use crate::pages::set_pages;
use crate::pdf::{clear_dangling, compress_plain_streams, load, read_lock, readable_pages, Unreadable};
use crate::seal::keep_protection;
use crate::session::{Context, Draft, Tool};
use crate::tools::one_file_only;
use crate::{plural, stem, InputFile, Value};

/// So much of one page's content is looked at to see whether the page draws anything.
const CONTENT_LIMIT: usize = 64 * 1024 * 1024;
/// So many findings are listed.
const MAX_MESSAGES: usize = 12;

#[derive(Default)]
pub struct Repair {
    due: Option<Draft>,
    stats: Vec<(String, Value)>,
    files: usize,
}

fn unrecoverable(name: &str) -> EngineError {
    EngineError::new(
        "UNRECOVERABLE",
        "This file could not be repaired. No readable pages were found in it - it may not be a PDF, or too much of it is missing.",
    )
    .with("file", name)
}

#[derive(PartialEq)]
enum Content {
    /// The page draws something.
    Drawn,
    /// The page is there and draws nothing: an empty page.
    Empty,
    /// What the page draws was in the file once and cannot be read any more.
    Lost,
}

/// Whether these instructions put anything on a page: text, a line, a filled shape, a picture.
fn draws(content: &[u8]) -> bool {
    const PAINTING: [&str; 17] = ["Tj", "TJ", "'", "\"", "S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "Do", "sh", "BI", "EI"];
    match lopdf::content::Content::decode(content) {
        Ok(decoded) => decoded.operations.iter().any(|operation| PAINTING.contains(&operation.operator.as_str())),
        // Instructions that cannot be read to the end: a reader shows what comes before the damage.
        Err(_) => content.iter().any(|byte| !byte.is_ascii_whitespace()),
    }
}

fn content_of(document: &Document, page: ObjectId) -> Content {
    let streams = document.get_page_contents(page);
    if streams.is_empty() {
        return Content::Empty;
    }
    let mut found = false;
    for id in streams {
        if let Ok(Object::Stream(stream)) = document.get_object(id) {
            found = true;
            let content = stream.get_plain_content_with_limit(CONTENT_LIMIT).unwrap_or_else(|_| stream.content.clone());
            if draws(&content) {
                return Content::Drawn;
            }
        }
    }
    if found {
        Content::Empty
    } else {
        Content::Lost
    }
}

/// The pages of a file whose page tree is gone: every page object that is still there, in the
/// order of the file.
fn stray_pages(document: &Document) -> Vec<ObjectId> {
    document.objects.iter().filter(|(_, object)| object.as_dict().is_ok_and(|dictionary| dictionary.has_type(b"Page"))).map(|(&id, _)| id).collect()
}

/// "3, 7 and 9", and not more than a few.
fn listed(numbers: &[usize]) -> String {
    let shown: Vec<String> = numbers.iter().take(8).map(|number| number.to_string()).collect();
    let rest = numbers.len() - shown.len();
    match (shown.len(), rest) {
        (1, 0) => shown[0].clone(),
        (_, 0) => format!("{} and {}", shown[..shown.len() - 1].join(", "), shown[shown.len() - 1]),
        _ => format!("{} and {rest} more", shown.join(", ")),
    }
}

impl Tool for Repair {
    fn add(&mut self, cx: &mut Context, input: InputFile) -> Outcome<()> {
        if self.files > 0 {
            return Err(one_file_only());
        }
        self.files = 1;
        let name = input.name.clone();
        let supplied = input.password.as_deref().filter(|password| !password.is_empty());
        let mut messages: Vec<String> = Vec::new();

        let head = &input.bytes[..input.bytes.len().min(2048)];
        if !head.windows(5).any(|window| window == b"%PDF-") {
            messages.push("The file does not start with a PDF header.".to_string());
        }

        cx.progress(0.1, "Rebuilding the document structure");
        let locked = |problem: Unreadable| {
            let (code, text) = match problem {
                Unreadable::WrongPassword => ("WRONG_PASSWORD", "The password is not correct."),
                _ => ("PASSWORD_REQUIRED", "This PDF is password protected. Enter its password to repair it."),
            };
            EngineError::new(code, text).with("file", name.as_str()).with("index", 0usize)
        };
        let mut document = match load(&input.bytes, supplied, false) {
            Ok(document) => document,
            Err(problem @ (Unreadable::PasswordRequired | Unreadable::WrongPassword)) => return Err(locked(problem)),
            // What the file says about itself is no use: look at every object that is in it.
            Err(_) => match load(&input.bytes, supplied, true) {
                Ok(document) => document,
                Err(problem @ (Unreadable::PasswordRequired | Unreadable::WrongPassword)) => return Err(locked(problem)),
                Err(_) => return Err(unrecoverable(&name)),
            },
        };
        drop(input.bytes);

        let scanned = match document.xref_recovery {
            Some(lopdf::xref::XrefRecovery::OffsetCorrected) => {
                messages.push("The pointer to the table of objects was wrong and has been corrected.".to_string());
                false
            }
            Some(_) => {
                messages.push("The table of objects was damaged or missing. It was rebuilt by scanning the file for its objects.".to_string());
                true
            }
            None => false,
        };

        cx.progress(0.45, "Recovering pages");
        let (mut pages, missing) = readable_pages(&document);
        let mut declared = pages.len() + missing;
        if pages.is_empty() {
            pages = stray_pages(&document);
            if !pages.is_empty() {
                messages.push("The page tree was lost. The pages were collected in the order in which they are stored in the file.".to_string());
                declared = declared.max(pages.len());
            }
        }
        if pages.is_empty() {
            return Err(unrecoverable(&name));
        }
        if declared > pages.len() {
            messages.push(format!("{} of {declared} pages could not be recovered.", declared - pages.len()));
        }

        // Looked at before missing objects are forgotten: an empty page and a page whose content
        // is gone are not the same.
        let mut with_content = 0usize;
        let mut emptied = Vec::new();
        for (position, &page) in pages.iter().enumerate() {
            match content_of(&document, page) {
                Content::Drawn => with_content += 1,
                Content::Empty => {}
                Content::Lost => emptied.push(position + 1),
            }
        }
        if with_content == 0 {
            return Err(unrecoverable(&name));
        }
        if !emptied.is_empty() {
            let (noun, verb) = if emptied.len() == 1 { ("page", "is") } else { ("pages", "are") };
            messages.push(format!("The content of {noun} {} could not be recovered; the {noun} {verb} empty.", listed(&emptied)));
        }
        let cleared = clear_dangling(&mut document);
        if cleared > 0 && !messages.is_empty() {
            messages.push(format!("{} to missing objects {} removed.", plural(cleared, "reference"), if cleared == 1 { "was" } else { "were" }));
        }

        // A page tree of its own for what is left, whatever became of the old one.
        let lock = read_lock(&document, supplied);
        set_pages(&mut document, &pages)?;
        compress_plain_streams(&mut document);

        let damaged = !messages.is_empty();
        cx.note(if damaged {
            format!("Damage was found and repaired. {} recovered.", plural(pages.len(), "page"))
        } else {
            format!("No structural damage was detected. The file was rebuilt cleanly with {}.", plural(pages.len(), "page"))
        });
        let seal = lock.as_ref().map(|lock| {
            cx.note("The repaired file keeps the password protection of the original.");
            keep_protection(lock, &mut cx.env).0
        });
        messages.truncate(MAX_MESSAGES);
        self.stats = vec![
            ("pages".to_string(), Value::from(pages.len())),
            ("pagesWithContent".to_string(), Value::from(with_content)),
            ("method".to_string(), Value::from(if scanned { "scan" } else { "rebuild" })),
            ("damageFound".to_string(), Value::from(damaged)),
            ("messages".to_string(), Value::List(messages.into_iter().map(Value::from).collect())),
        ];
        cx.progress(0.8, "Writing the repaired PDF");
        self.due = Some(Draft { name: format!("{}-repaired.pdf", stem(&name)), document, pages: pages.len(), extra: Vec::new(), seal });
        Ok(())
    }

    fn next(&mut self, _cx: &mut Context) -> Outcome<Option<Draft>> {
        Ok(self.due.take())
    }

    fn end(&mut self, _cx: &mut Context) -> Outcome<Vec<(String, Value)>> {
        if self.files == 0 {
            return Err(one_file_only());
        }
        Ok(std::mem::take(&mut self.stats))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_draws_when_it_paints_and_not_when_it_only_prepares() {
        assert!(draws(b"BT /F1 12 Tf (Hello) Tj ET"));
        assert!(draws(b"0 0 10 10 re f"));
        assert!(draws(b"q 100 0 0 100 0 0 cm /Im1 Do Q"));
        assert!(!draws(b"q 1 0 0 1 0 0 cm Q"));
        assert!(!draws(b"  \n"));
        assert!(!draws(b""));
    }

    #[test]
    fn page_numbers_are_listed_briefly() {
        assert_eq!(listed(&[4]), "4");
        assert_eq!(listed(&[4, 9]), "4 and 9");
        assert_eq!(listed(&[1, 2, 3]), "1, 2 and 3");
        assert_eq!(listed(&[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), "1, 2, 3, 4, 5, 6, 7, 8 and 2 more");
    }
}
