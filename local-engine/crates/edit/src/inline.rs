//! Pictures that arrive inside the description of a job: a signature that was drawn in the
//! browser comes as a "data URL", its file written out as text.
//!
//! The tools take pictures one way only - as files that were handed in beside the job, by a
//! name. So whoever runs a job takes such pictures out of the description first (`take`), hands
//! each in under a name of its own, and the elements name it like any other picture. In the
//! browser the worker does this, in its own language; the native program uses this.

use std::collections::BTreeSet;

use paperloom_core::{EngineError, Outcome, Value};

use crate::elements::{truthy, Element};

/// A picture inside a job is at most this large; a larger one is to be handed in as a file.
pub const MAX_INLINE_BYTES: usize = 8 * 1024 * 1024;

/// The name such a picture has in answers: it has no file name.
pub const INLINE_NAME: &str = "image";

/// A picture that was taken out of the description of a job.
pub struct Inline {
    /// The name its elements know it by now.
    pub key: String,
    /// The file, or why there is none.
    pub bytes: Outcome<Vec<u8>>,
}

/// The file inside a data URL of a picture, still as text; nothing for anything else.
fn written_file(address: &str) -> Option<&str> {
    let rest = address.strip_prefix("data:image/")?;
    let (kind, file) = rest.split_once(";base64,")?;
    (matches!(kind, "png" | "jpeg" | "jpg" | "webp" | "gif") && !file.is_empty()).then_some(file)
}

/// Read a file written in base 64. Characters that are not part of the writing are passed
/// over, as the engine this one replaces did; a text that cannot be a whole file is refused.
pub fn decode(text: &str) -> Option<Vec<u8>> {
    let mut bytes = Vec::with_capacity(text.len() / 4 * 3 + 3);
    let (mut held, mut count) = (0u32, 0u32);
    for character in text.bytes() {
        let six = match character {
            b'A'..=b'Z' => character - b'A',
            b'a'..=b'z' => character - b'a' + 26,
            b'0'..=b'9' => character - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };
        held = (held << 6) | u32::from(six);
        count += 1;
        if count == 4 {
            bytes.extend_from_slice(&held.to_be_bytes()[1..]);
            (held, count) = (0, 0);
        }
    }
    match count {
        0 => {}
        2 => bytes.push((held >> 4) as u8),
        3 => bytes.extend_from_slice(&[(held >> 10) as u8, (held >> 2) as u8]),
        // One character more than whole groups of four cannot be the end of a file.
        _ => return None,
    }
    Some(bytes)
}

/// Take the pictures out of the elements of a job. Every element that carried one names it
/// afterwards (`asset`); the same picture carried by several elements is taken once.
pub fn take(options: &mut [(String, Value)]) -> Vec<Inline> {
    let Some((_, Value::List(elements))) = options.iter_mut().find(|(key, _)| key == "elements") else { return Vec::new() };
    let mut taken_names: BTreeSet<String> = elements
        .iter()
        .filter_map(|element| match element {
            Value::Map(entries) => Some(Element(entries).text("asset")),
            _ => None,
        })
        .collect();
    let mut taken: Vec<(String, Inline)> = Vec::new();
    for element in elements.iter_mut() {
        let Value::Map(entries) = element else { continue };
        let read = Element(entries);
        if read.kind() != "image" || read.truthy("asset") || !truthy(read.get("dataUrl")) {
            continue;
        }
        let address = read.text("dataUrl");
        if written_file(&address).is_none() {
            // Not a picture: the tool finds the element without one, and says so.
            continue;
        }
        let key = match taken.iter().find(|(known, _)| *known == address) {
            Some((_, inline)) => inline.key.clone(),
            None => {
                let key = (1..).map(|number| format!("inline-{number}")).find(|name| !taken_names.contains(name)).unwrap_or_default();
                taken_names.insert(key.clone());
                let file = written_file(&address).unwrap_or_default();
                let bytes = if file.len() > MAX_INLINE_BYTES * 4 / 3 + 16 {
                    Err(EngineError::new("LIMIT_EXCEEDED", "An inline image is too large. Upload it as a file instead."))
                } else {
                    decode(file).ok_or_else(|| EngineError::invalid("An image element contains invalid image data."))
                };
                taken.push((address.clone(), Inline { key: key.clone(), bytes }));
                key
            }
        };
        entries.retain(|(name, _)| name != "dataUrl" && name != "asset");
        entries.push(("asset".to_string(), Value::from(key)));
    }
    taken.into_iter().map(|(_, inline)| inline).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_written_as_text_are_read_back() {
        assert_eq!(decode("SGVsbG8=").unwrap(), b"Hello");
        assert_eq!(decode("SGVsbG8").unwrap(), b"Hello", "the padding may be missing");
        assert_eq!(decode("SGVs\nbG8h").unwrap(), b"Hello!");
        assert_eq!(decode("AAAA").unwrap(), [0, 0, 0]);
        assert_eq!(decode("+/8=").unwrap(), [0xFB, 0xFF]);
        assert_eq!(decode("").unwrap(), b"");
        assert!(decode("SGVsb").is_none());
    }

    fn image(entries: Vec<(&str, Value)>) -> Value {
        let mut all = vec![("type".to_string(), Value::from("image")), ("page".to_string(), Value::Int(1))];
        all.extend(entries.into_iter().map(|(key, value)| (key.to_string(), value)));
        Value::Map(all)
    }

    fn asset_of(element: &Value) -> Option<String> {
        match element {
            Value::Map(entries) => Some(Element(entries).text("asset")).filter(|key| !key.is_empty()),
            _ => None,
        }
    }

    #[test]
    fn pictures_inside_a_job_become_pictures_beside_it() {
        let signature = "data:image/png;base64,SGVsbG8=";
        let mut options = vec![(
            "elements".to_string(),
            Value::List(vec![
                image(vec![("dataUrl", Value::from(signature))]),
                image(vec![("asset", Value::from("inline-1"))]),
                image(vec![("dataUrl", Value::from(signature))]),
                image(vec![("dataUrl", Value::from("data:image/jpeg;base64,AAAAA"))]),
                image(vec![("dataUrl", Value::from("data:text/plain;base64,SGVsbG8="))]),
                Value::Map(vec![("type".to_string(), Value::from("text")), ("dataUrl".to_string(), Value::from(signature))]),
            ]),
        )];
        let taken = take(&mut options);
        // The first name is in use already; the same picture is taken once.
        assert_eq!(taken.iter().map(|inline| inline.key.as_str()).collect::<Vec<_>>(), vec!["inline-2", "inline-3"]);
        assert_eq!(taken[0].bytes.as_ref().unwrap(), b"Hello");
        assert_eq!(taken[1].bytes.as_ref().unwrap_err().message, "An image element contains invalid image data.");
        let Value::List(elements) = &options[0].1 else { panic!("the elements are a list") };
        assert_eq!(elements.iter().map(asset_of).collect::<Vec<_>>(), vec![Some("inline-2".to_string()), Some("inline-1".to_string()), Some("inline-2".to_string()), Some("inline-3".to_string()), None, None]);
        // What is not a picture stays where it is, for the tool to answer.
        let Value::Map(left) = &elements[4] else { panic!("an element") };
        assert!(left.iter().any(|(key, _)| key == "dataUrl"));
        assert!(take(&mut []).is_empty());
    }

    #[test]
    fn a_picture_too_large_to_travel_inside_a_job_is_refused() {
        let large = format!("data:image/png;base64,{}", "A".repeat(MAX_INLINE_BYTES * 4 / 3 + 20));
        let mut options = vec![("elements".to_string(), Value::List(vec![image(vec![("dataUrl", Value::from(large))])]))];
        let taken = take(&mut options);
        assert_eq!(taken[0].bytes.as_ref().unwrap_err().code, "LIMIT_EXCEEDED");
    }
}
