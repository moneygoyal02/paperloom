//! A small value type for statistics and error details, written out as JSON.
//!
//! The engine reports a handful of numbers, flags and labels with every result. Keeping this type
//! here, instead of a JSON library, keeps the browser module small.

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Text(String),
    List(Vec<Value>),
    Map(Vec<(String, Value)>),
}

impl Value {
    /// The value as JSON. Keys keep the order they were added in, so the text is reproducible.
    pub fn to_json(&self) -> String {
        let mut text = String::new();
        self.write_json(&mut text);
        text
    }

    fn write_json(&self, text: &mut String) {
        match self {
            Value::Null => text.push_str("null"),
            Value::Bool(flag) => text.push_str(if *flag { "true" } else { "false" }),
            Value::Int(number) => text.push_str(&number.to_string()),
            Value::Float(number) => {
                if number.is_finite() {
                    text.push_str(&number.to_string());
                } else {
                    text.push_str("null");
                }
            }
            Value::Text(content) => write_json_string(content, text),
            Value::List(items) => {
                text.push('[');
                for (position, item) in items.iter().enumerate() {
                    if position > 0 {
                        text.push(',');
                    }
                    item.write_json(text);
                }
                text.push(']');
            }
            Value::Map(entries) => write_json_map(entries, text),
        }
    }
}

/// A list of named values as a JSON object.
pub fn map_to_json(entries: &[(String, Value)]) -> String {
    let mut text = String::new();
    write_json_map(entries, &mut text);
    text
}

fn write_json_map(entries: &[(String, Value)], text: &mut String) {
    text.push('{');
    for (position, (key, value)) in entries.iter().enumerate() {
        if position > 0 {
            text.push(',');
        }
        write_json_string(key, text);
        text.push(':');
        value.write_json(text);
    }
    text.push('}');
}

fn write_json_string(content: &str, text: &mut String) {
    text.push('"');
    for character in content.chars() {
        match character {
            '"' => text.push_str("\\\""),
            '\\' => text.push_str("\\\\"),
            '\n' => text.push_str("\\n"),
            '\r' => text.push_str("\\r"),
            '\t' => text.push_str("\\t"),
            control if (control as u32) < 0x20 => text.push_str(&format!("\\u{:04x}", control as u32)),
            other => text.push(other),
        }
    }
    text.push('"');
}

impl From<bool> for Value {
    fn from(flag: bool) -> Self {
        Value::Bool(flag)
    }
}

impl From<i64> for Value {
    fn from(number: i64) -> Self {
        Value::Int(number)
    }
}

impl From<usize> for Value {
    fn from(number: usize) -> Self {
        Value::Int(number as i64)
    }
}

impl From<u32> for Value {
    fn from(number: u32) -> Self {
        Value::Int(number as i64)
    }
}

impl From<f64> for Value {
    fn from(number: f64) -> Self {
        Value::Float(number)
    }
}

impl From<&str> for Value {
    fn from(content: &str) -> Self {
        Value::Text(content.to_string())
    }
}

impl From<String> for Value {
    fn from(content: String) -> Self {
        Value::Text(content)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_reproducible_json() {
        let value = Value::Map(vec![
            ("pages".to_string(), Value::Int(5)),
            ("name".to_string(), Value::Text("a \"quoted\"\nline".to_string())),
            ("flags".to_string(), Value::List(vec![Value::Bool(true), Value::Null, Value::Float(0.5)])),
        ]);
        assert_eq!(value.to_json(), r#"{"pages":5,"name":"a \"quoted\"\nline","flags":[true,null,0.5]}"#);
    }
}
