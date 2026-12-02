//! Prepares a password that has characters beyond plain ASCII.
//!
//! AES-256 protection (PDF 2.0) wants a password prepared with SASLprep: an "é" typed as one
//! character and an "é" typed as "e" plus an accent have to give the same key, in every program.
//! That needs the Unicode tables for normalisation, which are larger than the rest of this is
//! worth to most visitors: nearly every password is plain ASCII, and is prepared without them.
//! So the tables are this module, which is fetched when a password turns out to need it.

pub const SASLPREP_VERSION: &str = concat!("paperloom-saslprep ", env!("CARGO_PKG_VERSION"));

/// Prepare a password, or say that it has characters a password must not have.
pub fn prepare(password: &str) -> Result<String, ()> {
    stringprep::saslprep(password).map(|prepared| prepared.into_owned()).map_err(|_| ())
}

// --------------------------------------------------------------------------- browser interface

#[cfg(target_arch = "wasm32")]
mod browser {
    use wasm_bindgen::prelude::*;

    /// Prepare a password. Fails with the text `prohibited`.
    #[wasm_bindgen(js_name = saslprep)]
    pub fn saslprep(password: &str) -> Result<String, JsValue> {
        super::prepare(password).map_err(|()| JsValue::from_str("prohibited"))
    }

    #[wasm_bindgen(js_name = saslprepVersion)]
    pub fn saslprep_version() -> String {
        super::SASLPREP_VERSION.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords_are_normalised_or_refused() {
        assert_eq!(prepare("plain").unwrap(), "plain");
        assert_eq!(prepare("e\u{0301}").unwrap(), "\u{00E9}");
        assert_eq!(prepare("\u{2168}").unwrap(), "IX");
        assert!(prepare("\u{0007}").is_err());
    }
}
