//! The engine as a browser worker sees it.
//!
//! A job is an object that is fed its files one at a time and then finished. File data crosses the
//! boundary in pieces (`InputBuffer`), so the page never needs a second complete copy, and results
//! are taken out one file at a time.
//!
//! Errors a visitor can act on are thrown as a JSON text with `code`, `message` and `detail`.
//! Anything else that is thrown - a WebAssembly `RuntimeError` - means this instance must not be
//! used again.

#![cfg(target_arch = "wasm32")]

use std::cell::RefCell;

use js_sys::{Array, Function, Object};
use paperloom_core::images::{self, ImageOptions, ImagesJob, JpegProblem, RasterFrame};
use paperloom_core::merge::{MergeJob, MergeOptions};
use paperloom_core::options::opt_bool;
use paperloom_core::protect::{ProtectJob, ProtectOptions};
use paperloom_core::value::map_to_json;
use paperloom_core::{alloc, crypt, EngineError, Env, InputFile, JobResult, Value};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    /// The worker's side of the engine. It must exist before the first call.
    #[wasm_bindgen(js_namespace = __paperloomHost, js_name = outOfMemory)]
    fn host_out_of_memory(requested: f64, used: f64, limit: f64);

    #[wasm_bindgen(js_namespace = __paperloomHost, js_name = panicked)]
    fn host_panicked(message: &str);
}

fn out_of_memory(requested: usize, used: usize, limit: usize) {
    host_out_of_memory(requested as f64, used as f64, if limit == usize::MAX { -1.0 } else { limit as f64 });
}

#[wasm_bindgen(start)]
pub fn start() {
    alloc::set_out_of_memory_hook(Some(out_of_memory));
    std::panic::set_hook(Box::new(|info| host_panicked(&info.to_string())));
}

fn thrown(error: EngineError) -> JsValue {
    JsValue::from_str(&map_to_json(&[
        ("code".to_string(), Value::from(error.code)),
        ("message".to_string(), Value::from(error.message)),
        ("detail".to_string(), Value::Map(error.detail)),
    ]))
}

/// A plain JavaScript value as the engine's own value type. Functions and symbols become nothing.
fn value_from_js(value: &JsValue, depth: usize) -> Value {
    if value.is_null() || value.is_undefined() || depth > 16 {
        Value::Null
    } else if let Some(flag) = value.as_bool() {
        Value::Bool(flag)
    } else if let Some(number) = value.as_f64() {
        if number.fract() == 0.0 && number.abs() < 9.0e15 {
            Value::Int(number as i64)
        } else {
            Value::Float(number)
        }
    } else if let Some(text) = value.as_string() {
        Value::Text(text)
    } else if Array::is_array(value) {
        Value::List(Array::from(value).iter().map(|item| value_from_js(&item, depth + 1)).collect())
    } else if value.is_object() {
        Value::Map(entries_from_js(value, depth + 1))
    } else {
        Value::Null
    }
}

fn entries_from_js(object: &JsValue, depth: usize) -> Vec<(String, Value)> {
    if !object.is_object() {
        return Vec::new();
    }
    Object::entries(&Object::from(object.clone()))
        .iter()
        .filter_map(|entry| {
            let pair = Array::from(&entry);
            Some((pair.get(0).as_string()?, value_from_js(&pair.get(1), depth)))
        })
        .collect()
}

fn environment(seed: Option<String>, progress: Function) -> Env {
    Env::new(
        seed.as_deref(),
        Box::new(move |fraction, message| {
            // A page that does not want progress, or throws while showing it, must not stop the work.
            let _ = progress.call2(&JsValue::NULL, &JsValue::from_f64(fraction), &JsValue::from_str(message));
        }),
    )
}

// --------------------------------------------------------------------------- memory

/// The most the engine may hold from now on, in bytes. Zero or less removes the limit.
#[wasm_bindgen(js_name = setMemoryLimit)]
pub fn set_memory_limit(bytes: f64) {
    alloc::set_limit((bytes > 0.0).then_some(bytes as usize));
}

#[wasm_bindgen(js_name = memoryUsed)]
pub fn memory_used() -> f64 {
    alloc::used() as f64
}

/// The most the engine has held since the peak was last reset.
#[wasm_bindgen(js_name = memoryPeak)]
pub fn memory_peak() -> f64 {
    alloc::peak() as f64
}

#[wasm_bindgen(js_name = resetMemoryPeak)]
pub fn reset_memory_peak() {
    alloc::reset_peak();
}

#[wasm_bindgen(js_name = engineVersion)]
pub fn engine_version() -> String {
    paperloom_core::ENGINE_VERSION.to_string()
}

// --------------------------------------------------------------------------- files in and out

/// A file on its way into the engine, filled piece by piece.
#[wasm_bindgen]
pub struct InputBuffer {
    bytes: Vec<u8>,
}

#[wasm_bindgen]
impl InputBuffer {
    /// `expected` is the size of the file; the space is taken once.
    #[wasm_bindgen(constructor)]
    pub fn new(expected: usize) -> InputBuffer {
        InputBuffer { bytes: Vec::with_capacity(expected) }
    }

    pub fn append(&mut self, chunk: &[u8]) {
        self.bytes.extend_from_slice(chunk);
    }

    pub fn length(&self) -> usize {
        self.bytes.len()
    }

    /// What kind of JPEG file this is: `ok` (it can go into a PDF as it is), `not-jpeg`, `damaged`
    /// or `needs-decoding`.
    #[wasm_bindgen(js_name = inspectJpeg)]
    pub fn inspect_jpeg(&self) -> String {
        match images::inspect_jpeg(&self.bytes) {
            Ok(_) => "ok",
            Err(JpegProblem::NotJpeg) => "not-jpeg",
            Err(JpegProblem::Damaged) => "damaged",
            Err(JpegProblem::NeedsDecoding) => "needs-decoding",
        }
        .to_string()
    }
}

/// What a finished job gives back. The files are taken out one at a time.
#[wasm_bindgen]
pub struct JobOutcome {
    result: JobResult,
}

#[wasm_bindgen]
impl JobOutcome {
    /// Statistics, notes and what is known about each file, as JSON.
    pub fn summary(&self) -> String {
        let outputs = self
            .result
            .outputs
            .iter()
            .map(|output| {
                let mut entry = vec![
                    ("name".to_string(), Value::from(output.name.as_str())),
                    ("mime".to_string(), Value::from(output.mime)),
                    ("size".to_string(), Value::from(output.size)),
                ];
                entry.extend(output.extra.iter().cloned());
                Value::Map(entry)
            })
            .collect();
        map_to_json(&[
            ("outputs".to_string(), Value::List(outputs)),
            ("stats".to_string(), Value::Map(self.result.stats.clone())),
            ("notes".to_string(), Value::List(self.result.notes.iter().map(|note| Value::from(note.as_str())).collect())),
        ])
    }

    /// The bytes of one file. They leave the engine: a second call for the same file gives nothing,
    /// and so does a call for a file that was taken from its session while the job ran.
    #[wasm_bindgen(js_name = takeOutput)]
    pub fn take_output(&mut self, index: usize) -> Vec<u8> {
        self.result.outputs.get_mut(index).map(paperloom_core::Output::take).unwrap_or_default()
    }
}

// --------------------------------------------------------------------------- questions

/// Whether a PDF can be opened (with this password, if it needs one) and what is in it, as JSON:
/// `pages`, `protected`, `repaired`, `version`. Throws `PASSWORD_REQUIRED`, `WRONG_PASSWORD` or
/// `CORRUPT_FILE` like a job would.
#[wasm_bindgen(js_name = describePdf)]
pub fn describe_pdf(name: String, data: InputBuffer, password: Option<String>) -> Result<String, JsValue> {
    paperloom_core::pdf::describe_pdf(&InputFile { name, bytes: data.bytes, password })
        .map(|facts| map_to_json(&facts))
        .map_err(thrown)
}

// --------------------------------------------------------------------------- merge

#[wasm_bindgen]
pub struct MergeSession {
    job: MergeJob,
}

#[wasm_bindgen]
impl MergeSession {
    #[wasm_bindgen(constructor)]
    pub fn new(options: &JsValue, expected: usize, seed: Option<String>, progress: Function) -> MergeSession {
        let options = entries_from_js(options, 0);
        let options = MergeOptions { file_bookmarks: opt_bool(&options, "fileBookmarks", false) };
        MergeSession { job: MergeJob::new(options, expected, environment(seed, progress)) }
    }

    pub fn add(&mut self, name: String, data: InputBuffer, password: Option<String>) -> Result<(), JsValue> {
        self.job.add(InputFile { name, bytes: data.bytes, password }).map_err(thrown)
    }

    pub fn finish(self) -> Result<JobOutcome, JsValue> {
        self.job.finish().map(|result| JobOutcome { result }).map_err(thrown)
    }
}

// --------------------------------------------------------------------------- protect

/// Protects one file after the other. For each: `prepare`, then every stream that was left out is
/// either handed in encrypted (`bulkStore`) or encrypted here (`bulkEncryptLocally`), then
/// `finishFile`.
#[wasm_bindgen]
pub struct ProtectSession {
    job: ProtectJob,
}

#[wasm_bindgen]
impl ProtectSession {
    #[wasm_bindgen(constructor)]
    pub fn new(options: &JsValue, expected: usize, seed: Option<String>, progress: Function) -> Result<ProtectSession, JsValue> {
        let options = ProtectOptions::from_options(&entries_from_js(options, 0)).map_err(thrown)?;
        Ok(ProtectSession { job: ProtectJob::new(options, expected, environment(seed, progress)) })
    }

    /// Streams of `bulk_threshold` bytes or more are left for the caller; a negative number leaves none.
    pub fn prepare(&mut self, name: String, data: InputBuffer, password: Option<String>, bulk_threshold: f64) -> Result<(), JsValue> {
        let threshold = (bulk_threshold >= 0.0).then_some(bulk_threshold as usize);
        self.job.prepare(InputFile { name, bytes: data.bytes, password }, threshold).map_err(thrown)
    }

    #[wasm_bindgen(js_name = bulkCount)]
    pub fn bulk_count(&self) -> usize {
        self.job.bulk_count()
    }

    #[wasm_bindgen(js_name = bulkKey)]
    pub fn bulk_key(&self, index: usize) -> Vec<u8> {
        self.job.bulk_key(index).to_vec()
    }

    #[wasm_bindgen(js_name = bulkIv)]
    pub fn bulk_iv(&self, index: usize) -> Vec<u8> {
        self.job.bulk_iv(index).to_vec()
    }

    /// Where the content of a stream sits in the engine's memory. The address is only good until
    /// the next call into the engine.
    #[wasm_bindgen(js_name = bulkPointer)]
    pub fn bulk_pointer(&self, index: usize) -> usize {
        self.job.bulk_plaintext(index).as_ptr() as usize
    }

    #[wasm_bindgen(js_name = bulkLength)]
    pub fn bulk_length(&self, index: usize) -> usize {
        self.job.bulk_plaintext(index).len()
    }

    #[wasm_bindgen(js_name = bulkStore)]
    pub fn bulk_store(&mut self, index: usize, ciphertext: &[u8]) -> Result<(), JsValue> {
        self.job.bulk_store(index, ciphertext).map_err(thrown)
    }

    #[wasm_bindgen(js_name = bulkEncryptLocally)]
    pub fn bulk_encrypt_locally(&mut self, index: usize) -> Result<(), JsValue> {
        self.job.bulk_encrypt_locally(index).map_err(thrown)
    }

    #[wasm_bindgen(js_name = finishFile)]
    pub fn finish_file(&mut self) -> Result<(), JsValue> {
        self.job.finish_file().map_err(thrown)
    }

    #[wasm_bindgen(js_name = finishedCount)]
    pub fn finished_count(&self) -> usize {
        self.job.finished_count()
    }

    /// The bytes of the file that was finished last. Taking each file as soon as it is finished
    /// keeps the engine from holding all results of a task at once.
    #[wasm_bindgen(js_name = takeFinished)]
    pub fn take_finished(&mut self) -> Vec<u8> {
        self.job.take_finished()
    }

    pub fn finish(self) -> Result<JobOutcome, JsValue> {
        self.job.finish().map(|result| JobOutcome { result }).map_err(thrown)
    }
}

// --------------------------------------------------------------------------- images

#[wasm_bindgen]
pub struct ImagesSession {
    job: ImagesJob,
    frames: Vec<RasterFrame>,
}

#[wasm_bindgen]
impl ImagesSession {
    #[wasm_bindgen(constructor)]
    pub fn new(options: &JsValue, expected: usize, seed: Option<String>, progress: Function) -> Result<ImagesSession, JsValue> {
        let options = ImageOptions::from_options(&entries_from_js(options, 0)).map_err(thrown)?;
        Ok(ImagesSession { job: ImagesJob::new(options, expected, environment(seed, progress)), frames: Vec::new() })
    }

    /// Add a JPEG file as it is. Check it with `InputBuffer.inspectJpeg` first.
    #[wasm_bindgen(js_name = addJpeg)]
    pub fn add_jpeg(&mut self, name: String, data: InputBuffer) -> Result<(), JsValue> {
        self.job.add_jpeg(InputFile { name, bytes: data.bytes, password: None }).map_err(thrown)
    }

    /// One decoded frame of the picture that `addFrames` will add; the pixel data comes from the
    /// decoder module, already compressed.
    #[wasm_bindgen(js_name = pushFrame)]
    pub fn push_frame(&mut self, width: u32, height: u32, components: u8, dpi_x: f64, dpi_y: f64, samples: Vec<u8>, alpha: Option<Vec<u8>>) {
        self.frames.push(RasterFrame { width, height, components, samples, alpha, dpi: (dpi_x, dpi_y) });
    }

    #[wasm_bindgen(js_name = addFrames)]
    pub fn add_frames(&mut self, name: String) -> Result<(), JsValue> {
        let frames = std::mem::take(&mut self.frames);
        self.job.add_frames(&name, frames).map_err(thrown)
    }

    /// How many files are finished: one for each picture when every picture gets a PDF of its own.
    #[wasm_bindgen(js_name = finishedCount)]
    pub fn finished_count(&self) -> usize {
        self.job.finished_count()
    }

    /// The bytes of the file that was finished last.
    #[wasm_bindgen(js_name = takeFinished)]
    pub fn take_finished(&mut self) -> Vec<u8> {
        self.job.take_finished()
    }

    pub fn finish(self) -> Result<JobOutcome, JsValue> {
        self.job.finish().map(|result| JobOutcome { result }).map_err(thrown)
    }
}

/// The error for a picture that the decoder module could not read, in the engine's own words.
#[wasm_bindgen(js_name = unreadableImage)]
pub fn unreadable_image(name: &str, index: usize, too_many_pixels: bool) -> JsValue {
    thrown(if too_many_pixels { images::too_many_pixels(name) } else { images::unreadable_image(name, index) })
}

// --------------------------------------------------------------------------- diagnostics
//
// Used by the check page to measure what a browser does with this engine. They do not touch files.

thread_local! {
    static HELD: RefCell<Vec<Vec<u8>>> = const { RefCell::new(Vec::new()) };
}

/// Take `megabytes` more of memory, write to all of it, and keep it. Returns what is held in total.
#[wasm_bindgen(js_name = diagnosticAllocate)]
pub fn diagnostic_allocate(megabytes: f64) -> f64 {
    let size = (megabytes * 1_048_576.0) as usize;
    let mut block = vec![0u8; size];
    for (index, byte) in block.iter_mut().enumerate().step_by(4096) {
        *byte = index as u8;
    }
    HELD.with(|held| {
        let mut held = held.borrow_mut();
        held.push(block);
        held.iter().map(Vec::len).sum::<usize>() as f64 / 1_048_576.0
    })
}

#[wasm_bindgen(js_name = diagnosticRelease)]
pub fn diagnostic_release() {
    HELD.with(|held| held.borrow_mut().clear());
}

/// Fail the way a defect in the engine would.
#[wasm_bindgen(js_name = diagnosticFail)]
pub fn diagnostic_fail() {
    panic!("a failure made on purpose by the check page");
}

/// Encrypt or decrypt `megabytes` of data with the engine's own AES-CBC, in pieces of 1 MB, and
/// return a number that depends on the result. The caller measures the time.
#[wasm_bindgen(js_name = diagnosticAes)]
pub fn diagnostic_aes(megabytes: u32, key_bytes: usize, decrypt: bool) -> u32 {
    let key = vec![0x5Au8; if key_bytes == 16 { 16 } else { 32 }];
    let iv = [0xA5u8; crypt::BLOCK_SIZE];
    let plain: Vec<u8> = (0..1_048_576usize).map(|index| (index * 131 + 7) as u8).collect();
    let cipher = crypt::aes_cbc_encrypt(&key, &iv, &plain);
    let mut check = 0u32;
    for _ in 0..megabytes {
        let produced = if decrypt { crypt::aes_cbc_decrypt(&key, &iv, &cipher).unwrap_or_default() } else { crypt::aes_cbc_encrypt(&key, &iv, &plain) };
        check = check.wrapping_mul(31).wrapping_add(u32::from(produced[produced.len() / 2])).wrapping_add(produced.len() as u32);
    }
    check
}
