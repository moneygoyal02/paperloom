//! Reading the options of a job, with the same rules and messages as the engine this one replaces.

use crate::error::{EngineError, Outcome};
use crate::value::Value;

/// The options of a job as they arrive: names and plain values.
pub type Options = [(String, Value)];

/// The value of an option, unless it is missing or null.
pub fn find<'a>(options: &'a Options, key: &str) -> Option<&'a Value> {
    options.iter().find(|(name, _)| name == key).map(|(_, value)| value).filter(|value| !matches!(value, Value::Null))
}

/// The entries of a value that is a set of named values; nothing for any other value.
pub fn entries(value: Option<&Value>) -> &Options {
    match value {
        Some(Value::Map(entries)) => entries,
        _ => &[],
    }
}

/// The items of a value that is a list; nothing for any other value.
pub fn items(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::List(items)) => items,
        _ => &[],
    }
}

/// A value as the text the old engine would have made of it (`str(value)` there).
pub fn as_text(value: &Value) -> String {
    match value {
        Value::Text(text) => text.clone(),
        Value::Bool(flag) => if *flag { "True" } else { "False" }.to_string(),
        Value::Int(number) => number.to_string(),
        Value::Float(number) => {
            if number.fract() == 0.0 && number.is_finite() {
                format!("{number:.1}")
            } else {
                number.to_string()
            }
        }
        Value::Null => "None".to_string(),
        other => other.to_json(),
    }
}

/// A whole number from a value that holds one, as a number or as text; anything else counts as `default`.
pub fn as_int(value: Option<&Value>, default: i64) -> i64 {
    match value {
        Some(Value::Int(number)) => *number,
        Some(Value::Float(number)) if number.is_finite() => *number as i64,
        Some(Value::Bool(flag)) => i64::from(*flag),
        Some(Value::Text(text)) => text.trim().parse().unwrap_or(default),
        _ => default,
    }
}

/// A number the way `%g` writes it: six significant digits, no trailing zeros.
fn general(number: f64) -> String {
    if number == 0.0 {
        return "0".to_string();
    }
    let exponent = number.abs().log10().floor() as i32;
    if !(-4..6).contains(&exponent) {
        let mantissa = number / 10f64.powi(exponent);
        let mut digits = format!("{mantissa:.5}");
        while digits.ends_with('0') {
            digits.pop();
        }
        if digits.ends_with('.') {
            digits.pop();
        }
        return format!("{digits}e{}{:02}", if exponent < 0 { '-' } else { '+' }, exponent.abs());
    }
    let decimals = (5 - exponent).max(0) as usize;
    let mut digits = format!("{number:.decimals$}");
    if digits.contains('.') {
        while digits.ends_with('0') {
            digits.pop();
        }
        if digits.ends_with('.') {
            digits.pop();
        }
    }
    digits
}

/// A number option, within its bounds. Text that reads as a number is accepted.
pub fn opt_float(options: &Options, key: &str, default: f64, minimum: Option<f64>, maximum: Option<f64>) -> Outcome<f64> {
    let not_a_number = || EngineError::invalid(format!("“{key}” must be a number."));
    let number = match find(options, key) {
        None => default,
        Some(Value::Int(number)) => *number as f64,
        Some(Value::Float(number)) => *number,
        Some(Value::Bool(flag)) => f64::from(u8::from(*flag)),
        Some(Value::Text(text)) if text.is_empty() => default,
        Some(Value::Text(text)) => text.trim().parse::<f64>().map_err(|_| not_a_number())?,
        Some(_) => return Err(not_a_number()),
    };
    if !number.is_finite() {
        return Err(EngineError::invalid(format!("“{key}” must be a finite number.")));
    }
    if let Some(minimum) = minimum.filter(|minimum| number < *minimum) {
        return Err(EngineError::invalid(format!("“{key}” must be at least {}.", general(minimum))));
    }
    if let Some(maximum) = maximum.filter(|maximum| number > *maximum) {
        return Err(EngineError::invalid(format!("“{key}” must be at most {}.", general(maximum))));
    }
    Ok(number)
}

/// A whole-number option: the number option, rounded (a half goes to the even neighbour).
pub fn opt_int(options: &Options, key: &str, default: i64, minimum: i64, maximum: i64) -> Outcome<i64> {
    let number = opt_float(options, key, default as f64, Some(minimum as f64), Some(maximum as f64))?;
    Ok(number.round_ties_even() as i64)
}

/// A colour written as `#rgb` or `#rrggbb`, or as three numbers from 0 to 1. "none" gives no colour.
pub fn parse_color(value: Option<&Value>, default: Option<[f64; 3]>) -> Outcome<Option<[f64; 3]>> {
    let text = match value {
        None => return Ok(default),
        Some(Value::Text(text)) if text.is_empty() => return Ok(default),
        Some(Value::List(parts)) if parts.len() == 3 => {
            let mut colour = [0.0; 3];
            for (channel, part) in colour.iter_mut().zip(parts) {
                *channel = match part {
                    Value::Int(number) => *number as f64,
                    Value::Float(number) => *number,
                    _ => return Err(EngineError::invalid("A colour needs three numbers.")),
                }
                .clamp(0.0, 1.0);
            }
            return Ok(Some(colour));
        }
        Some(other) => as_text(other).trim().to_lowercase(),
    };
    if text == "none" || text == "transparent" {
        return Ok(None);
    }
    let digits = text.strip_prefix('#').unwrap_or(&text);
    let valid = (digits.len() == 3 || digits.len() == 6) && digits.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !valid {
        let shown = value.map(as_text).unwrap_or_default();
        return Err(EngineError::invalid(format!("“{shown}” is not a valid colour. Use the form #RRGGBB.")));
    }
    let expanded: String = if digits.len() == 3 { digits.chars().flat_map(|digit| [digit, digit]).collect() } else { digits.to_string() };
    let channel = |position: usize| f64::from(u8::from_str_radix(&expanded[position..position + 2], 16).unwrap_or(0)) / 255.0;
    Ok(Some([channel(0), channel(2), channel(4)]))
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
    fn number_and_colour_options_follow_the_old_rules() {
        let given = options(&[
            ("size", Value::from("12.5")),
            ("angle", Value::Int(90)),
            ("half", Value::Float(2.5)),
            ("empty", Value::from("")),
            ("word", Value::from("big")),
            ("list", Value::List(vec![])),
        ]);
        assert_eq!(opt_float(&given, "size", 1.0, Some(4.0), Some(120.0)).unwrap(), 12.5);
        assert_eq!(opt_float(&given, "empty", 7.0, None, None).unwrap(), 7.0);
        assert_eq!(opt_float(&given, "missing", 7.0, None, None).unwrap(), 7.0);
        assert_eq!(opt_float(&given, "word", 1.0, None, None).unwrap_err().message, "“word” must be a number.");
        assert_eq!(opt_float(&given, "list", 1.0, None, None).unwrap_err().message, "“list” must be a number.");
        assert_eq!(opt_float(&given, "size", 1.0, Some(20.0), None).unwrap_err().message, "“size” must be at least 20.");
        assert_eq!(opt_float(&given, "size", 1.0, None, Some(0.05)).unwrap_err().message, "“size” must be at most 0.05.");
        assert_eq!(opt_float(&given, "angle", 1.0, None, Some(-1_000_000.0)).unwrap_err().message, "“angle” must be at most -1e+06.");
        assert_eq!(opt_int(&given, "angle", 0, -270, 270).unwrap(), 90);
        assert_eq!(opt_int(&given, "half", 0, 0, 10).unwrap(), 2, "a half goes to the even neighbour");

        assert_eq!(parse_color(Some(&Value::from("#F00")), None).unwrap(), Some([1.0, 0.0, 0.0]));
        assert_eq!(parse_color(Some(&Value::from("0000ff")), None).unwrap(), Some([0.0, 0.0, 1.0]));
        assert_eq!(parse_color(Some(&Value::from("none")), Some([0.5; 3])).unwrap(), None);
        assert_eq!(parse_color(None, Some([0.5; 3])).unwrap(), Some([0.5; 3]));
        assert_eq!(parse_color(Some(&Value::from("reddish")), None).unwrap_err().message, "“reddish” is not a valid colour. Use the form #RRGGBB.");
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
