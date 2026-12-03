//! Compare PDF from one end to the other: two files go in, a report comes out, and the report
//! shows every page of both - the old one on the left, the new one on the right, each drawn as
//! it is in its file.

use paperloom_core::lopdf::{dictionary, Document, Object, Stream};
use paperloom_core::{Env, InputFile, Session, Value};
use paperloom_render::hayro::hayro_interpret::InterpreterCache;
use paperloom_render::hayro::hayro_syntax::Pdf;

/// A document with one line of text on each page. Its objects stand in the order a simple
/// program writes them: the font and the names of the pages first, then the pages.
fn version(lines: &[&str]) -> Vec<u8> {
    let mut document = Document::with_version("1.7");
    let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
    let names = document.add_object(dictionary! { "Font" => dictionary! { "F1" => font } });
    let tree = document.new_object_id();
    let mut pages = Vec::new();
    for line in lines {
        let drawing = format!("BT /F1 14 Tf 72 720 Td ({line}) Tj ET");
        let content = document.add_object(Stream::new(dictionary! {}, drawing.into_bytes()).with_compression(false));
        pages.push(document.add_object(dictionary! {
            "Type" => "Page", "Parent" => tree, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => content, "Resources" => names,
        }));
    }
    document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => pages.len() as i64, "Kids" => pages.iter().map(|&page| Object::Reference(page)).collect::<Vec<_>>() }));
    let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
    document.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    bytes
}

/// Compare two files; the answer is the report and what the job said.
fn compare(old: Vec<u8>, new: Vec<u8>, mode: &str) -> (Vec<u8>, paperloom_core::JobResult) {
    let options = vec![("mode".to_string(), Value::from(mode))];
    let mut session = Session::with_tools("compare-pdf", &options, 2, Env::new(Some("compare-test"), Box::new(|_, _| {})), paperloom_render::create).unwrap();
    let mut files = Vec::new();
    let mut drain = |session: &mut Session, files: &mut Vec<Vec<u8>>| {
        while session.next().unwrap() {
            let mut file = Vec::new();
            session.write(&mut file).unwrap();
            files.push(file);
        }
    };
    session.add(InputFile { name: "old.pdf".to_string(), bytes: old, password: None }).unwrap();
    drain(&mut session, &mut files);
    session.add(InputFile { name: "new.pdf".to_string(), bytes: new, password: None }).unwrap();
    drain(&mut session, &mut files);
    session.complete();
    drain(&mut session, &mut files);
    let result = session.finish().unwrap();
    assert_eq!(files.len(), 1, "one report");
    (files.remove(0), result)
}

/// The text of every page of a file, as the renderer reads it.
fn texts(file: &[u8]) -> Vec<String> {
    let pdf = Pdf::new(file.to_vec()).unwrap();
    pdf.pages()
        .iter()
        .map(|page| {
            let cache = InterpreterCache::new();
            paperloom_render::text::read(page, &cache, &paperloom_render::doc::Watch::new().settings).as_stored()
        })
        .collect()
}

#[test]
fn the_report_shows_every_page_of_both_versions() {
    let old = version(&["First version, sheet one", "First version, sheet two", "First version, sheet three"]);
    let new = version(&["Second version, sheet one", "Second version, sheet two", "Second version, sheet three", "Second version, sheet four"]);
    let (report, _) = compare(old, new, "text");

    // What a page of the report draws besides its own text is a page of one of the files:
    // every name of that kind leads to something that can be drawn, and to a different one.
    let document = Document::load_mem(&report).unwrap();
    let pages: Vec<_> = document.get_pages().into_values().collect();
    assert_eq!(pages.len(), 5, "a summary and four pairs of pages");
    let mut drawn = Vec::new();
    for (index, &page) in pages.iter().enumerate().skip(1) {
        let resources = document.get_dictionary(page).unwrap().get(b"Resources").and_then(Object::as_dict).unwrap();
        let named = resources.get(b"XObject").and_then(Object::as_dict).unwrap();
        assert_eq!(named.len(), if index == 4 { 1 } else { 2 }, "report page {} draws its pages", index + 1);
        for (name, target) in named.iter() {
            let id = target.as_reference().unwrap();
            let kind = match document.get_object(id) {
                Ok(Object::Stream(stream)) => stream.dict.get(b"Subtype").and_then(Object::as_name).map(<[u8]>::to_vec).unwrap_or_default(),
                other => panic!("/{} of report page {} is no stream: {other:?}", String::from_utf8_lossy(name), index + 1),
            };
            assert_eq!(kind, b"Form".to_vec(), "/{} of report page {}", String::from_utf8_lossy(name), index + 1);
            drawn.push(id);
        }
    }
    drawn.sort();
    drawn.dedup();
    assert_eq!(drawn.len(), 7, "three pages of the old version and four of the new one, each its own");

    // And a reader sees them: the line of the old page and the line of the new one, on every sheet.
    let shown = texts(&report);
    for (index, number) in ["one", "two", "three"].iter().enumerate() {
        let sheet = &shown[index + 1];
        assert!(sheet.contains(&format!("First version, sheet {number}")), "the old page {} is missing from the report: {sheet}", index + 1);
        assert!(sheet.contains(&format!("Second version, sheet {number}")), "the new page {} is missing from the report: {sheet}", index + 1);
        assert!(sheet.contains(&format!("Old - page {}", index + 1)) && sheet.contains(&format!("New - page {}", index + 1)), "{sheet}");
    }
    assert!(shown[4].contains("Second version, sheet four") && shown[4].contains("Old - no page 4") && !shown[4].contains("First version"), "{}", shown[4]);
}

#[test]
fn the_same_file_twice_is_shown_twice() {
    // Two files with the same pages: what is the same in both is still drawn on both sides.
    let lines = ["The same, sheet one", "The same, sheet two"];
    let (report, result) = compare(version(&lines), version(&lines), "text");
    let identical = result.stats.iter().find(|(name, _)| name == "identical").map(|(_, value)| value.clone());
    assert_eq!(identical, Some(Value::Bool(true)));
    let shown = texts(&report);
    assert_eq!(shown.len(), 3);
    for (index, number) in ["one", "two"].iter().enumerate() {
        let line = format!("The same, sheet {number}");
        assert_eq!(shown[index + 1].matches(&line).count(), 2, "both sides of sheet {}: {}", index + 1, shown[index + 1]);
    }
}

/// One page with three lines: one outside every layer, one on a layer that is shown, one on a
/// layer that the file keeps switched off - named as off, or by saying that all layers are off
/// but the one that is named.
fn layered(first_line: &str, all_off_but_named: bool) -> Vec<u8> {
    let mut document = Document::with_version("1.7");
    let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
    let shown = document.add_object(dictionary! { "Type" => "OCG", "Name" => Object::string_literal("Shown") });
    let hidden = document.add_object(dictionary! { "Type" => "OCG", "Name" => Object::string_literal("Hidden") });
    let drawing = format!(
        "BT /F1 14 Tf 72 720 Td ({first_line}) Tj ET\n/OC /MC0 BDC BT /F1 14 Tf 72 690 Td (On the layer that is shown) Tj ET EMC\n/OC /MC1 BDC BT /F1 14 Tf 72 660 Td (On the layer that is hidden) Tj ET EMC"
    );
    let content = document.add_object(Stream::new(dictionary! {}, drawing.into_bytes()).with_compression(false));
    let tree = document.new_object_id();
    let page = document.add_object(dictionary! {
        "Type" => "Page", "Parent" => tree, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()], "Contents" => content,
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font }, "Properties" => dictionary! { "MC0" => shown, "MC1" => hidden } },
    });
    document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }));
    let usual = if all_off_but_named {
        dictionary! { "BaseState" => "OFF", "ON" => vec![Object::Reference(shown)] }
    } else {
        dictionary! { "OFF" => vec![Object::Reference(hidden)] }
    };
    // What a file says about its layers may stand in its catalog or in an object of its own.
    let stated = dictionary! { "OCGs" => vec![Object::Reference(shown), Object::Reference(hidden)], "D" => usual };
    let stated = if all_off_but_named { Object::Reference(document.add_object(stated)) } else { Object::Dictionary(stated) };
    let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree, "OCProperties" => stated });
    document.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    bytes
}

#[test]
fn a_layer_that_a_file_hides_is_hidden_in_the_report() {
    // As a reader shows the files: without the hidden line.
    for bytes in [layered("The first wording", false), layered("The second wording", true)] {
        let shown = texts(&bytes);
        assert!(shown[0].contains("On the layer that is shown") && !shown[0].contains("hidden"), "{}", shown[0]);
    }
    let (report, result) = compare(layered("The first wording", false), layered("The second wording", true), "text");
    let changed = result.stats.iter().find(|(name, _)| name == "totals").map(|(_, value)| format!("{value:?}")).unwrap_or_default();
    assert!(changed.contains("changed"), "{changed}");

    let shown = texts(&report);
    assert_eq!(shown.len(), 2);
    let sheet = &shown[1];
    assert!(sheet.contains("The first wording") && sheet.contains("The second wording"), "{sheet}");
    assert_eq!(sheet.matches("On the layer that is shown").count(), 2, "{sheet}");
    assert!(!sheet.contains("hidden"), "the sheet shows a layer that its file hides: {sheet}");

    // The report says which layers there are and which are off: two of each file, one of them hidden.
    let document = Document::load_mem(&report).unwrap();
    let stated = document.catalog().unwrap().get(b"OCProperties").and_then(Object::as_dict).unwrap();
    assert_eq!(stated.get(b"OCGs").and_then(Object::as_array).unwrap().len(), 4);
    let off = stated.get(b"D").and_then(Object::as_dict).unwrap().get(b"OFF").and_then(Object::as_array).unwrap();
    assert_eq!(off.len(), 2);
    for layer in off {
        let name = document.get_dictionary(layer.as_reference().unwrap()).unwrap().get(b"Name").and_then(Object::as_str).unwrap();
        assert_eq!(name, b"Hidden");
    }
    // Nothing of the way it came there is left.
    assert!(!document.objects.values().any(|object| object.as_dict().is_ok_and(|entries| entries.has(b"PaperloomLayers"))));
}
