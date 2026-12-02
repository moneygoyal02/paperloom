//! The Paperloom engine: PDF operations that run the same way in a browser worker and natively.
//!
//! Nothing here touches a file system, a network or a browser interface. A job is fed its input
//! files one at a time, so that a file's bytes can be let go as soon as they have been read, and it
//! hands back complete output files with a few statistics and notes for the visitor.

pub mod alloc;
pub mod crypt;
pub mod error;
pub mod host;
pub mod images;
pub mod merge;
pub mod options;
pub mod outline;
pub mod pdf;
pub mod protect;
pub mod value;

pub use error::{EngineError, Outcome};
pub use host::Env;
pub use value::Value;

/// The version reported to the page, so that a report can say which engine produced it.
pub const ENGINE_VERSION: &str = concat!("paperloom-core ", env!("CARGO_PKG_VERSION"));

/// One file chosen by the visitor.
pub struct InputFile {
    pub name: String,
    pub bytes: Vec<u8>,
    pub password: Option<String>,
}

/// One file handed back.
pub struct Output {
    pub name: String,
    pub mime: &'static str,
    /// The file. Empty once it has been handed on with [`Output::take`]: a job with several
    /// results gives each file away as soon as it is finished, so that the engine never holds
    /// more than the file it is working on.
    pub bytes: Vec<u8>,
    /// The size of the file, also after its bytes have been handed on.
    pub size: usize,
    /// Facts about this file, such as its number of pages.
    pub extra: Vec<(String, Value)>,
}

impl Output {
    pub fn pdf(name: String, bytes: Vec<u8>, pages: usize) -> Self {
        Self { name, mime: PDF_MIME, size: bytes.len(), bytes, extra: vec![("pages".to_string(), Value::from(pages))] }
    }

    /// Hand the bytes on. What stays is the description of the file.
    pub fn take(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.bytes)
    }
}

/// Everything a finished job gives back.
pub struct JobResult {
    pub outputs: Vec<Output>,
    pub stats: Vec<(String, Value)>,
    pub notes: Vec<String>,
}

pub const PDF_MIME: &str = "application/pdf";

/// The name without its last extension: `report.final.pdf` gives `report.final`.
pub fn stem(name: &str) -> &str {
    match name.rfind('.') {
        Some(position) if position > 0 => &name[..position],
        _ => name,
    }
}

/// Gives every output its own name: a second `report.pdf` becomes `report (2).pdf`.
#[derive(Default)]
pub struct OutputNames {
    taken: Vec<String>,
}

impl OutputNames {
    pub fn unique(&mut self, wanted: &str) -> String {
        let mut candidate = wanted.to_string();
        let mut counter = 2;
        while self.taken.iter().any(|name| name.eq_ignore_ascii_case(&candidate)) {
            let (base, extension) = match wanted.rfind('.') {
                Some(position) if position > 0 => (&wanted[..position], &wanted[position..]),
                _ => (wanted, ""),
            };
            candidate = format!("{base} ({counter}){extension}");
            counter += 1;
        }
        self.taken.push(candidate.clone());
        candidate
    }
}

/// "1 file", "3 files".
pub fn plural(count: usize, noun: &str) -> String {
    if count == 1 {
        format!("1 {noun}")
    } else {
        format!("{count} {noun}s")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stems_and_unique_names() {
        assert_eq!(stem("report.final.pdf"), "report.final");
        assert_eq!(stem(".hidden"), ".hidden");
        assert_eq!(stem("plain"), "plain");
        let mut names = OutputNames::default();
        assert_eq!(names.unique("a.pdf"), "a.pdf");
        assert_eq!(names.unique("A.pdf"), "A (2).pdf");
        assert_eq!(names.unique("a.pdf"), "a (3).pdf");
    }
}
