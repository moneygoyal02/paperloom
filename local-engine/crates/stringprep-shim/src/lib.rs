//! A stand-in for the crate `stringprep`, with the one thing the PDF library and the engine use of
//! it: `saslprep`, which prepares a password for AES-256.
//!
//! - A password of printable ASCII characters is returned as it is. That is what SASLprep does
//!   with it, and it needs no tables.
//! - Any other password needs the real implementation. A build with the feature `full` has it
//!   (`real`, a copy of stringprep 0.1.5). A build without it - the engine every visitor fetches -
//!   asks the function that was registered at run time (`set_preparer`); until there is one, it
//!   fails and remembers that it was wanted (`take_wanted`). The browser build of the engine looks
//!   at that after a job, fetches the module with the real implementation and runs the job again.

use std::borrow::Cow;
use std::fmt;
#[cfg(not(feature = "full"))]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(not(feature = "full"))]
use std::sync::Mutex;

#[cfg(feature = "full")]
#[allow(missing_docs, dead_code, clippy::all)]
pub mod real;

/// Prepares a password with SASLprep, or says that it must not be used.
pub type Preparer = fn(&str) -> Result<String, ()>;

/// Why a text could not be prepared.
#[derive(Debug)]
pub enum Error {
    /// The text has characters a password must not have, or mixes writing directions in a way
    /// SASLprep forbids.
    Prohibited,
    /// The text needs the full implementation, and it is not there yet.
    NotLoaded,
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Error::Prohibited => write!(formatter, "the text has characters that are not allowed"),
            Error::NotLoaded => write!(formatter, "the text cannot be prepared before the full implementation has been loaded"),
        }
    }
}

impl std::error::Error for Error {}

#[cfg(not(feature = "full"))]
static PREPARER: Mutex<Option<Preparer>> = Mutex::new(None);
#[cfg(not(feature = "full"))]
static WANTED: AtomicBool = AtomicBool::new(false);

/// Register the full implementation. Without the feature `full`, texts beyond plain ASCII are
/// prepared by it from then on; with the feature there is nothing to register.
pub fn set_preparer(preparer: Preparer) {
    #[cfg(not(feature = "full"))]
    {
        *PREPARER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(preparer);
    }
    #[cfg(feature = "full")]
    {
        let _ = preparer;
    }
}

/// True when a text could not be prepared since this was last asked, because the full
/// implementation was not there. What was done with that text is not to be trusted.
pub fn take_wanted() -> bool {
    #[cfg(not(feature = "full"))]
    {
        WANTED.swap(false, Ordering::SeqCst)
    }
    #[cfg(feature = "full")]
    {
        false
    }
}

/// Prepares a text with the SASLprep profile of the stringprep algorithm (RFC 4013).
pub fn saslprep(text: &str) -> Result<Cow<'_, str>, Error> {
    // Printable ASCII: SASLprep maps nothing, normalises nothing and prohibits nothing.
    if text.bytes().all(|byte| (0x20..0x7F).contains(&byte)) {
        return Ok(Cow::Borrowed(text));
    }
    #[cfg(feature = "full")]
    {
        real::saslprep(text).map_err(|_| Error::Prohibited)
    }
    #[cfg(not(feature = "full"))]
    {
        let preparer = *PREPARER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match preparer {
            Some(prepare) => prepare(text).map(Cow::Owned).map_err(|()| Error::Prohibited),
            None => {
                WANTED.store(true, Ordering::SeqCst);
                Err(Error::NotLoaded)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_passwords_pass_as_they_are() {
        assert!(matches!(saslprep("Tr0ub4dor&3 ~"), Ok(Cow::Borrowed("Tr0ub4dor&3 ~"))));
        assert!(matches!(saslprep(""), Ok(Cow::Borrowed(""))));
    }

    #[cfg(feature = "full")]
    #[test]
    fn other_passwords_are_prepared_like_the_published_crate_does() {
        // The examples of RFC 4013, section 3.
        assert_eq!(saslprep("I\u{00AD}X").unwrap(), "IX");
        assert_eq!(saslprep("\u{00AA}").unwrap(), "a");
        assert_eq!(saslprep("\u{2168}").unwrap(), "IX");
        assert!(saslprep("\u{0007}").is_err());
        assert!(saslprep("\u{0627}\u{0031}").is_err());
        // A letter and a combining accent become one character.
        assert_eq!(saslprep("e\u{0301}").unwrap(), "\u{00E9}");
        assert_eq!(saslprep("пароль-密码").unwrap(), "пароль-密码");
        assert!(!take_wanted());
    }

    #[cfg(not(feature = "full"))]
    #[test]
    fn other_passwords_wait_for_the_full_implementation() {
        assert!(matches!(saslprep("пароль"), Err(Error::NotLoaded)));
        assert!(take_wanted());
        assert!(!take_wanted(), "asking resets it");
        // Control characters are for the full implementation to refuse.
        assert!(matches!(saslprep("a\u{0007}"), Err(Error::NotLoaded)));
        assert!(take_wanted());

        fn upper(text: &str) -> Result<String, ()> {
            if text.contains('\u{0007}') {
                Err(())
            } else {
                Ok(text.to_uppercase())
            }
        }
        set_preparer(upper);
        assert_eq!(saslprep("пароль").unwrap(), "ПАРОЛЬ");
        assert!(matches!(saslprep("a\u{0007}"), Err(Error::Prohibited)));
        assert!(!take_wanted());
    }
}
