//! Layers: a file may keep a part of what its pages draw switched off. What says so stands in
//! the catalog of the file, and pages that go into another document leave the catalog behind.
//! Every tool that makes a document from the pages of another therefore has to bring the
//! statement along - or a reader of the result shows what the file hid.
//!
//! Found in step 3c, by a second reader of the reports of Compare PDF
//! (docs/15-phase-3c-verification.md, section 7); true for the tools of the core since phase 2.

use paperloom_core::lopdf::{dictionary, Document, Object, ObjectId, Stream};
use paperloom_core::{Env, InputFile, Session, Value};

/// A PDF of `pages` pages and one more. Each of the first pages draws a line on a layer the
/// file shows and a line on a layer it keeps switched off; the last page has no layer at all.
/// `everything_off` says it the other way round: every layer is off but the one that is named.
fn layered(pages: usize, label: &str, everything_off: bool) -> Vec<u8> {
    let mut document = Document::with_version("1.7");
    let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let shown = document.add_object(dictionary! { "Type" => "OCG", "Name" => Object::string_literal(format!("Shown {label}")) });
    let hidden = document.add_object(dictionary! { "Type" => "OCG", "Name" => Object::string_literal(format!("Hidden {label}")) });
    let tree = document.new_object_id();
    let mut kids = Vec::new();
    for number in 1..=pages + 1 {
        let (drawing, resources) = if number <= pages {
            (
                format!("/OC /Sh BDC BT /F1 12 Tf 72 700 Td (visible {label} {number}) Tj ET EMC\n/OC /Hi BDC BT /F1 12 Tf 72 680 Td (secret {label} {number}) Tj ET EMC\n"),
                dictionary! { "Font" => dictionary! { "F1" => font }, "Properties" => dictionary! { "Sh" => shown, "Hi" => hidden } },
            )
        } else {
            (format!("BT /F1 12 Tf 72 700 Td (plain {label}) Tj ET\n"), dictionary! { "Font" => dictionary! { "F1" => font } })
        };
        let content = document.add_object(Stream::new(dictionary! {}, drawing.into_bytes()));
        let page = document.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => tree,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Resources" => resources,
            "Contents" => content,
        });
        kids.push(Object::Reference(page));
    }
    document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => kids.len() as i64, "Kids" => kids }));
    let order = vec![Object::Reference(shown), Object::Reference(hidden)];
    let usual = if everything_off {
        dictionary! { "BaseState" => "OFF", "ON" => vec![Object::Reference(shown)], "Order" => order.clone() }
    } else {
        dictionary! { "OFF" => vec![Object::Reference(hidden)], "Order" => order.clone() }
    };
    // Once as an object of its own, once as a part of the catalog: files have it both ways.
    let stated = dictionary! { "OCGs" => order, "D" => usual };
    let stated = if everything_off { Object::Reference(document.add_object(stated)) } else { Object::Dictionary(stated) };
    let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree, "OCProperties" => stated });
    document.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    bytes
}

fn options(entries: &[(&str, Value)]) -> Vec<(String, Value)> {
    entries.iter().map(|(name, value)| (name.to_string(), value.clone())).collect()
}

/// Run a tool of the core on files and give back every result, read again.
fn run(tool: &str, settings: &[(&str, Value)], files: &[(&str, Vec<u8>)]) -> Vec<Document> {
    let mut session = Session::new(tool, &options(settings), files.len(), Env::seeded("layers")).unwrap();
    let mut results = Vec::new();
    let mut take = |session: &mut Session| {
        while session.next().unwrap() {
            let mut bytes: Vec<u8> = Vec::new();
            session.write(&mut bytes).unwrap();
            results.push(Document::load_mem(&bytes).unwrap());
        }
    };
    for (name, bytes) in files {
        session.add(InputFile { name: name.to_string(), bytes: bytes.clone(), password: None }).unwrap();
        take(&mut session);
    }
    session.complete();
    take(&mut session);
    session.finish().unwrap();
    results
}

fn name_of(document: &Document, layer: ObjectId) -> String {
    let name = document.get_dictionary(layer).unwrap().get(b"Name").unwrap();
    String::from_utf8_lossy(name.as_str().unwrap()).into_owned()
}

fn names(document: &Document, list: &Object) -> Vec<String> {
    let list = match list {
        Object::Reference(id) => document.get_object(*id).unwrap(),
        other => other,
    };
    let mut names: Vec<String> = list.as_array().unwrap().iter().map(|layer| name_of(document, layer.as_reference().unwrap())).collect();
    names.sort();
    names
}

/// The layers a result has, and those of them a reader does not show; nothing for a result
/// that says nothing about layers. A file names the layers that are off, or says that all are
/// off but those it names.
fn layers(document: &Document) -> Option<(Vec<String>, Vec<String>)> {
    let stated = document.catalog().unwrap().get(b"OCProperties").ok()?;
    let stated = document.dereference(stated).unwrap().1.as_dict().unwrap();
    let usual = document.dereference(stated.get(b"D").unwrap()).unwrap().1.as_dict().unwrap();
    let all = names(document, stated.get(b"OCGs").unwrap());
    let off = if usual.get(b"BaseState").and_then(Object::as_name).is_ok_and(|state| state == b"OFF") {
        let on = usual.get(b"ON").map(|on| names(document, on)).unwrap_or_default();
        all.iter().filter(|name| !on.contains(name)).cloned().collect()
    } else {
        usual.get(b"OFF").map(|off| names(document, off)).unwrap_or_default()
    };
    Some((all, off))
}

/// A document that is put together from several files names the layers that are off.
fn says_which_are_off(document: &Document) -> bool {
    let stated = document.catalog().unwrap().get(b"OCProperties").unwrap().as_dict().unwrap();
    let usual = stated.get(b"D").unwrap().as_dict().unwrap();
    !usual.has(b"BaseState") && usual.has(b"OFF")
}

/// Every layer the pages of a result name is one the result lists - or a reader would not know it.
fn pages_use_listed_layers(document: &Document) -> bool {
    let listed: Vec<ObjectId> = match document.catalog().unwrap().get(b"OCProperties") {
        Ok(stated) => {
            let stated = document.dereference(stated).unwrap().1.as_dict().unwrap();
            document.dereference(stated.get(b"OCGs").unwrap()).unwrap().1.as_array().unwrap().iter().map(|layer| layer.as_reference().unwrap()).collect()
        }
        Err(_) => Vec::new(),
    };
    document.get_pages().into_values().all(|page| {
        let page = document.get_dictionary(page).unwrap();
        let resources = document.dereference(page.get(b"Resources").unwrap()).unwrap().1.as_dict().unwrap();
        match resources.get(b"Properties") {
            Ok(properties) => document.dereference(properties).unwrap().1.as_dict().unwrap().iter().all(|(_, layer)| listed.contains(&layer.as_reference().unwrap())),
            Err(_) => true,
        }
    })
}

fn text(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| word.to_string()).collect()
}

#[test]
fn a_merged_file_keeps_the_layers_of_every_file_as_that_file_shows_them() {
    let merged = run("merge-pdf", &[], &[("a.pdf", layered(2, "a", false)), ("b.pdf", layered(1, "b", true)), ("c.pdf", layered(1, "c", false))]);
    assert_eq!(merged.len(), 1);
    let (all, off) = layers(&merged[0]).expect("the merged file says which layers it has");
    assert_eq!(all, text(&["Hidden a", "Hidden b", "Hidden c", "Shown a", "Shown b", "Shown c"]));
    assert_eq!(off, text(&["Hidden a", "Hidden b", "Hidden c"]));
    assert!(says_which_are_off(&merged[0]));
    assert!(pages_use_listed_layers(&merged[0]));
    // The list a reader shows of the layers holds them all, file after file.
    let stated = merged[0].catalog().unwrap().get(b"OCProperties").unwrap().as_dict().unwrap();
    let order = stated.get(b"D").unwrap().as_dict().unwrap().get(b"Order").unwrap();
    assert_eq!(names(&merged[0], order).len(), 6);
    assert_eq!(merged[0].get_pages().len(), 7);
}

#[test]
fn files_without_layers_merge_into_a_file_that_says_nothing_about_layers() {
    let mut plain = Document::load_mem(&layered(1, "a", false)).unwrap();
    let pages: Vec<ObjectId> = plain.get_pages().into_values().collect();
    plain.delete_pages(&[1]);
    assert_eq!(pages.len(), 2);
    plain.catalog_mut().unwrap().remove(b"OCProperties");
    let mut bytes = Vec::new();
    plain.save_to(&mut bytes).unwrap();
    let merged = run("merge-pdf", &[], &[("a.pdf", bytes.clone()), ("b.pdf", bytes)]);
    assert!(layers(&merged[0]).is_none());
}

#[test]
fn every_part_of_a_split_file_keeps_what_its_pages_need() {
    let parts = run("split-pdf", &[("mode", Value::from("each"))], &[("a.pdf", layered(2, "a", true))]);
    assert_eq!(parts.len(), 3);
    for part in &parts[..2] {
        let (all, off) = layers(part).expect("a part with a layer says which layers it has");
        assert_eq!(all, text(&["Hidden a", "Shown a"]));
        assert_eq!(off, text(&["Hidden a"]));
        assert!(pages_use_listed_layers(part));
    }
    // The page without a layer is a file that says nothing about layers, and holds none.
    assert!(parts[2].catalog().unwrap().get(b"OCProperties").is_err());
    assert!(!parts[2].objects.values().any(|object| object.as_dict().is_ok_and(|entries| entries.has_type(b"OCG"))));

    let ranges = run("split-pdf", &[("mode", Value::from("ranges")), ("ranges", Value::from("1-2, 3"))], &[("a.pdf", layered(2, "a", false))]);
    assert_eq!(layers(&ranges[0]).map(|(_, off)| off), Some(text(&["Hidden a"])));
    assert!(layers(&ranges[1]).is_none());
}

#[test]
fn extracted_pages_keep_their_layers_in_one_file_and_in_files_of_their_own() {
    let together = run("extract-pages", &[("pages", Value::from("2,1"))], &[("a.pdf", layered(2, "a", false))]);
    assert_eq!(layers(&together[0]).map(|(_, off)| off), Some(text(&["Hidden a"])));
    assert!(pages_use_listed_layers(&together[0]));

    let apart = run("extract-pages", &[("pages", Value::from("1,3")), ("separate", Value::Bool(true))], &[("a.pdf", layered(2, "a", true))]);
    assert_eq!(apart.len(), 2);
    assert_eq!(layers(&apart[0]).map(|(_, off)| off), Some(text(&["Hidden a"])));
    assert!(layers(&apart[1]).is_none());
}

#[test]
fn removing_pages_leaves_the_layers_as_they_were() {
    let kept = run("remove-pages", &[("pages", Value::from("2"))], &[("a.pdf", layered(2, "a", true))]);
    let (all, off) = layers(&kept[0]).expect("the file still says which layers it has");
    assert_eq!(all, text(&["Hidden a", "Shown a"]));
    assert_eq!(off, text(&["Hidden a"]));
}

fn plan(entries: &[(i64, i64)]) -> Value {
    Value::List(entries.iter().map(|(source, page)| Value::Map(vec![("source".to_string(), Value::Int(*source)), ("page".to_string(), Value::Int(*page))])).collect())
}

#[test]
fn organized_pages_keep_their_layers_within_one_file_and_across_files() {
    let within = run("organize-pdf", &[("pages", plan(&[(0, 3), (0, 1)]))], &[("a.pdf", layered(2, "a", false))]);
    assert_eq!(layers(&within[0]).map(|(_, off)| off), Some(text(&["Hidden a"])));

    let across = run("organize-pdf", &[("pages", plan(&[(1, 1), (0, 2), (1, 2)]))], &[("a.pdf", layered(2, "a", false)), ("b.pdf", layered(1, "b", true))]);
    let (all, off) = layers(&across[0]).expect("the file says which layers it has");
    assert_eq!(all, text(&["Hidden a", "Hidden b", "Shown a", "Shown b"]));
    assert_eq!(off, text(&["Hidden a", "Hidden b"]));
    assert!(says_which_are_off(&across[0]));
    assert!(pages_use_listed_layers(&across[0]));
    assert_eq!(across[0].get_pages().len(), 3);
}
