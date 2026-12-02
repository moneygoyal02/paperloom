//! Errors a visitor can act on: a code the interface knows and a sentence it can show.

use crate::value::Value;

#[derive(Debug, Clone)]
pub struct EngineError {
    /// One of the codes the interface already handles: `PASSWORD_REQUIRED`, `WRONG_PASSWORD`,
    /// `CORRUPT_FILE`, `INVALID_OPTIONS`, `LIMIT_EXCEEDED`, `NOTHING_TO_DO`, `INTERNAL`.
    pub code: &'static str,
    pub message: String,
    pub detail: Vec<(String, Value)>,
}

pub type Outcome<T> = Result<T, EngineError>;

impl EngineError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), detail: Vec::new() }
    }

    pub fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.detail.push((key.to_string(), value.into()));
        self
    }

    /// Something the engine did not expect. The reason is kept for the developer, not shown as is.
    pub fn internal(reason: impl std::fmt::Display) -> Self {
        Self::new(
            "INTERNAL",
            "Something went wrong while processing this file. It may be damaged or use an unsupported feature.",
        )
        .with("reason", reason.to_string())
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("INVALID_OPTIONS", message)
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}
