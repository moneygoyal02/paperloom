//! The Paperloom engine as a command-line program.
//!
//! It reads a job as JSON from standard input, in the format of the engine it replaces, writes the
//! results into the output folder and prints one line of JSON: the result, or the error.
//!
//! ```json
//! { "tool": "merge-pdf", "options": {}, "outputDir": "out", "seed": "optional, for reproducible files",
//!   "inputs": [ { "path": "a.pdf", "name": "a.pdf", "password": null } ] }
//! ```
//!
//! Exit codes: 0 for a result, 2 for an error the visitor can act on, 3 for anything else.

use std::io::Read;
use std::path::PathBuf;

use paperloom_core::images::{inspect_jpeg, is_jpeg, too_many_pixels, unreadable_image, ImageOptions, ImagesJob, JpegProblem, RasterFrame};
use paperloom_core::merge::{MergeJob, MergeOptions};
use paperloom_core::options::opt_bool;
use paperloom_core::protect::{ProtectJob, ProtectOptions};
use paperloom_core::value::map_to_json;
use paperloom_core::{alloc, EngineError, Env, InputFile, JobResult, Outcome, Value};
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

struct Request {
    tool: String,
    options: Vec<(String, Value)>,
    inputs: Vec<(PathBuf, String, Option<String>)>,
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
    for entry in payload.get("inputs").and_then(Json::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        if entry.get("role").and_then(Json::as_str).unwrap_or("main") != "main" {
            continue;
        }
        let path = PathBuf::from(entry.get("path").and_then(Json::as_str).unwrap_or_default());
        let name = entry
            .get("name")
            .and_then(Json::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default());
        let password = entry.get("password").and_then(Json::as_str).filter(|password| !password.is_empty()).map(str::to_string);
        inputs.push((path, name, password));
    }
    Ok(Request {
        tool: payload.get("tool").and_then(Json::as_str).unwrap_or_default().to_string(),
        options,
        inputs,
        output_dir: PathBuf::from(payload.get("outputDir").and_then(Json::as_str).unwrap_or(".")),
        seed: payload.get("seed").and_then(Json::as_str).map(str::to_string),
        bulk_threshold: payload.get("bulkThreshold").and_then(Json::as_u64).map(|threshold| threshold as usize),
    })
}

fn load(path: &PathBuf, name: &str, password: &Option<String>) -> Outcome<InputFile> {
    let bytes = std::fs::read(path)
        .map_err(|_| EngineError::new("INTERNAL", "An uploaded file is no longer available. Please upload it again."))?;
    Ok(InputFile { name: name.to_string(), bytes, password: password.clone() })
}

fn run(request: &Request) -> Outcome<JobResult> {
    let env = Env::new(request.seed.as_deref(), Box::new(|_, _| {}));
    let expected = request.inputs.len();
    match request.tool.as_str() {
        "merge-pdf" => {
            let options = MergeOptions { file_bookmarks: opt_bool(&request.options, "fileBookmarks", false) };
            let mut job = MergeJob::new(options, expected, env);
            for (path, name, password) in &request.inputs {
                job.add(load(path, name, password)?)?;
            }
            job.finish()
        }
        "protect-pdf" => {
            let mut job = ProtectJob::new(ProtectOptions::from_options(&request.options)?, expected, env);
            for (path, name, password) in &request.inputs {
                job.prepare(load(path, name, password)?, request.bulk_threshold)?;
                for index in 0..job.bulk_count() {
                    job.bulk_encrypt_locally(index)?;
                }
                job.finish_file()?;
            }
            job.finish()
        }
        "jpg-to-pdf" | "png-to-pdf" => {
            let mut job = ImagesJob::new(ImageOptions::from_options(&request.options)?, expected, env);
            for (index, (path, name, password)) in request.inputs.iter().enumerate() {
                let input = load(path, name, password)?;
                match if is_jpeg(&input.bytes) { inspect_jpeg(&input.bytes).map(|_| ()) } else { Err(JpegProblem::NotJpeg) } {
                    Ok(()) => job.add_jpeg(input)?,
                    Err(JpegProblem::Damaged) | Err(JpegProblem::NeedsDecoding) => return Err(unreadable_image(name, index)),
                    Err(JpegProblem::NotJpeg) => {
                        let frames = paperloom_images::decode(&input.bytes).map_err(|problem| match problem {
                            paperloom_images::DecodeError::Unreadable => unreadable_image(name, index),
                            paperloom_images::DecodeError::TooManyPixels => too_many_pixels(name),
                        })?;
                        let frames = frames
                            .into_iter()
                            .map(|frame| RasterFrame {
                                width: frame.width,
                                height: frame.height,
                                components: frame.components,
                                samples: frame.samples,
                                alpha: frame.alpha,
                                dpi: frame.dpi,
                            })
                            .collect();
                        job.add_frames(name, frames)?;
                    }
                }
            }
            job.finish()
        }
        // A question, not a tool: what the interface asks about a file before a task starts.
        "describe-pdf" => {
            let (path, name, password) = request.inputs.first().ok_or_else(|| EngineError::invalid("No file was given."))?;
            let facts = paperloom_core::pdf::describe_pdf(&load(path, name, password)?)?;
            Ok(JobResult { outputs: Vec::new(), stats: facts, notes: Vec::new() })
        }
        other => Err(EngineError::invalid(format!("Unknown tool “{other}”."))),
    }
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
        println!("{}; {}", paperloom_core::ENGINE_VERSION, paperloom_images::IMAGES_VERSION);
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

    let outcome = read_request(&payload).and_then(|request| {
        alloc::reset_peak();
        let result = run(&request)?;
        std::fs::create_dir_all(&request.output_dir).map_err(EngineError::internal)?;
        let mut outputs = Vec::new();
        for output in &result.outputs {
            std::fs::write(request.output_dir.join(&output.name), &output.bytes).map_err(EngineError::internal)?;
            let mut entry = vec![
                ("file".to_string(), Value::from(output.name.as_str())),
                ("name".to_string(), Value::from(output.name.as_str())),
                ("size".to_string(), Value::from(output.size)),
                ("mime".to_string(), Value::from(output.mime)),
            ];
            entry.extend(output.extra.iter().cloned());
            outputs.push(Value::Map(entry));
        }
        Ok(map_to_json(&[
            ("event".to_string(), Value::from("result")),
            ("outputs".to_string(), Value::List(outputs)),
            ("stats".to_string(), Value::Map(result.stats)),
            ("notes".to_string(), Value::List(result.notes.into_iter().map(Value::from).collect())),
            ("peakMemory".to_string(), Value::from(alloc::peak())),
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
