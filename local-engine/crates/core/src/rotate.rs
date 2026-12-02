//! Rotate PDF: pages turned by quarter turns - all of them, the upright or the wide ones, or chosen pages.

use std::collections::BTreeMap;

use crate::error::{EngineError, Outcome};
use crate::options::{as_int, entries, find, items, opt_int, opt_str, Options};
use crate::pages::{parse_pages, rotation, visible_size};
use crate::session::Context;
use crate::tools::{Each, File};
use crate::Value;

#[derive(Clone, Copy, PartialEq)]
enum Scope {
    All,
    Portrait,
    Landscape,
    Pages,
}

pub struct Rotate {
    angle: i64,
    scope: Scope,
    /// The page list for the scope "pages", as it was typed.
    pages: Option<Value>,
    /// Turns for single pages: (file counted from 0, page counted from 1) and the angle. When there
    /// are any, nothing else is turned.
    explicit: Option<BTreeMap<(i64, i64), i64>>,
    rotated: usize,
    done: usize,
}

impl Rotate {
    pub fn new(options: &Options) -> Outcome<Self> {
        let angle = opt_int(options, "angle", 90, -270, 270)?.rem_euclid(360);
        if angle % 90 != 0 {
            return Err(EngineError::invalid("Rotation must be 90, 180 or 270 degrees."));
        }
        let scope = match opt_str(options, "scope", "all", Some(&["all", "portrait", "landscape", "pages"]), 20)?.as_str() {
            "portrait" => Scope::Portrait,
            "landscape" => Scope::Landscape,
            "pages" => Scope::Pages,
            _ => Scope::All,
        };
        let listed = items(find(options, "rotations"));
        let mut explicit = BTreeMap::new();
        for entry in listed {
            let Value::Map(_) = entry else { continue };
            let entry = entries(Some(entry));
            let delta = as_int(find(entry, "angle"), 0).rem_euclid(360);
            if delta % 90 != 0 {
                return Err(EngineError::invalid("Rotation must be in steps of 90 degrees."));
            }
            explicit.insert((as_int(find(entry, "file"), 0), as_int(find(entry, "page"), 0)), delta);
        }
        Ok(Self { angle, scope, pages: find(options, "pages").cloned(), explicit: (!listed.is_empty()).then_some(explicit), rotated: 0, done: 0 })
    }
}

impl Each for Rotate {
    fn suffix(&self) -> &'static str {
        "-rotated"
    }

    fn change(&mut self, cx: &mut Context, file: &mut File) -> Outcome<Option<Vec<(String, Value)>>> {
        let count = file.page_count();
        let chosen = match (self.scope, &self.explicit) {
            (Scope::Pages, None) => parse_pages(self.pages.as_ref(), count, "pages")?,
            _ => Vec::new(),
        };
        let pages = file.opened.pages.clone();
        let index = file.index as i64;
        let mut rotated = 0;
        for (position, &page) in pages.iter().enumerate() {
            let document = file.document();
            let delta = match &self.explicit {
                Some(explicit) => explicit.get(&(index, position as i64 + 1)).copied().unwrap_or(0),
                None => {
                    let (width, height) = visible_size(document, page);
                    let upright = height >= width;
                    let meant = match self.scope {
                        Scope::All => true,
                        Scope::Portrait => upright,
                        Scope::Landscape => !upright,
                        Scope::Pages => chosen.contains(&position),
                    };
                    if meant {
                        self.angle
                    } else {
                        0
                    }
                }
            };
            if delta != 0 {
                let turned = (rotation(document, page) + delta).rem_euclid(360);
                document.get_dictionary_mut(page).map_err(EngineError::internal)?.set("Rotate", turned);
                rotated += 1;
            }
        }
        self.rotated += rotated;
        self.done += 1;
        let total = cx.expected.max(self.done);
        cx.progress(0.95 * self.done as f64 / total as f64, &format!("Rotated {} of {} files", self.done, total));
        Ok(Some(vec![("rotated".to_string(), Value::from(rotated))]))
    }

    fn end(&mut self, _cx: &mut Context, files: usize) -> Outcome<Vec<(String, Value)>> {
        if self.rotated == 0 {
            return Err(EngineError::new("NOTHING_TO_DO", "No pages match these rotation settings, so nothing was changed."));
        }
        Ok(vec![("rotatedPages".to_string(), Value::from(self.rotated)), ("files".to_string(), Value::from(files))])
    }
}
