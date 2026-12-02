//! Reading the options of a job, with the same rules and messages as the engine this one replaces.

use crate::error::{EngineError, Outcome};
use crate::value::Value;

/// The options of a job as they arrive: names and plain values.
pub type Options = [(String, Value)];

fn find<'a>(options: &'a Options, key: &str) -> Option<&'a Value> {
    options.iter().find(|(name, _)| name == key).map(|(_, value)| value).filter(|value| !matches!(value, Value::Null))
}

/// A text option. Anything that is not text is turned into text; a list of choices is enforced.
pub fn opt_str(options: &Options, key: &str, default: &str, choices: Option<&[&str]>, max_length: usize) -> Outcome<String> {
    let value = match find(options, key) {
        None => default.to_string(),
        Some(Value::Text(text)) => text.clone(),
        Some(Value::Bool(flag)) => if *flag { "True" } else { "False" }.to_string(),
        Some(Value::Int(number)) => number.to_string(),
        Some(Value::Float(number)) => number.to_string(),
        Some(other) => other.to_json(),
    };
    if value.chars().count() > max_length {
        return Err(EngineError::invalid(format!("The value for “{key}” is too long.")));
    }
    if let Some(choices) = choices {
        if !choices.contains(&value.as_str()) {
            return Err(EngineError::invalid(format!("“{value}” is not a valid choice for “{key}”.")));
        }
    }
    Ok(value)
}

/// A yes/no option: true, non-zero numbers and the words "1", "true", "yes", "on" count as yes.
pub fn opt_bool(options: &Options, key: &str, default: bool) -> bool {
    match find(options, key) {
        None => default,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Int(number)) => *number != 0,
        Some(Value::Float(number)) => *number != 0.0,
        Some(Value::Text(text)) => matches!(text.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"),
        Some(Value::List(items)) => !items.is_empty(),
        Some(Value::Map(entries)) => !entries.is_empty(),
        Some(Value::Null) => default,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(entries: &[(&str, Value)]) -> Vec<(String, Value)> {
        entries.iter().map(|(key, value)| (key.to_string(), value.clone())).collect()
    }

    #[test]
    fn text_options_follow_the_old_rules() {
        let given = options(&[("mode", Value::from("fast")), ("count", Value::Int(3)), ("empty", Value::Null)]);
        assert_eq!(opt_str(&given, "mode", "slow", Some(&["fast", "slow"]), 20).unwrap(), "fast");
        assert_eq!(opt_str(&given, "missing", "slow", Some(&["fast", "slow"]), 20).unwrap(), "slow");
        assert_eq!(opt_str(&given, "empty", "slow", None, 20).unwrap(), "slow");
        assert_eq!(opt_str(&given, "count", "", None, 20).unwrap(), "3");
        let wrong = opt_str(&given, "mode", "slow", Some(&["slow"]), 20).unwrap_err();
        assert_eq!(wrong.code, "INVALID_OPTIONS");
        assert_eq!(wrong.message, "“fast” is not a valid choice for “mode”.");
        assert_eq!(opt_str(&given, "mode", "", None, 3).unwrap_err().message, "The value for “mode” is too long.");
    }

    #[test]
    fn yes_no_options_follow_the_old_rules() {
        let given = options(&[("a", Value::Bool(true)), ("b", Value::from(" Yes ")), ("c", Value::from("no")), ("d", Value::Int(0))]);
        assert!(opt_bool(&given, "a", false));
        assert!(opt_bool(&given, "b", false));
        assert!(!opt_bool(&given, "c", true));
        assert!(!opt_bool(&given, "d", true));
        assert!(opt_bool(&given, "missing", true));
    }
}
