//! The elements of a job, read with the rules and the answers of the engine this one replaces.
//!
//! An element says where it goes in parts of the page as it is shown - 0 to 1 from the top left
//! corner - and how large things are in points.

use paperloom_core::lopdf::{Document, ObjectId};
use paperloom_core::options::{as_int, as_text, parse_color};
use paperloom_core::pages::{crop_box, Rect};
use paperloom_core::{EngineError, Outcome, Value};

/// A job places at most this many elements.
pub const MAX_ELEMENTS: usize = 3000;
/// A text box holds at most this many characters.
pub const MAX_TEXT: usize = 20_000;
/// The drawings of one element have at most this many points.
pub const MAX_POINTS: usize = 200_000;

/// What the old engine took for "given": nothing, an empty text, zero and "no" are not.
pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Int(number)) => *number != 0,
        Some(Value::Float(number)) => *number != 0.0,
        Some(Value::Text(text)) => !text.is_empty(),
        Some(Value::List(items)) => !items.is_empty(),
        Some(Value::Map(entries)) => !entries.is_empty(),
    }
}

fn invalid_point() -> EngineError {
    EngineError::invalid("A drawing contains an invalid point.")
}

/// A coordinate of a point: a number, or text that reads as one.
pub fn coordinate(value: Option<&Value>) -> Outcome<f64> {
    let number = match value {
        Some(Value::Int(number)) => *number as f64,
        Some(Value::Float(number)) => *number,
        Some(Value::Bool(flag)) => f64::from(u8::from(*flag)),
        Some(Value::Text(text)) => text.trim().parse::<f64>().map_err(|_| invalid_point())?,
        _ => return Err(invalid_point()),
    };
    if number.is_finite() {
        Ok(number)
    } else {
        Err(invalid_point())
    }
}

/// One element as it came: named values.
#[derive(Clone, Copy)]
pub struct Element<'a>(pub &'a [(String, Value)]);

impl<'a> Element<'a> {
    /// The value under `key`, unless it is missing or null.
    pub fn get(&self, key: &str) -> Option<&'a Value> {
        self.0.iter().find(|(name, _)| name == key).map(|(_, value)| value).filter(|value| !matches!(value, Value::Null))
    }

    /// What kind of element this is, as it would be named in an answer.
    pub fn kind(&self) -> String {
        self.get("type").map(as_text).unwrap_or_else(|| "None".to_string())
    }

    pub fn truthy(&self, key: &str) -> bool {
        truthy(self.get(key))
    }

    /// A text of the element; nothing given is an empty text.
    pub fn text(&self, key: &str) -> String {
        match self.get(key) {
            value if truthy(value) => value.map(as_text).unwrap_or_default(),
            _ => String::new(),
        }
    }

    /// The page the element goes on, counted from 1; 0 for anything that is not a number.
    pub fn page(&self) -> i64 {
        as_int(self.get("page"), 0)
    }

    /// A number of the element, brought into its bounds. Text that reads as a number is taken.
    pub fn number(&self, key: &str, default: f64, minimum: f64, maximum: f64) -> Outcome<f64> {
        let wrong = || EngineError::invalid(format!("An element has an invalid “{key}” value."));
        let number = match self.get(key) {
            None => default,
            Some(Value::Int(number)) => *number as f64,
            Some(Value::Float(number)) => *number,
            Some(Value::Bool(flag)) => f64::from(u8::from(*flag)),
            Some(Value::Text(text)) if text.is_empty() => default,
            Some(Value::Text(text)) => text.trim().parse::<f64>().map_err(|_| wrong())?,
            Some(_) => return Err(wrong()),
        };
        if number.is_nan() {
            return Err(wrong());
        }
        Ok(number.clamp(minimum, maximum))
    }

    /// How much of the element shows through what is under it: 1 is nothing.
    pub fn opacity(&self) -> Outcome<f64> {
        self.number("opacity", 1.0, 0.05, 1.0)
    }

    /// A colour of the element; `default` when none is given, nothing for "none".
    pub fn colour(&self, key: &str, default: Option<[f64; 3]>) -> Outcome<Option<[f64; 3]>> {
        parse_color(self.get(key), default)
    }

    /// The colour of a line: "stroke" where the element has that entry, else "color".
    pub fn stroke(&self, default: [f64; 3]) -> Outcome<Option<[f64; 3]>> {
        let named = self.0.iter().any(|(name, _)| name == "stroke");
        self.colour(if named { "stroke" } else { "color" }, Some(default))
    }

    /// A point of the element, in parts of the page; a coordinate that is not given is 0.
    pub fn point(&self, x: &str, y: &str) -> Outcome<(f64, f64)> {
        let part = |key: &str| match self.get(key) {
            None => Ok(0.0),
            value => coordinate(value),
        };
        Ok((part(x)?, part(y)?))
    }

    /// The freehand lines of the element: lists of points, in parts of the page.
    pub fn strokes(&self) -> Outcome<Vec<Vec<(f64, f64)>>> {
        let Some(Value::List(given)) = self.get("strokes") else { return Ok(Vec::new()) };
        let mut strokes = Vec::new();
        let mut total = 0;
        for stroke in given {
            let Value::List(pairs) = stroke else { continue };
            let mut points = Vec::with_capacity(pairs.len());
            for pair in pairs {
                if let Value::List(parts) = pair {
                    if parts.len() >= 2 {
                        points.push((coordinate(Some(&parts[0]))?, coordinate(Some(&parts[1]))?));
                    }
                }
            }
            total += points.len();
            if total > MAX_POINTS {
                return Err(EngineError::new("LIMIT_EXCEEDED", "A drawing has too many points."));
            }
            if !points.is_empty() {
                strokes.push(points);
            }
        }
        Ok(strokes)
    }
}

/// A page as elements are placed on it: upright, with what a reader shows of it.
#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub crop: Rect,
    pub width: f64,
    pub height: f64,
}

impl Frame {
    /// The frame of a page that is not turned (any more).
    pub fn of(document: &Document, page: ObjectId) -> Self {
        let crop = crop_box(document, page);
        Self { crop, width: crop.width(), height: crop.height() }
    }

    /// Where a place given in parts of the page lies in the page's own coordinates.
    pub fn at(&self, x: f64, y: f64) -> (f64, f64) {
        (self.crop.x0 + x * self.width, self.crop.y1 - y * self.height)
    }

    /// The same for a place given in points from the top left corner.
    pub fn from_shown(&self, x: f64, y: f64) -> (f64, f64) {
        (self.crop.x0 + x, self.crop.y1 - y)
    }

    /// The rectangle of an element, in the page's own coordinates.
    pub fn rect(&self, element: &Element) -> Outcome<Rect> {
        let x = element.number("x", 0.0, -0.5, 1.5)?;
        let y = element.number("y", 0.0, -0.5, 1.5)?;
        let w = element.number("w", 0.0, 0.0, 2.0)?;
        let h = element.number("h", 0.0, 0.0, 2.0)?;
        let (left, top) = self.at(x, y);
        let (right, bottom) = self.at(x + w, y + h);
        Ok(Rect { x0: left, y0: bottom, x1: right, y1: top })
    }

    /// The same rectangle in points from the top left corner of the page as it is shown:
    /// left, top, right, bottom.
    pub fn shown_rect(&self, element: &Element) -> Outcome<(f64, f64, f64, f64)> {
        let x = element.number("x", 0.0, -0.5, 1.5)?;
        let y = element.number("y", 0.0, -0.5, 1.5)?;
        let w = element.number("w", 0.0, 0.0, 2.0)?;
        let h = element.number("h", 0.0, 0.0, 2.0)?;
        Ok((x * self.width, y * self.height, (x + w) * self.width, (y + h) * self.height))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn element(entries: &[(&str, Value)]) -> Vec<(String, Value)> {
        entries.iter().map(|(key, value)| (key.to_string(), value.clone())).collect()
    }

    #[test]
    fn numbers_are_read_like_before() {
        let entries = element(&[("a", Value::Int(7)), ("b", Value::from("2.5")), ("c", Value::from("")), ("d", Value::from("left")), ("e", Value::Null), ("f", Value::Float(f64::NAN))]);
        let read = Element(&entries);
        assert_eq!(read.number("a", 1.0, 0.0, 5.0).unwrap(), 5.0, "brought into its bounds");
        assert_eq!(read.number("b", 1.0, 0.0, 5.0).unwrap(), 2.5);
        assert_eq!(read.number("c", 1.0, 0.0, 5.0).unwrap(), 1.0);
        assert_eq!(read.number("e", 1.0, 0.0, 5.0).unwrap(), 1.0);
        assert_eq!(read.number("missing", 1.0, 0.0, 5.0).unwrap(), 1.0);
        let wrong = read.number("d", 1.0, 0.0, 5.0).unwrap_err();
        assert_eq!((wrong.code, wrong.message.as_str()), ("INVALID_OPTIONS", "An element has an invalid “d” value."));
        assert!(read.number("f", 1.0, 0.0, 5.0).is_err());
    }

    #[test]
    fn texts_pages_and_kinds() {
        let entries = element(&[("type", Value::from("text")), ("page", Value::from("3")), ("text", Value::Int(0)), ("bold", Value::from("yes"))]);
        let read = Element(&entries);
        assert_eq!(read.kind(), "text");
        assert_eq!(read.page(), 3);
        assert_eq!(read.text("text"), "");
        assert!(read.truthy("bold") && !read.truthy("italic"));
        assert_eq!(Element(&[]).kind(), "None");
        assert_eq!(Element(&[]).page(), 0);
    }

    #[test]
    fn a_place_on_the_page() {
        let frame = Frame { crop: Rect { x0: 10.0, y0: 20.0, x1: 610.0, y1: 820.0 }, width: 600.0, height: 800.0 };
        assert_eq!(frame.at(0.0, 0.0), (10.0, 820.0));
        assert_eq!(frame.at(0.5, 0.25), (310.0, 620.0));
        let entries = element(&[("x", Value::Float(0.1)), ("y", Value::Float(0.5)), ("w", Value::Float(0.2)), ("h", Value::Float(0.1))]);
        let rect = frame.rect(&Element(&entries)).unwrap();
        assert!((rect.x0 - 70.0).abs() < 1e-9 && (rect.x1 - 190.0).abs() < 1e-9 && (rect.y1 - 420.0).abs() < 1e-9 && (rect.y0 - 340.0).abs() < 1e-9);
    }

    #[test]
    fn strokes_and_their_limits() {
        let pair = |x: f64, y: f64| Value::List(vec![Value::Float(x), Value::Float(y)]);
        let entries = element(&[("strokes", Value::List(vec![Value::List(vec![pair(0.1, 0.2), pair(0.3, 0.4), Value::from("x")]), Value::from("no"), Value::List(vec![])]))]);
        assert_eq!(Element(&entries).strokes().unwrap(), vec![vec![(0.1, 0.2), (0.3, 0.4)]]);
        let wrong = element(&[("strokes", Value::List(vec![Value::List(vec![Value::List(vec![Value::from("a"), Value::Int(1)])])]))]);
        assert_eq!(Element(&wrong).strokes().unwrap_err().message, "A drawing contains an invalid point.");
        assert!(Element(&[]).strokes().unwrap().is_empty());
    }
}
