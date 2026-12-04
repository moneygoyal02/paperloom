//! A field or a remark that brings no picture of itself is drawn by a reader as the reader sees
//! fit. Until this test, the renderer of the engine drew nothing for them: PDF to JPG, PDF to
//! PNG, PDF to TXT and PDF to HTML left out what every reader shows
//! (docs/15-phase-3c-verification.md, section 11). Now such a file is drawn and read with the
//! pictures the engine makes for them - and a tool that writes the document again writes it
//! without them.

use paperloom_core::lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use paperloom_core::{Env, InputFile, Session, Value};

fn rect(x0: i64, y0: i64, x1: i64, y1: i64) -> Vec<Object> {
    vec![x0.into(), y0.into(), x1.into(), y1.into()]
}

fn colour(parts: &[f32]) -> Vec<Object> {
    parts.iter().map(|part| Object::Real(*part)).collect()
}

/// One page of a form and of remarks, written the way a simple program writes them: every
/// field and every remark says what it is, and - but for one - none brings a picture of itself.
fn bare(reader_draws: bool) -> Vec<u8> {
    let mut document = Document::with_version("1.7");
    let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
    let content = document.add_object(Stream::new(dictionary! {}, b"BT /F1 14 Tf 72 750 Td (Member form) Tj ET".to_vec()).with_compression(false));
    let tree = document.new_object_id();
    let page = document.new_object_id();
    // What an annotation says for itself goes before what all of them say.
    let with = |mut all: Dictionary, entries: Dictionary| -> Dictionary {
        for (key, value) in entries.iter() {
            all.set(key.clone(), value.clone());
        }
        all
    };
    let field = |entries: Dictionary| with(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "P" => page, "F" => 4 }, entries);
    let remark = |subtype: &str, entries: Dictionary| with(dictionary! { "Type" => "Annot", "Subtype" => subtype, "P" => page, "F" => 4 }, entries);
    let typed = Object::string_literal("/Helv 12 Tf 0 g");
    let fields: Vec<ObjectId> = vec![
        // A name that was typed in, with a blue border.
        document.add_object(field(dictionary! { "FT" => "Tx", "T" => Object::string_literal("name"), "V" => Object::string_literal("Grace Hopper"), "DA" => typed.clone(), "Rect" => rect(72, 700, 300, 720), "MK" => dictionary! { "BC" => colour(&[0.0, 0.0, 1.0]) } })),
        // A field that holds nothing, on a yellow ground with a red border.
        document.add_object(field(dictionary! { "FT" => "Tx", "T" => Object::string_literal("empty"), "DA" => typed.clone(), "Rect" => rect(72, 660, 300, 680), "MK" => dictionary! { "BG" => colour(&[1.0, 1.0, 0.6]), "BC" => colour(&[1.0, 0.0, 0.0]) } })),
        // A box that is ticked, and one that is not.
        document.add_object(field(dictionary! { "FT" => "Btn", "T" => Object::string_literal("agree"), "V" => "Yes", "AS" => "Yes", "Rect" => rect(72, 620, 86, 634), "MK" => dictionary! { "BC" => colour(&[0.0, 0.0, 0.0]) } })),
        document.add_object(field(dictionary! { "FT" => "Btn", "T" => Object::string_literal("news"), "Rect" => rect(100, 620, 114, 634), "MK" => dictionary! { "BC" => colour(&[0.0, 0.5, 0.0]) } })),
        // A button with words on it.
        document.add_object(field(dictionary! { "FT" => "Btn", "Ff" => 65536, "T" => Object::string_literal("send"), "DA" => typed.clone(), "Rect" => rect(72, 580, 160, 600), "MK" => dictionary! { "CA" => Object::string_literal("Send"), "BG" => colour(&[0.8, 0.8, 0.8]), "BC" => colour(&[0.0, 0.0, 0.0]) } })),
        // A place for a signature: a reader's own business, and left alone.
        document.add_object(field(dictionary! { "FT" => "Sig", "T" => Object::string_literal("signed"), "Rect" => rect(200, 580, 300, 600) })),
    ];
    let own_look = document.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => rect(0, 0, 100, 40) }, b"0.5 0 0.5 rg 0 0 100 40 re f".to_vec()).with_compression(false));
    let remarks: Vec<ObjectId> = vec![
        document.add_object(remark("Stamp", dictionary! { "Name" => "NotApproved", "Rect" => rect(350, 700, 520, 740) })),
        document.add_object(remark("FreeText", dictionary! { "Contents" => Object::string_literal("A typed comment"), "DA" => Object::string_literal("0 0 1 rg /Helv 10 Tf"), "Rect" => rect(350, 640, 540, 680), "C" => colour(&[1.0, 1.0, 0.8]) })),
        document.add_object(remark("Text", dictionary! { "Contents" => Object::string_literal("Not shown on the page"), "Rect" => rect(350, 600, 370, 620) })),
        document.add_object(remark("Square", dictionary! { "Rect" => rect(350, 540, 420, 580), "C" => colour(&[1.0, 0.0, 0.0]), "IC" => colour(&[0.0, 1.0, 0.0]), "BS" => dictionary! { "W" => 2 } })),
        document.add_object(remark("Polygon", dictionary! { "Rect" => rect(448, 538, 522, 582), "Vertices" => vec![450.into(), 540.into(), 520.into(), 540.into(), 485.into(), 580.into()], "C" => colour(&[0.0, 0.0, 1.0]), "BS" => dictionary! { "W" => 2 } })),
        // One that brings its picture: a purple rectangle, whatever it says about its colours.
        document.add_object(remark("Square", dictionary! { "Rect" => rect(72, 500, 172, 540), "C" => colour(&[0.0, 1.0, 0.0]), "IC" => colour(&[0.0, 1.0, 0.0]), "AP" => dictionary! { "N" => own_look } })),
        // One that is hidden, and stays so.
        document.add_object(remark("Square", dictionary! { "F" => 2, "Rect" => rect(200, 500, 260, 540), "C" => colour(&[1.0, 0.0, 0.0]), "IC" => colour(&[1.0, 0.0, 0.0]) })),
    ];
    let listed: Vec<Object> = fields.iter().chain(&remarks).map(|id| Object::Reference(*id)).collect();
    document.objects.insert(
        page,
        Object::Dictionary(dictionary! {
            "Type" => "Page", "Parent" => tree, "MediaBox" => rect(0, 0, 612, 792), "Contents" => content, "Annots" => listed,
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
        }),
    );
    document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }));
    let mut form = dictionary! {
        "Fields" => fields.iter().map(|id| Object::Reference(*id)).collect::<Vec<_>>(),
        "DR" => dictionary! { "Font" => dictionary! { "Helv" => font } },
        "DA" => typed,
    };
    if reader_draws {
        form.set("NeedAppearances", true);
    }
    let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree, "AcroForm" => form });
    document.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    bytes
}

fn options(entries: Vec<(&str, Value)>) -> Vec<(String, Value)> {
    entries.into_iter().map(|(key, value)| (key.to_string(), value)).collect()
}

fn run(tool: &str, options: Vec<(String, Value)>, file: Vec<u8>) -> Vec<Vec<u8>> {
    run_and_tell(tool, options, file).0
}

/// The files a job wrote, and what it said about them.
fn run_and_tell(tool: &str, options: Vec<(String, Value)>, file: Vec<u8>) -> (Vec<Vec<u8>>, paperloom_core::JobResult) {
    let mut session = Session::with_tools(tool, &options, 1, Env::new(Some("looks-test"), Box::new(|_, _| {})), paperloom_render::create).unwrap();
    let mut files = Vec::new();
    let drain = |session: &mut Session, files: &mut Vec<Vec<u8>>| {
        while session.next().unwrap() {
            let mut file = Vec::new();
            session.write(&mut file).unwrap();
            files.push(file);
        }
    };
    session.add(InputFile { name: "form.pdf".to_string(), bytes: file, password: None }).unwrap();
    drain(&mut session, &mut files);
    session.complete();
    drain(&mut session, &mut files);
    let told = session.finish().unwrap();
    (files, told)
}

/// The page as a picture at 72 dots per inch: a point of the page is a pixel.
struct Picture {
    width: usize,
    samples: usize,
    pixels: Vec<u8>,
}

impl Picture {
    fn of(file: Vec<u8>) -> Self {
        let pictures = run("pdf-to-png", options(vec![("dpi", Value::Int(72))]), file);
        assert_eq!(pictures.len(), 1);
        let mut reader = png::Decoder::new(std::io::Cursor::new(&pictures[0])).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut pixels).unwrap();
        assert_eq!((frame.width, frame.height), (612, 792));
        Self { width: frame.width as usize, samples: frame.color_type.samples(), pixels }
    }

    /// The colour at a point of the page, in the page's own coordinates.
    fn at(&self, x: usize, y: usize) -> [u8; 3] {
        let start = ((792 - y) * self.width + x) * self.samples;
        [self.pixels[start], self.pixels[start + 1], self.pixels[start + 2]]
    }

    /// How many pixels of a part of the page a test accepts.
    fn count(&self, area: (usize, usize, usize, usize), accept: impl Fn([u8; 3]) -> bool) -> usize {
        let (x0, y0, x1, y1) = area;
        (y0..y1).flat_map(|y| (x0..x1).map(move |x| (x, y))).filter(|(x, y)| accept(self.at(*x, *y))).count()
    }
}

fn dark(pixel: [u8; 3]) -> bool {
    pixel.iter().all(|part| *part < 90)
}

fn white(pixel: [u8; 3]) -> bool {
    pixel.iter().all(|part| *part > 250)
}

#[test]
fn fields_and_remarks_without_a_picture_of_themselves_are_read() {
    let texts = run("pdf-to-txt", Vec::new(), bare(false));
    let text = String::from_utf8(texts[0].clone()).unwrap();
    for words in ["Member form", "Grace Hopper", "Send", "NOT APPROVED", "A typed comment"] {
        assert!(text.contains(words), "“{words}” is missing from the text:\n{text}");
    }
    // What a note says is shown by a reader in a window of its own, not on the page.
    assert!(!text.contains("Not shown on the page"));
}

#[test]
fn fields_and_remarks_without_a_picture_of_themselves_are_drawn() {
    let picture = Picture::of(bare(false));
    // The name: letters inside the field, and its blue border.
    assert!(picture.count((76, 703, 200, 717), dark) > 40, "the value of the field is not drawn");
    assert!(picture.count((72, 700, 74, 720), |[red, _, blue]| blue > 150 && red < 100) > 10, "the border of the field is not drawn");
    // The empty field: its ground and its border, and no letter.
    let [red, green, blue] = picture.at(186, 670);
    assert!(red > 240 && green > 240 && (130..180).contains(&blue), "the ground of the empty field is {red} {green} {blue}");
    assert!(picture.count((72, 660, 74, 680), |[red, green, _]| red > 150 && green < 100) > 10, "the border of the empty field is not drawn");
    assert_eq!(picture.count((80, 664, 290, 676), dark), 0);
    // The ticked box has a mark in it; the other has its border and nothing in it.
    assert!(picture.count((75, 623, 83, 631), dark) > 4, "the tick is not drawn");
    assert!(picture.count((100, 620, 114, 634), |[red, green, blue]| green > 90 && red < 60 && blue < 60) > 10, "the border of the empty box is not drawn");
    assert_eq!(picture.count((103, 623, 111, 631), |pixel| !white(pixel)), 0);
    // The button: grey, with its words.
    assert_eq!(picture.at(78, 596), [204, 204, 204]);
    assert!(picture.count((90, 584, 142, 596), dark) > 20, "the words of the button are not drawn");
    // The place for a signature shows nothing.
    assert_eq!(picture.count((202, 582, 298, 598), |pixel| !white(pixel)), 0);
    // The stamp: a frame and words in its colour.
    assert!(picture.count((350, 700, 520, 740), |[red, green, blue]| red > 150 && green < 90 && blue < 90) > 200, "the stamp is not drawn");
    // The typed comment: its ground, and blue letters.
    let [red, green, blue] = picture.at(530, 645);
    assert!(red > 240 && green > 240 && (190..215).contains(&blue), "the ground of the comment is {red} {green} {blue}");
    assert!(picture.count((352, 660, 460, 678), |[red, _, blue]| blue > 150 && red < 100) > 20, "the words of the comment are not drawn");
    // The note: a small sheet.
    assert!(picture.count((350, 600, 370, 620), |pixel| !white(pixel)) > 100, "the note is not drawn");
    // The rectangle: green inside a red line. The triangle: a blue line.
    assert_eq!(picture.at(385, 560), [0, 255, 0]);
    assert!(picture.count((350, 540, 352, 580), |[red, green, _]| red > 200 && green < 60) > 30, "the line of the rectangle is not drawn");
    assert!(picture.count((448, 538, 522, 582), |[red, _, blue]| blue > 200 && red < 60) > 100, "the triangle is not drawn");
    // A remark that brings its picture is drawn with it, whatever else it says ...
    assert_eq!(picture.at(122, 520), [128, 0, 128]);
    // ... and one that is hidden stays hidden.
    assert_eq!(picture.count((200, 500, 260, 540), |pixel| !white(pixel)), 0);
}

#[test]
fn a_form_that_leaves_drawing_to_its_reader_is_drawn_from_what_its_fields_hold() {
    // The same form, and its fields bring pictures that are out of date: the name shows as "Old name".
    let mut document = Document::load_mem(&bare(true)).unwrap();
    let stale = document.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => rect(0, 0, 228, 20), "Resources" => dictionary! { "Font" => dictionary! { "Helv" => dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" } } } }, b"BT /Helv 12 Tf 2 5 Td (Old name) Tj ET".to_vec()).with_compression(false));
    let name = document.objects.iter().find(|(_, object)| object.as_dict().is_ok_and(|entries| entries.get(b"T").and_then(Object::as_str).is_ok_and(|name| name == b"name"))).map(|(id, _)| *id).unwrap();
    document.get_dictionary_mut(name).unwrap().set("AP", dictionary! { "N" => stale });
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();

    let text = String::from_utf8(run("pdf-to-txt", Vec::new(), bytes.clone()).remove(0)).unwrap();
    assert!(text.contains("Grace Hopper") && !text.contains("Old name"), "{text}");

    // Without that request of the form, the picture a field brings is the one that is shown.
    let mut document = Document::load_mem(&bytes).unwrap();
    let form = document.catalog().unwrap().get(b"AcroForm").unwrap().clone();
    match form {
        Object::Reference(id) => drop(document.get_dictionary_mut(id).unwrap().remove(b"NeedAppearances")),
        _ => drop(document.catalog_mut().unwrap().get_mut(b"AcroForm").unwrap().as_dict_mut().unwrap().remove(b"NeedAppearances")),
    }
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    let text = String::from_utf8(run("pdf-to-txt", Vec::new(), bytes).remove(0)).unwrap();
    assert!(text.contains("Old name") && !text.contains("Grace Hopper"), "{text}");
}

#[test]
fn a_tool_that_writes_the_document_writes_it_without_the_pictures_it_was_lent() {
    // Crop PDF by looking at the pages: the renderer reads the file, the core writes it.
    let cropped = run("crop-pdf", options(vec![("mode", Value::from("auto"))]), bare(false));
    assert_eq!(cropped.len(), 1);
    let before = Document::load_mem(&bare(false)).unwrap();
    let after = Document::load_mem(&cropped[0]).unwrap();
    let pictures = |document: &Document| document.objects.values().filter(|object| matches!(object, Object::Stream(stream) if stream.dict.get(b"Subtype").and_then(Object::as_name).is_ok_and(|kind| kind == b"Form"))).count();
    assert_eq!(pictures(&after), pictures(&before), "the result holds pictures that the file did not bring");
    let with_look = |document: &Document| document.objects.values().filter(|object| object.as_dict().is_ok_and(|entries| entries.has_type(b"Annot") && entries.has(b"AP"))).count();
    assert_eq!(with_look(&after), 1);
    assert_eq!(with_look(&before), 1);
    // The page was cropped all the same - and to what a reader shows, the stamp on the right included.
    let page = after.get_pages().into_values().next().unwrap();
    let shown = after.get_dictionary(page).unwrap().get(b"CropBox").unwrap().as_array().unwrap().iter().map(|part| part.as_float().unwrap()).collect::<Vec<f32>>();
    assert!(shown[2] > 520.0 && shown[2] < 612.0, "the page is shown up to {}", shown[2]);
}

#[test]
fn a_redaction_is_proven_on_a_page_whose_fields_bring_no_pictures() {
    // The heading of the page goes. The proof reads and draws the page before and after; the
    // fields and remarks it leaves alone are in both - or the page would not pass, and would
    // be replaced by a picture of itself.
    let (files, told) = run_and_tell("redact-pdf", options(vec![("terms", Value::List(vec![Value::from("Member form")]))]), bare(false));
    let stat = |name: &str| told.stats.iter().find(|(key, _)| key == name).map(|(_, value)| value.clone());
    assert_eq!(stat("redactions"), Some(Value::Int(1)));
    assert_eq!(stat("pagesAsPictures"), Some(Value::Int(0)), "{:?}", told.notes);
    // A name that only a field holds is found by the search, and goes with its field.
    let (files_of_name, told) = run_and_tell("redact-pdf", options(vec![("terms", Value::List(vec![Value::from("Grace Hopper")]))]), bare(false));
    let stat = |name: &str| told.stats.iter().find(|(key, _)| key == name).map(|(_, value)| value.clone());
    assert_eq!(stat("redactions"), Some(Value::Int(1)));
    assert_eq!(stat("pagesAsPictures"), Some(Value::Int(0)), "{:?}", told.notes);
    assert!(!files_of_name[0].windows(12).any(|window| window == b"Grace Hopper"), "the name is still in the file");
    let text = String::from_utf8(run("pdf-to-txt", Vec::new(), files_of_name[0].clone()).remove(0)).unwrap();
    assert!(!text.contains("Grace Hopper") && text.contains("Member form"), "{text}");
    // The first result keeps the name, and has lost its heading.
    let text = String::from_utf8(run("pdf-to-txt", Vec::new(), files[0].clone()).remove(0)).unwrap();
    assert!(text.contains("Grace Hopper") && !text.contains("Member form"), "{text}");
}
