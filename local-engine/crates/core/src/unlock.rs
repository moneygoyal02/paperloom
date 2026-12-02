//! Unlock PDF and Change permissions: protection taken off, or replaced by other rules.

use crate::crypt::{self, Algorithm};
use crate::error::{EngineError, Outcome};
use crate::options::{opt_str, Options};
use crate::protect::{algorithm_option, checked_password};
use crate::seal::{Permissions, Seal};
use crate::session::Context;
use crate::tools::{Each, File};
use crate::Value;

#[derive(Default)]
pub struct Unlock {
    unlocked: usize,
    done: usize,
}

impl Each for Unlock {
    fn suffix(&self) -> &'static str {
        "-unlocked"
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        self.done += 1;
        let Some(lock) = &file.opened.lock else {
            // A file that was not protected gives no result. Its name is kept by the job, not here.
            cx.remember(&file.name);
            return Ok(None);
        };
        self.unlocked += 1;
        let total = cx.expected.max(self.done);
        cx.progress(0.98 * self.done as f64 / total as f64, &format!("Unlocked {} of {} files", self.done, total));
        Ok(Some(vec![("hadOpenPassword".to_string(), Value::from(!lock.password.is_empty()))]))
    }

    /// The whole point: the result is not protected.
    fn seal(&mut self, _cx: &mut Context, _file: &File) -> Outcome<Option<Seal>> {
        Ok(None)
    }

    fn end(&mut self, cx: &mut Context, files: usize) -> Outcome<Vec<(String, Value)>> {
        if self.unlocked == 0 {
            let which = if files == 1 { "This PDF is" } else { "These PDFs are" };
            return Err(EngineError::new("NOTHING_TO_DO", format!("{which} not password protected, so there is nothing to unlock.")));
        }
        let plain = cx.remembered();
        if !plain.is_empty() {
            let listed: Vec<&str> = plain.iter().take(10).map(String::as_str).collect();
            cx.note(format!("Not protected, so left out of the result: {}", listed.join(", ")));
        }
        Ok(vec![("files".to_string(), Value::from(self.unlocked))])
    }
}

#[derive(Clone, Copy, PartialEq)]
enum OpenPassword {
    Keep,
    Set,
    Remove,
}

pub struct ChangePermissions {
    owner_password: String,
    open_password: OpenPassword,
    new_open_password: String,
    algorithm: Algorithm,
    permissions: Permissions,
    /// The password that opens the file being worked on; empty when it opens freely.
    current: String,
    opens_with_password: bool,
    done: usize,
}

impl ChangePermissions {
    pub fn new(options: &Options) -> Outcome<Self> {
        let owner_password = checked_password(opt_str(options, "ownerPassword", "", None, 200)?, "a permissions password")?;
        let open_password = match opt_str(options, "openPassword", "keep", Some(&["keep", "set", "remove"]), 20)?.as_str() {
            "set" => OpenPassword::Set,
            "remove" => OpenPassword::Remove,
            _ => OpenPassword::Keep,
        };
        Ok(Self {
            owner_password,
            open_password,
            new_open_password: opt_str(options, "userPassword", "", None, 200)?,
            algorithm: algorithm_option(options)?,
            permissions: Permissions::from_options(options, false)?,
            current: String::new(),
            opens_with_password: false,
            done: 0,
        })
    }
}

impl Each for ChangePermissions {
    fn suffix(&self) -> &'static str {
        "-permissions"
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        self.current = match self.open_password {
            OpenPassword::Set => checked_password(self.new_open_password.clone(), "the new open password")?,
            // Kept only when the password that was given is the one that opens the file.
            OpenPassword::Keep => file.opened.lock.as_ref().filter(|lock| !lock.password.is_empty() && lock.user_matched).map(|lock| lock.password.clone()).unwrap_or_default(),
            OpenPassword::Remove => String::new(),
        };
        if !self.current.is_empty() && self.current == self.owner_password {
            return Err(EngineError::invalid(
                "The permissions password must be different from the open password. Otherwise anyone who can open the file can also lift the restrictions.",
            ));
        }
        crypt::check_passwords(self.algorithm, &self.current, &self.owner_password)?;
        self.opens_with_password = !self.current.is_empty();
        self.done += 1;
        let total = cx.expected.max(self.done);
        cx.progress(0.98 * self.done as f64 / total as f64, &format!("Updated {} of {} files", self.done, total));
        Ok(Some(vec![("opensWithPassword".to_string(), Value::from(self.opens_with_password))]))
    }

    fn seal(&mut self, _cx: &mut Context, _file: &File) -> Outcome<Option<Seal>> {
        Ok(Some(Seal {
            user_password: self.current.clone(),
            owner_password: self.owner_password.clone(),
            permissions: self.permissions,
            algorithm: self.algorithm,
        }))
    }

    fn end(&mut self, cx: &mut Context, files: usize) -> Outcome<Vec<(String, Value)>> {
        cx.note("Restrictions are enforced by PDF readers that respect the standard. They discourage, but cannot technically prevent, copying by non-compliant software.");
        Ok(vec![
            ("permissions".to_string(), self.permissions.describe()),
            ("opensWithPassword".to_string(), Value::from(self.opens_with_password)),
            ("files".to_string(), Value::from(files)),
            ("encryption".to_string(), Value::from(self.algorithm.label())),
        ])
    }
}
