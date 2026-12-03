//! Redact PDF from one end to the other: a file goes in, a file comes out, and what was marked
//! is not in it any more - neither in what a reader shows, nor anywhere in its bytes.

use paperloom_core::lopdf::{dictionary, Document, Object, Stream};
use paperloom_core::{Env, InputFile, Session, Value};
use paperloom_render::hayro::hayro_interpret::InterpreterCache;
use paperloom_render::hayro::hayro_syntax::Pdf;

/// A page of text in a font every reader brings, a picture of 40 by 20 pixels drawn 200 by 100
/// points large, a link over the first line, and what the document says about itself.
fn letter() -> Vec<u8> {
    let mut document = Document::with_version("1.7");
    let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
    // Left half light, right half dark: three bytes a pixel, not packed.
    let mut pixels = Vec::with_capacity(40 * 20 * 3);
    for _row in 0..20 {
        for column in 0..40 {
            pixels.extend_from_slice(if column < 20 { &[230, 200, 40] } else { &[20, 60, 120] });
        }
    }
    let picture = document.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 40, "Height" => 20, "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 }, pixels).with_compression(false));
    let drawing = b"BT /F1 12 Tf 72 720 Td (Name: Dana Whitfield) Tj 0 -24 Td (Email: dana.whitfield@example.com) Tj 0 -24 Td (Order total: 1,280.00) Tj ET\nq 200 0 0 100 72 500 cm /Im1 Do Q\n0 0.5 0 rg 72 450 100 10 re f";
    let content = document.add_object(Stream::new(dictionary! {}, drawing.to_vec()).with_compression(false));
    let tree = document.new_object_id();
    let link = document.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Link",
        "Rect" => vec![72.into(), 715.into(), 200.into(), 732.into()],
        "A" => dictionary! { "S" => "URI", "URI" => Object::string_literal("https://example.com/people/dana-whitfield") },
    });
    let page = document.add_object(dictionary! {
        "Type" => "Page", "Parent" => tree, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        "Contents" => content, "Annots" => vec![Object::Reference(link)],
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font }, "XObject" => dictionary! { "Im1" => picture } },
    });
    document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }));
    let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
    let information = document.add_object(dictionary! { "Title" => Object::string_literal("Customer record"), "Author" => Object::string_literal("CRM export") });
    document.trailer.set("Root", catalog);
    document.trailer.set("Info", information);
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    bytes
}

fn options(entries: Vec<(&str, Value)>) -> Vec<(String, Value)> {
    entries.into_iter().map(|(key, value)| (key.to_string(), value)).collect()
}

fn list(words: &[&str]) -> Value {
    Value::List(words.iter().map(|word| Value::from(*word)).collect())
}

/// Run one job on the letter. The answer is the files that were written, and what the job said.
fn run(tool: &str, options: Vec<(String, Value)>) -> Result<(Vec<Vec<u8>>, paperloom_core::JobResult), paperloom_core::EngineError> {
    let mut session = Session::with_tools(tool, &options, 1, Env::new(Some("redact-test"), Box::new(|_, _| {})), paperloom_render::create)?;
    let mut files = Vec::new();
    let mut drain = |session: &mut Session, files: &mut Vec<Vec<u8>>| -> Result<(), paperloom_core::EngineError> {
        while session.next()? {
            let mut file = Vec::new();
            session.write(&mut file)?;
            files.push(file);
        }
        Ok(())
    };
    session.add(InputFile { name: "letter.pdf".to_string(), bytes: letter(), password: None })?;
    drain(&mut session, &mut files)?;
    session.complete();
    drain(&mut session, &mut files)?;
    Ok((files, session.finish()?))
}

/// Every byte a file holds once everything in it is unpacked.
fn unpacked(file: &[u8]) -> Vec<u8> {
    let document = Document::load_mem(file).unwrap();
    let mut all = Vec::new();
    for object in document.objects.values() {
        match object {
            Object::Stream(stream) => {
                all.extend_from_slice(format!("{:?}", stream.dict).as_bytes());
                all.extend_from_slice(&stream.decompressed_content().unwrap_or_else(|_| stream.content.clone()));
            }
            other => all.extend_from_slice(format!("{other:?}").as_bytes()),
        }
        all.push(b'\n');
    }
    all.extend_from_slice(format!("{:?}", document.trailer).as_bytes());
    all
}

fn holds(bytes: &[u8], words: &str) -> bool {
    bytes.windows(words.len()).any(|window| window == words.as_bytes())
}

/// The text of the first page, as the renderer reads it.
fn shown_text(file: &[u8]) -> String {
    let pdf = Pdf::new(file.to_vec()).unwrap();
    let cache = InterpreterCache::new();
    paperloom_render::text::read(&pdf.pages()[0], &cache, &paperloom_render::doc::Watch::new().settings).as_stored()
}

fn stat<'a>(result: &'a paperloom_core::JobResult, key: &str) -> &'a Value {
    &result.stats.iter().find(|(name, _)| name == key).unwrap_or_else(|| panic!("no {key}")).1
}

#[test]
fn what_is_searched_for_is_gone_from_the_file() {
    assert!(holds(&unpacked(&letter()), "Dana Whitfield") && holds(&unpacked(&letter()), "CRM export"));
    let (files, result) = run("redact-pdf", options(vec![("terms", list(&["dana whitfield"])), ("patterns", list(&["email"]))])).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(stat(&result, "redactions"), &Value::Int(2));
    assert_eq!(stat(&result, "pagesAffected"), &Value::Int(1));
    assert_eq!(stat(&result, "pagesAsPictures"), &Value::Int(0), "{:?}", stat(&result, "pagesAsPicturesWhy"));
    assert_eq!(stat(&result, "metadataRemoved"), &Value::Bool(true));

    let text = shown_text(&files[0]);
    assert!(text.contains("Name:") && text.contains("Email:") && text.contains("Order total: 1,280.00"), "{text}");
    assert!(!text.contains("Dana") && !text.contains("whitfield") && !text.contains("example.com"), "{text}");
    // Not in what a reader shows, and nowhere else: the link over the name went with its
    // address, and what the document said about itself is gone.
    let bytes = unpacked(&files[0]);
    for secret in ["Dana", "Whitfield", "whitfield", "example.com", "CRM export", "Customer record"] {
        assert!(!holds(&bytes, secret), "“{secret}” is still in the file");
    }
    assert!(holds(&bytes, "Order total: 1,280.00"), "what was not marked is written as it was");
    assert!(result.notes.iter().any(|note| note.starts_with("Redacted text and image areas were deleted from the file")));
}

#[test]
fn a_box_takes_letters_pixels_and_drawings() {
    // Over the right half of the picture, the bar under it and nothing else: the picture is at
    // 72 to 272 from the left and 192 to 292 from the top of a page of 612 by 792.
    let over = Value::Map(options(vec![("type", Value::from("redact")), ("page", Value::Int(1)), ("x", Value::Float(172.0 / 612.0)), ("y", Value::Float(190.0 / 792.0)), ("w", Value::Float(110.0 / 612.0)), ("h", Value::Float(160.0 / 792.0)), ("color", Value::from("#ff0000"))]));
    let (files, result) = run("redact-pdf", options(vec![("elements", Value::List(vec![over])), ("removeMetadata", Value::Bool(false))])).unwrap();
    assert_eq!(stat(&result, "pagesAsPictures"), &Value::Int(0), "{:?}", stat(&result, "pagesAsPicturesWhy"));
    assert_eq!(stat(&result, "metadataRemoved"), &Value::Bool(false));
    let document = Document::load_mem(&files[0]).unwrap();
    assert!(holds(&unpacked(&files[0]), "CRM export"), "what the document says about itself was to stay");
    assert!(shown_text(&files[0]).contains("Dana Whitfield"), "text that was not marked stays");

    // One picture is left in the file: the copy, with its right half in the colour of the mark.
    let pictures: Vec<&Stream> = document.objects.values().filter_map(|object| object.as_stream().ok()).filter(|stream| stream.dict.get(b"Subtype").and_then(Object::as_name).is_ok_and(|kind| kind == b"Image")).collect();
    assert_eq!(pictures.len(), 1);
    let pdf = Pdf::new(files[0].clone()).unwrap();
    let page = &pdf.pages()[0];
    let cache = paperloom_render::hayro::RenderCache::new();
    let pixels = paperloom_render::draw::draw(page, &cache, &paperloom_render::doc::Watch::new().settings, 1.0, paperloom_render::draw::Paper::White).unwrap();
    let at = |x: usize, y: usize| -> [u8; 3] {
        let start = (y * pixels.width as usize + x) * 4;
        [pixels.data[start], pixels.data[start + 1], pixels.data[start + 2]]
    };
    assert_eq!(at(120, 240), [230, 200, 40], "the left half of the picture is as it was");
    assert_eq!(at(220, 240), [255, 0, 0], "the right half is under the mark");
    assert_eq!(at(80, 337), [0, 128, 0], "the bar the mark only touches stays");
}

#[test]
fn the_question_before_redacting() {
    let (files, result) = run("find-text", options(vec![("terms", list(&["Dana Whitfield"])), ("patterns", list(&["email", "passport"]))])).unwrap();
    assert!(files.is_empty(), "a question is answered with facts, not with a file");
    assert_eq!(stat(&result, "hasText"), &Value::Bool(true));
    assert_eq!(stat(&result, "truncated"), &Value::Bool(false));
    let Value::List(places) = stat(&result, "matches") else { panic!() };
    let told: Vec<(String, String)> = places
        .iter()
        .map(|place| {
            let Value::Map(entries) = place else { panic!() };
            let text = |key: &str| match &entries.iter().find(|(name, _)| name == key).unwrap().1 {
                Value::Text(text) => text.clone(),
                other => format!("{other:?}"),
            };
            let Value::List(rect) = &entries.iter().find(|(name, _)| name == "rect").unwrap().1 else { panic!() };
            assert!(rect.iter().all(|part| matches!(part, Value::Float(part) if (0.0..=1.0).contains(part))), "{rect:?}");
            (text("kind"), text("text"))
        })
        .collect();
    assert_eq!(told, [("text".to_string(), "Dana Whitfield".to_string()), ("email".to_string(), "dana.whitfield@example.com".to_string())]);

    let nothing = run("find-text", options(vec![("patterns", list(&["passport"]))])).err().unwrap();
    assert_eq!((nothing.code, nothing.message.as_str()), ("INVALID_OPTIONS", "Type some text to search for, or choose a pattern."));
}

#[test]
fn what_cannot_be_redacted_is_said() {
    let nothing = run("redact-pdf", Vec::new()).err().unwrap();
    assert_eq!((nothing.code, nothing.message.as_str()), ("NOTHING_TO_DO", "Mark at least one area or search term to redact."));
    let unfound = run("redact-pdf", options(vec![("terms", list(&["zebra crossing"]))])).err().unwrap();
    assert_eq!((unfound.code, unfound.message.as_str()), ("NOTHING_TO_DO", "Nothing matched the search, so nothing was redacted."));
    let unknown = run("redact-pdf", options(vec![("patterns", list(&["passport"]))])).err().unwrap();
    assert_eq!((unknown.code, unknown.message.as_str()), ("INVALID_OPTIONS", "Unknown pattern “passport”."));
    let shape = Value::Map(options(vec![("type", Value::from("rect")), ("page", Value::Int(1))]));
    let wrong = run("redact-pdf", options(vec![("elements", Value::List(vec![shape]))])).err().unwrap();
    assert_eq!(wrong.message, "“rect” elements are not supported by this tool.");
    let far = Value::Map(options(vec![("type", Value::from("redact")), ("page", Value::Int(7))]));
    let beyond = run("redact-pdf", options(vec![("elements", Value::List(vec![far]))])).err().unwrap();
    assert_eq!(beyond.message, "An element refers to page 7, which does not exist.");
}

#[test]
fn the_eraser_of_the_editor_takes_out_what_it_is_drawn_over() {
    // Over "Dana Whitfield" on the first line, which stands 72 points from the top: "Name: " is
    // 38.7 points wide, so the name begins 110.7 points from the left.
    let eraser = Value::Map(options(vec![("type", Value::from("erase")), ("page", Value::Int(1)), ("x", Value::Float(109.0 / 612.0)), ("y", Value::Float(58.0 / 792.0)), ("w", Value::Float(96.0 / 612.0)), ("h", Value::Float(18.0 / 792.0))]));
    let text = Value::Map(options(vec![("type", Value::from("text")), ("page", Value::Int(1)), ("x", Value::Float(0.2)), ("y", Value::Float(0.8)), ("text", Value::from("Added afterwards"))]));
    let (files, result) = run("edit-pdf", options(vec![("elements", Value::List(vec![eraser, text]))])).unwrap();
    let Value::Map(counts) = stat(&result, "elements") else { panic!() };
    assert!(counts.contains(&("erase".to_string(), Value::Int(1))) && counts.contains(&("text".to_string(), Value::Int(1))), "{counts:?}");
    let shown = shown_text(&files[0]);
    assert!(shown.contains("Name:") && shown.contains("Added afterwards") && shown.contains("dana.whitfield@example.com"), "{shown}");
    assert!(!shown.contains("Dana Whitfield"), "{shown}");
    let bytes = unpacked(&files[0]);
    assert!(!holds(&bytes, "Dana Whitfield") && !holds(&bytes, "people/dana-whitfield"), "erased is taken out, not covered");
    assert!(holds(&bytes, "CRM export"), "the eraser leaves what the document says about itself");
    // The place is left white: no black box.
    assert!(holds(&bytes, "1 1 1 rg"));
}
