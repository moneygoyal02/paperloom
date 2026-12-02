//! Protect PDF: a password to open the file, and optionally an owner password with permissions.

use crate::crypt::{self, Algorithm};
use crate::error::{EngineError, Outcome};
use crate::options::{opt_str, Options};
use crate::seal::{Permissions, Seal};
use crate::session::Context;
use crate::tools::{Each, File};
use crate::Value;

/// The encryption a job asks for: "aes256" unless it says "aes128".
pub fn algorithm_option(options: &Options) -> Outcome<Algorithm> {
    Ok(match opt_str(options, "encryption", "aes256", Some(&["aes256", "aes128"]), 20)?.as_str() {
        "aes128" => Algorithm::Aes128,
        _ => Algorithm::Aes256,
    })
}

/// A password that was typed in: there has to be one, and it must not be too long.
pub fn checked_password(value: String, label: &str) -> Outcome<String> {
    if value.is_empty() {
        return Err(EngineError::invalid(format!("Enter {label}.")));
    }
    if value.chars().count() > 127 {
        let mut label = label.to_string();
        if let Some(first) = label.get_mut(..1) {
            first.make_ascii_uppercase();
        }
        return Err(EngineError::invalid(format!("{label} can be at most 127 characters long.")));
    }
    Ok(value)
}

pub struct Protect {
    seal: Seal,
    done: usize,
}

impl Protect {
    pub fn new(options: &Options) -> Outcome<Self> {
        let user_password = checked_password(opt_str(options, "password", "", None, 200)?, "a password")?;
        let owner_password = match opt_str(options, "ownerPassword", "", None, 200)? {
            owner if owner.is_empty() => user_password.clone(),
            owner => owner,
        };
        let algorithm = algorithm_option(options)?;
        // Permissions only mean something when the owner password differs from the one that opens the file.
        let permissions = if owner_password != user_password { Permissions::from_options(options, true)? } else { Permissions::everything() };
        crypt::check_passwords(algorithm, &user_password, &owner_password)?;
        Ok(Self { seal: Seal { user_password, owner_password, permissions, algorithm }, done: 0 })
    }
}

impl Each for Protect {
    fn suffix(&self) -> &'static str {
        "-protected"
    }

    fn change(&mut self, cx: &mut Context, _file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        self.done += 1;
        let total = cx.expected.max(self.done);
        cx.progress(0.98 * self.done as f64 / total as f64, &format!("Protected {} of {} files", self.done, total));
        Ok(Some(Vec::new()))
    }

    /// The new protection replaces whatever the file had.
    fn seal(&mut self, _cx: &mut Context, _file: &File) -> Outcome<Option<Seal>> {
        Ok(Some(self.seal.clone()))
    }

    fn end(&mut self, _cx: &mut Context, files: usize) -> Outcome<Vec<(String, Value)>> {
        Ok(vec![
            ("files".to_string(), Value::from(files)),
            ("encryption".to_string(), Value::from(self.seal.algorithm.label())),
            ("permissions".to_string(), self.seal.permissions.describe()),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::seal::Printing;

    #[test]
    fn options_are_checked_like_before() {
        let read = |entries: &[(&str, Value)]| {
            let options: Vec<(String, Value)> = entries.iter().map(|(key, value)| (key.to_string(), value.clone())).collect();
            Protect::new(&options).map(|protect| protect.seal)
        };
        assert_eq!(read(&[]).unwrap_err().message, "Enter a password.");
        assert_eq!(read(&[("password", Value::from("x".repeat(128)))]).unwrap_err().message, "A password can be at most 127 characters long.");
        let same = read(&[("password", Value::from("open")), ("allowCopying", Value::Bool(false))]).unwrap();
        assert_eq!(same.owner_password, "open");
        assert_eq!(same.permissions, Permissions::everything(), "without an owner password nothing can be restricted");
        let restricted =
            read(&[("password", Value::from("open")), ("ownerPassword", Value::from("boss")), ("allowCopying", Value::Bool(false)), ("allowPrinting", Value::from("low"))])
                .unwrap();
        assert!(!restricted.permissions.copying && restricted.permissions.modifying);
        assert_eq!(restricted.permissions.printing, Printing::Low);
        let unstorable = read(&[("password", Value::from("pässwörd €")), ("encryption", Value::from("aes128"))]).unwrap_err();
        assert_eq!(unstorable.message, "The open password contains characters that AES-128 cannot store. Choose AES-256 instead.");
        assert!(read(&[("password", Value::from("pässwörd €"))]).is_ok());
    }
}
