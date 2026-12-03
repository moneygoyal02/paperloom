//! The Paperloom engine as a command-line program.
//!
//! It reads a job as JSON from standard input, in the format of the engine it replaces, writes the
//! results into the output folder and prints one line of JSON: the result, or the error.
//!
//! ```json
//! { "tool": "merge-pdf", "options": {}, "outputDir": "out", "seed": "optional, for reproducible files",
//!   "inputs": [ { "path": "a.pdf", "name": "a.pdf", "password": null },
//!               { "path": "logo.png", "name": "logo.png", "role": "asset", "key": "watermark" } ] }
//! ```
//!
//! Three names are questions about one file instead of tools: `describe-pdf`, `document-info`
//! and `form-fields`. Their answer comes back as the statistics of a result without files.
//!
//! Exit codes: 0 for a result, 2 for an error the visitor can act on, 3 for anything else.

use std::io::Read;
use std::path::PathBuf;

use paperloom_core::images::{inspect_jpeg, is_jpeg, too_many_pixels, unreadable_image, JpegProblem, RasterFrame};
use paperloom_core::value::map_to_json;
use paperloom_core::{alloc, EngineError, Env, InputFile, JobResult, Outcome, Picture, Session, Value};
use serde_json::Value as Json;

fn to_value(json: &Json) -> Value {
    match json {
        Json::Null => Value::Null,
        Json::Bool(flag) => Value::Bool(*flag),
        Json::Number(number) => match number.as_i64() {
            Some(integer) => Value::Int(integer),
            None => Value::Float(number.as_f64().unwrap_or(0.0)),
        },
        Json::String(text) => Value::Text(text.clone()),
        Json::Array(items) => Value::List(items.iter().map(to_value).collect()),
        Json::Object(entries) => Value::Map(entries.iter().map(|(key, value)| (key.clone(), to_value(value))).collect()),
    }
}

struct Source {
    path: PathBuf,
    name: String,
    password: Option<String>,
    /// For a file that is used, not worked on: what it is used as.
    key: Option<String>,
}

struct Request {
    tool: String,
    options: Vec<(String, Value)>,
    inputs: Vec<Source>,
    assets: Vec<Source>,
    output_dir: PathBuf,
    seed: Option<String>,
    bulk_threshold: Option<usize>,
}

fn read_request(payload: &Json) -> Outcome<Request> {
    let options = match payload.get("options") {
        Some(Json::Object(entries)) => entries.iter().map(|(key, value)| (key.clone(), to_value(value))).collect(),
        _ => Vec::new(),
    };
    let mut inputs = Vec::new();
    let mut assets = Vec::new();
    for entry in payload.get("inputs").and_then(Json::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        let path = PathBuf::from(entry.get("path").and_then(Json::as_str).unwrap_or_default());
        let name = entry
            .get("name")
            .and_then(Json::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default());
        let password = entry.get("password").and_then(Json::as_str).filter(|password| !password.is_empty()).map(str::to_string);
        let key = entry.get("key").and_then(Json::as_str).map(str::to_string);
        let source = Source { path, name, password, key };
        if entry.get("role").and_then(Json::as_str).unwrap_or("main") == "main" {
            inputs.push(source);
        } else {
            assets.push(source);
        }
    }
    Ok(Request {
        tool: payload.get("tool").and_then(Json::as_str).unwrap_or_default().to_string(),
        options,
        inputs,
        assets,
        output_dir: PathBuf::from(payload.get("outputDir").and_then(Json::as_str).unwrap_or(".")),
        seed: payload.get("seed").and_then(Json::as_str).map(str::to_string),
        bulk_threshold: payload.get("bulkThreshold").and_then(Json::as_u64).map(|threshold| threshold as usize),
    })
}

fn load(source: &Source) -> Outcome<InputFile> {
    let bytes = std::fs::read(&source.path)
        .map_err(|_| EngineError::new("INTERNAL", "An uploaded file is no longer available. Please upload it again."))?;
    Ok(InputFile { name: source.name.clone(), bytes, password: source.password.clone() })
}

/// A picture as the engine takes it: a JPEG file as it is, any other format as pixels.
fn picture(name: &str, index: usize, bytes: Vec<u8>) -> Outcome<Picture> {
    match if is_jpeg(&bytes) { inspect_jpeg(&bytes).map(|_| ()) } else { Err(JpegProblem::NotJpeg) } {
        Ok(()) => Ok(Picture::Jpeg(bytes)),
        Err(JpegProblem::Damaged) | Err(JpegProblem::NeedsDecoding) => Err(unreadable_image(name, index)),
        Err(JpegProblem::NotJpeg) => {
            let frames = paperloom_images::decode(&bytes).map_err(|problem| match problem {
                paperloom_images::DecodeError::Unreadable => unreadable_image(name, index),
                paperloom_images::DecodeError::TooManyPixels => too_many_pixels(name),
            })?;
            Ok(Picture::Frames(
                frames
                    .into_iter()
                    .map(|frame| RasterFrame {
                        width: frame.width,
                        height: frame.height,
                        components: frame.components,
                        samples: frame.samples.into_bytes(),
                        alpha: frame.alpha.map(paperloom_images::Packed::into_bytes),
                        dpi: frame.dpi,
                    })
                    .collect(),
            ))
        }
    }
}

/// The folder with the font files of the engine: the one named by PAPERLOOM_FONTS, or
/// `public/engine` of the project this program was built in.
fn font_folder() -> Option<PathBuf> {
    if let Some(folder) = std::env::var_os("PAPERLOOM_FONTS").map(PathBuf::from) {
        return Some(folder);
    }
    let program = std::env::current_exe().ok()?;
    program.ancestors().map(|folder| folder.join("public").join("engine")).find(|folder| folder.is_dir())
}

/// A font file by its name: `NotoSans-Regular` is `NotoSans-Regular-<checksum>.ttf` in the folder.
fn font_file(name: &str) -> Option<Vec<u8>> {
    let folder = font_folder()?;
    let prefix = format!("{name}-");
    let mut candidates: Vec<PathBuf> = std::fs::read_dir(&folder)
        .ok()?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|extension| extension == "ttf"))
        .filter(|path| path.file_stem().and_then(|stem| stem.to_str()).is_some_and(|stem| stem == name || stem.strip_prefix(&prefix).is_some_and(|rest| rest.len() == 16)))
        .collect();
    candidates.sort();
    std::fs::read(candidates.first()?).ok()
}

/// The results that are due, each into a buffer of its own.
fn drain(session: &mut Session, files: &mut Vec<Vec<u8>>) -> Outcome<()> {
    while session.next()? {
        // Without a caller that encrypts, the engine encrypts every stream itself while it writes.
        let mut file = Vec::new();
        session.write(&mut file)?;
        files.push(file);
    }
    Ok(())
}

fn run(request: &Request) -> Outcome<(JobResult, Vec<Vec<u8>>)> {
    let env = Env::new(request.seed.as_deref(), Box::new(|_, _| {}));

    // Questions, not tools: what the interface asks about a file before a task starts.
    if matches!(request.tool.as_str(), "describe-pdf" | "document-info" | "form-fields") {
        let source = request.inputs.first().ok_or_else(|| EngineError::invalid("No file was given."))?;
        let mut input = load(source)?;
        input.prepare();
        let facts = match request.tool.as_str() {
            "describe-pdf" => paperloom_core::pdf::describe_pdf(&input)?,
            "document-info" => paperloom_core::metadata::document_info(&input)?,
            _ => paperloom_edit::forms::describe(&input)?,
        };
        return Ok((JobResult { outputs: Vec::new(), stats: facts, notes: Vec::new() }, Vec::new()));
    }

    // For looking at what the engine reads from a page: its lines with their places.
    if request.tool == "page-text" {
        let source = request.inputs.first().ok_or_else(|| EngineError::invalid("No file was given."))?;
        let mut input = load(source)?;
        input.prepare();
        let mut session = Session::new("merge-pdf", &[], 1, Env::new(None, Box::new(|_, _| {})))?;
        let seen = paperloom_render::doc::open(session.context(), input, 0)?;
        let wanted = paperloom_core::options::opt_int(&request.options, "page", 1, 1, 1_000_000)? as usize;
        let cache = paperloom_render::hayro::hayro_interpret::InterpreterCache::new();
        let text = paperloom_render::text::read(seen.page(wanted - 1)?, &cache, &paperloom_render::doc::Watch::new().settings);
        return Ok((JobResult { outputs: Vec::new(), stats: vec![("page".to_string(), paperloom_render::text::describe(&text))], notes: Vec::new() }, Vec::new()));
    }

    // A picture that came inside the job - a signature that was drawn - is taken out of it and
    // handed in beside it, like a picture that came as a file.
    let mut options = request.options.clone();
    let inline = paperloom_edit::inline::take(&mut options);

    // Every tool there is: those that draw pages, and through them all the others.
    let mut session = Session::with_tools(&request.tool, &options, request.inputs.len(), env, paperloom_render::create)?;
    session.set_bulk_threshold(request.bulk_threshold);
    let pictures = matches!(request.tool.as_str(), "jpg-to-pdf" | "png-to-pdf");
    let mut files = Vec::new();

    // Text outside the Latin alphabet: the engine names a font file, and gets it cut down to the
    // characters it asked for.
    while let Some((file, characters)) = session.font_wanted() {
        let prepared = font_file(file).and_then(|bytes| paperloom_fonts::prepare(&bytes, &characters, file).ok());
        session.font(prepared.as_deref())?;
    }

    for source in &request.assets {
        let bytes = std::fs::read(&source.path)
            .map_err(|_| EngineError::new("INTERNAL", "An uploaded file is no longer available. Please upload it again."))?;
        let key = source.key.as_deref().unwrap_or_default();
        // A file that is no picture arrives as a picture without frames: the tool it was given to
        // says in its own words that it cannot use it.
        let picture = picture(&source.name, 0, bytes).unwrap_or_else(|_| Picture::Frames(Vec::new()));
        session.asset(key, &source.name, picture)?;
    }
    for taken in inline {
        let name = paperloom_edit::inline::INLINE_NAME;
        let picture = picture(name, 0, taken.bytes?).unwrap_or_else(|_| Picture::Frames(Vec::new()));
        session.asset(&taken.key, name, picture)?;
    }
    for (index, source) in request.inputs.iter().enumerate() {
        let input = load(source)?;
        if pictures {
            match picture(&input.name, index, input.bytes)? {
                Picture::Jpeg(bytes) => session.add(InputFile { name: input.name, bytes, password: None })?,
                frames => session.picture(&input.name, frames)?,
            }
        } else {
            session.add(input)?;
        }
        drain(&mut session, &mut files)?;
    }
    session.complete();
    drain(&mut session, &mut files)?;
    Ok((session.finish()?, files))
}

fn error_line(error: &EngineError) -> String {
    map_to_json(&[
        ("event".to_string(), Value::from("error")),
        ("code".to_string(), Value::from(error.code)),
        ("message".to_string(), Value::from(error.message.as_str())),
        ("detail".to_string(), Value::Map(error.detail.clone())),
    ])
}

fn main() {
    if std::env::args().any(|argument| argument == "--version") {
        println!(
            "{}; {}; {}; {}; {}; {}; {}",
            paperloom_core::ENGINE_VERSION,
            paperloom_edit::EDIT_VERSION,
            paperloom_render::RENDER_VERSION,
            paperloom_images::IMAGES_VERSION,
            paperloom_fonts::FONTS_VERSION,
            paperloom_brotli::BROTLI_VERSION,
            paperloom_saslprep::SASLPREP_VERSION
        );
        return;
    }
    let mut text = String::new();
    let payload: Json = match std::io::stdin().read_to_string(&mut text).ok().and_then(|_| serde_json::from_str(&text).ok()) {
        Some(payload @ Json::Object(_)) => payload,
        _ => {
            println!("{}", error_line(&EngineError::invalid("The job description is not valid JSON.")));
            std::process::exit(2);
        }
    };

    paperloom_core::host::set_brotli_decoder(paperloom_brotli::decode);
    let outcome = read_request(&payload).and_then(|request| {
        alloc::reset_peak();
        let (result, files) = run(&request)?;
        let peak = alloc::peak();
        std::fs::create_dir_all(&request.output_dir).map_err(EngineError::internal)?;
        let mut outputs = Vec::new();
        for (output, bytes) in result.outputs.iter().zip(&files) {
            std::fs::write(request.output_dir.join(&output.name), bytes).map_err(EngineError::internal)?;
            let mut entry = vec![
                ("file".to_string(), Value::from(output.name.as_str())),
                ("name".to_string(), Value::from(output.name.as_str())),
                ("size".to_string(), Value::from(output.size)),
                ("mime".to_string(), Value::from(output.mime.as_str())),
            ];
            entry.extend(output.extra.iter().cloned());
            outputs.push(Value::Map(entry));
        }
        Ok(map_to_json(&[
            ("event".to_string(), Value::from("result")),
            ("outputs".to_string(), Value::List(outputs)),
            ("stats".to_string(), Value::Map(result.stats)),
            ("notes".to_string(), Value::List(result.notes.into_iter().map(Value::from).collect())),
            ("peakMemory".to_string(), Value::from(peak)),
        ]))
    });

    match outcome {
        Ok(line) => println!("{line}"),
        Err(error) => {
            println!("{}", error_line(&error));
            std::process::exit(if error.code == "INTERNAL" { 3 } else { 2 });
        }
    }
}
