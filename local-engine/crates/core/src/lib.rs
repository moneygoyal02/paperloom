//! The Paperloom engine: PDF operations that run the same way in a browser worker and natively.
//!
//! Nothing here touches a file system, a network or a browser interface. A job is fed its input
//! files one at a time, so that a file's bytes can be let go as soon as they have been read, and
//! every result is handed to its receiver while it is written (see `session.rs`).

pub mod alloc;
pub mod crop;
pub mod crypt;
pub mod error;
pub mod forms;
pub mod host;
pub mod images;
pub mod kept;
pub mod merge;
pub mod metadata;
pub mod metrics;
pub mod options;
pub mod outline;
pub mod pages;
pub mod pdf;
pub mod protect;
pub mod repair;
pub mod rotate;
pub mod seal;
pub mod select;
pub mod session;
pub mod split;
pub mod stamp;
pub mod text;
pub mod tools;
pub mod trailer;
pub mod unlock;
pub mod value;

pub use error::{EngineError, Outcome};
pub use host::Env;
pub use session::{Factory, JobResult, Made, OutputInfo, Picture, Session};
pub use value::Value;

/// The PDF library, for the crates that build more tools on this one.
pub use lopdf;

/// The version reported to the page, so that a report can say which engine produced it.
pub const ENGINE_VERSION: &str = concat!("paperloom-core ", env!("CARGO_PKG_VERSION"));

/// One file chosen by the visitor.
pub struct InputFile {
    pub name: String,
    pub bytes: Vec<u8>,
    pub password: Option<String>,
}

impl InputFile {
    /// To be called once for every file that comes in, before anything reads it: a protected
    /// file that describes its protection inside its trailer is brought into the form the PDF
    /// library reads (`trailer.rs`). Nothing happens to any other file.
    pub fn prepare(&mut self) {
        trailer::give_protection_an_object(&mut self.bytes);
    }
}

pub const PDF_MIME: &str = "application/pdf";

/// The name without its last extension, made safe as part of a file name: `report.final.pdf`
/// gives `report.final`. Characters no file system accepts become an underscore.
pub fn stem(name: &str) -> String {
    let base = match name.rfind('.') {
        Some(position) if position > 0 => &name[..position],
        _ => name,
    };
    let mut cleaned = String::with_capacity(base.len());
    let mut replaced = false;
    for character in base.chars() {
        if (character as u32) < 0x20 || "<>:\"/\\|?*".contains(character) {
            if !replaced {
                cleaned.push('_');
            }
            replaced = true;
        } else {
            cleaned.push(character);
            replaced = false;
        }
    }
    let trimmed: String = cleaned.trim_matches(|character| matches!(character, ' ' | '.' | '_')).chars().take(120).collect();
    if trimmed.is_empty() {
        "document".to_string()
    } else {
        trimmed
    }
}

/// A name for an output that none of the earlier ones has: a second `report.pdf` becomes
/// `report (2).pdf`. `taken` answers whether a name is in use already.
pub fn unique_name(wanted: &str, taken: impl Fn(&str) -> bool) -> String {
    let mut candidate = wanted.to_string();
    let mut counter = 2;
    while taken(&candidate) {
        let (base, extension) = match wanted.rfind('.') {
            Some(position) if position > 0 => (&wanted[..position], &wanted[position..]),
            _ => (wanted, ""),
        };
        candidate = format!("{base} ({counter}){extension}");
        counter += 1;
    }
    candidate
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
        assert_eq!(stem(".hidden"), "hidden");
        assert_eq!(stem("plain"), "plain");
        assert_eq!(stem("a/b\\c:d.pdf"), "a_b_c_d");
        assert_eq!(stem("  ...pdf"), "document");
        assert_eq!(stem("Résumé – 履歴書.pdf"), "Résumé – 履歴書");
        let mut names: Vec<String> = Vec::new();
        let mut next = |wanted: &str| {
            let name = unique_name(wanted, |candidate| names.iter().any(|taken| taken.eq_ignore_ascii_case(candidate)));
            names.push(name.clone());
            name
        };
        assert_eq!(next("a.pdf"), "a.pdf");
        assert_eq!(next("A.pdf"), "A (2).pdf");
        assert_eq!(next("a.pdf"), "a (3).pdf");
    }
}
