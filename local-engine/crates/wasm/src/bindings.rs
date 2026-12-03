//! The engine as a browser worker sees it. Every browser module that runs tools is built from this
//! file - the core, and the two that hold more tools besides it; they differ in the tools they can
//! make (`crate::FACTORY`), in what they say they are (`crate::version`) and in the feature `edit`.
//!
//! Every tool is driven through one object, `Session`: it is fed its files one at a time, and
//! after each file the results that are due are written - piece by piece into the worker's hands,
//! so that the engine never holds a file it has written. File data crosses the boundary in pieces
//! on the way in as well (`InputBuffer`), so nothing ever needs a second complete copy.
//!
//! Errors a visitor can act on are thrown as a JSON text with `code`, `message` and `detail`.
//! Anything else that is thrown - a WebAssembly `RuntimeError` - means this instance must not be
//! used again.


use std::cell::RefCell;

use js_sys::{Array, Function, Object, Uint8Array};
use paperloom_core::images::{self, JpegProblem, RasterFrame};
use paperloom_core::pdf::Sink;
use paperloom_core::value::map_to_json;
use paperloom_core::{alloc, crypt, EngineError, Env, InputFile, Outcome, Picture, Value};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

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
    // A worker can fetch the reader of scanned pages when a job wants it (`modulesWanted`).
    #[cfg(feature = "render")]
    paperloom_render::ocr::offer();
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
    crate::version()
}

// --------------------------------------------------------------------------- the Brotli decoder

thread_local! {
    static BROTLI: RefCell<Option<Function>> = const { RefCell::new(None) };
}

fn decode_brotli(input: &[u8], limit: usize) -> std::io::Result<Vec<u8>> {
    let decoder = BROTLI.with(|decoder| decoder.borrow().clone()).ok_or_else(|| std::io::Error::other("no Brotli decoder"))?;
    let decoded = decoder
        .call2(&JsValue::NULL, &Uint8Array::from(input), &JsValue::from_f64(limit as f64))
        .map_err(|_| std::io::Error::other("the data could not be decoded"))?;
    let decoded: Uint8Array = decoded.dyn_into().map_err(|_| std::io::Error::other("the decoder gave no data"))?;
    Ok(decoded.to_vec())
}

/// Give the engine its Brotli decoder: a function `(data, limit)` that answers with the decoded
/// bytes or throws. The decoder is a module of its own; see `modulesWanted`.
#[wasm_bindgen(js_name = setBrotliDecoder)]
pub fn set_brotli_decoder(decoder: Function) {
    BROTLI.with(|held| *held.borrow_mut() = Some(decoder));
    paperloom_core::host::set_brotli_decoder(decode_brotli);
}

thread_local! {
    static PREPARER: RefCell<Option<Function>> = const { RefCell::new(None) };
}

fn prepare_password(password: &str) -> Result<String, ()> {
    let preparer = PREPARER.with(|preparer| preparer.borrow().clone()).ok_or(())?;
    preparer.call1(&JsValue::NULL, &JsValue::from_str(password)).ok().and_then(|prepared| prepared.as_string()).ok_or(())
}

/// Give the engine the full preparation of passwords: a function `(password)` that answers with
/// the prepared password or throws. It is a module of its own; see `modulesWanted`.
#[wasm_bindgen(js_name = setPasswordPreparer)]
pub fn set_password_preparer(preparer: Function) {
    PREPARER.with(|held| *held.borrow_mut() = Some(preparer));
    paperloom_core::host::set_password_preparer(prepare_password);
}

/// The modules a job needed since this was last asked and that were not there, as a list of
/// names separated by commas: `brotli`, `saslprep` and - from the module that draws pages -
/// `ocr`. When it is not empty, what the engine made of the job is not to be used: the modules
/// are to be fetched and given to the engine (`setBrotliDecoder`, `setPasswordPreparer`,
/// `setTextReader`), and the job run again.
#[wasm_bindgen(js_name = modulesWanted)]
pub fn modules_wanted() -> String {
    #[allow(unused_mut)]
    let mut wanted = paperloom_core::host::modules_wanted();
    #[cfg(feature = "render")]
    if paperloom_render::ocr::take_wanted() {
        wanted.push("ocr");
    }
    wanted.join(",")
}

// --------------------------------------------------------------------------- files in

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
        // With room for what a protected file may get added at its end (see `trailer.rs` of
        // the core), so that the file does not have to move for it.
        InputBuffer { bytes: Vec::with_capacity(expected + paperloom_core::trailer::ROOM_FOR_PROTECTION) }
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

// --------------------------------------------------------------------------- questions

/// Whether a PDF can be opened (with this password, if it needs one) and what is in it, as JSON:
/// `pages`, `protected`, `repaired`, `version`. Throws `PASSWORD_REQUIRED`, `WRONG_PASSWORD` or
/// `CORRUPT_FILE` like a job would.
#[wasm_bindgen(js_name = describePdf)]
pub fn describe_pdf(name: String, data: InputBuffer, password: Option<String>) -> Result<String, JsValue> {
    let mut input = InputFile { name, bytes: data.bytes, password };
    input.prepare();
    paperloom_core::pdf::describe_pdf(&input)
        .map(|facts| map_to_json(&facts))
        .map_err(thrown)
}

/// What a PDF says about itself, as JSON: `pages`, `metadata` (title, author and so on), `hasXmp`.
#[wasm_bindgen(js_name = documentInfo)]
pub fn document_info(name: String, data: InputBuffer, password: Option<String>) -> Result<String, JsValue> {
    let mut input = InputFile { name, bytes: data.bytes, password };
    input.prepare();
    paperloom_core::metadata::document_info(&input)
        .map(|facts| map_to_json(&facts))
        .map_err(thrown)
}

// --------------------------------------------------------------------------- a job

/// Hands the pieces of a file that is being written to two functions of the worker.
struct Receiver<'a> {
    piece: &'a Function,
    external: &'a Function,
    /// What a function of the worker threw; it is thrown on as it is.
    thrown: Option<JsValue>,
}

impl Receiver<'_> {
    fn pass(&mut self, result: Result<JsValue, JsValue>) -> Outcome<()> {
        result.map(|_| ()).map_err(|error| {
            self.thrown = Some(error);
            EngineError::internal("the receiver of the file failed")
        })
    }
}

impl Sink for Receiver<'_> {
    fn write(&mut self, bytes: &[u8]) -> Outcome<()> {
        // A copy in the worker's own memory: nothing outside the engine ever points into it.
        let result = self.piece.call1(&JsValue::NULL, &Uint8Array::from(bytes));
        self.pass(result)
    }

    fn external(&mut self, index: usize, length: usize) -> Outcome<()> {
        let result = self.external.call2(&JsValue::NULL, &JsValue::from_f64(index as f64), &JsValue::from_f64(length as f64));
        self.pass(result)
    }
}

/// One job, for any tool:
///
/// 1. while `fontWanted()` names a font file: prepare it with the fonts module and hand it in (`font`);
/// 2. hand in the files that are used but not worked on (`assetJpeg`, `assetFrames`);
/// 3. for every file: `add` (or `pushFrame` and `addFrames` for a decoded picture), then write
///    what is due: `while (next()) { ...; write(...) }`;
/// 4. `complete()`, write what is due once more, and `finish()`.
///
/// Between `next` and `write` the large streams of a protected file may be encrypted by the
/// worker with the platform's cipher (`bulk...`); the engine encrypts the rest while it writes.
#[wasm_bindgen]
pub struct Session {
    session: paperloom_core::Session,
    frames: Vec<RasterFrame>,
}

#[wasm_bindgen]
impl Session {
    #[wasm_bindgen(constructor)]
    pub fn new(tool: &str, options: &JsValue, expected: usize, seed: Option<String>, progress: Function) -> Result<Session, JsValue> {
        let options = entries_from_js(options, 0);
        let session = paperloom_core::Session::with_tools(tool, &options, expected, environment(seed, progress), crate::FACTORY).map_err(thrown)?;
        Ok(Session { session, frames: Vec::new() })
    }

    /// Streams of at least this many bytes of a protected result are offered to the caller for
    /// encryption; a negative number offers none.
    #[wasm_bindgen(js_name = setBulkThreshold)]
    pub fn set_bulk_threshold(&mut self, threshold: f64) {
        self.session.set_bulk_threshold((threshold >= 0.0).then_some(threshold as usize));
    }

    /// The name of a font file the job needs for characters the built-in fonts lack.
    #[wasm_bindgen(js_name = fontWanted)]
    pub fn font_wanted(&self) -> Option<String> {
        self.session.font_wanted().map(|(file, _)| file.to_string())
    }

    /// The characters the font file that `fontWanted` names is needed for.
    #[wasm_bindgen(js_name = fontCharacters)]
    pub fn font_characters(&self) -> String {
        self.session.font_wanted().map(|(_, characters)| characters).unwrap_or_default()
    }

    /// The font that was asked for, as the fonts module prepared it.
    pub fn font(&mut self, prepared: &[u8]) -> Result<(), JsValue> {
        self.session.font(Some(prepared)).map_err(thrown)
    }

    pub fn add(&mut self, name: String, data: InputBuffer, password: Option<String>) -> Result<(), JsValue> {
        self.session.add(InputFile { name, bytes: data.bytes, password }).map_err(thrown)
    }

    /// One decoded frame of the picture that `addFrames` or `assetFrames` will take; the pixel
    /// data comes from the decoder module, already compressed.
    #[wasm_bindgen(js_name = pushFrame)]
    pub fn push_frame(&mut self, width: u32, height: u32, components: u8, dpi_x: f64, dpi_y: f64, samples: Vec<u8>, alpha: Option<Vec<u8>>) {
        self.frames.push(RasterFrame { width, height, components, samples, alpha, dpi: (dpi_x, dpi_y) });
    }

    /// Add the picture whose frames were pushed.
    #[wasm_bindgen(js_name = addFrames)]
    pub fn add_frames(&mut self, name: String) -> Result<(), JsValue> {
        let frames = std::mem::take(&mut self.frames);
        self.session.picture(&name, Picture::Frames(frames)).map_err(thrown)
    }

    /// A JPEG file that is used, not worked on: the picture of a watermark, or one that is
    /// placed on a page. The tool it is given to refuses a file it cannot use.
    #[wasm_bindgen(js_name = assetJpeg)]
    pub fn asset_jpeg(&mut self, key: String, name: String, data: InputBuffer) -> Result<(), JsValue> {
        self.session.asset(&key, &name, Picture::Jpeg(data.bytes)).map_err(thrown)
    }

    /// The same for a picture whose frames were pushed; one that could not be decoded has none, and the tool refuses it.
    #[wasm_bindgen(js_name = assetFrames)]
    pub fn asset_frames(&mut self, key: String, name: String) -> Result<(), JsValue> {
        let frames = std::mem::take(&mut self.frames);
        self.session.asset(&key, &name, Picture::Frames(frames)).map_err(thrown)
    }

    /// Every file has been added.
    pub fn complete(&mut self) {
        self.session.complete();
    }

    /// Prepare the next result. True when there is one; it then has to be written with `write`.
    pub fn next(&mut self) -> Result<bool, JsValue> {
        self.session.next().map_err(thrown)
    }

    /// True when the result that is ready will be written protected.
    #[wasm_bindgen(js_name = currentProtected)]
    pub fn current_protected(&self) -> bool {
        self.session.protected()
    }

    /// How many streams of the result that is ready the caller may encrypt.
    #[wasm_bindgen(js_name = bulkCount)]
    pub fn bulk_count(&self) -> usize {
        self.session.bulk_count()
    }

    #[wasm_bindgen(js_name = bulkKey)]
    pub fn bulk_key(&self, index: usize) -> Vec<u8> {
        self.session.bulk_key(index).to_vec()
    }

    #[wasm_bindgen(js_name = bulkIv)]
    pub fn bulk_iv(&self, index: usize) -> Vec<u8> {
        self.session.bulk_iv(index).to_vec()
    }

    /// Where the content of a stream sits in the engine's memory. The address is only good until
    /// the next call into the engine.
    #[wasm_bindgen(js_name = bulkPointer)]
    pub fn bulk_pointer(&self, index: usize) -> usize {
        self.session.bulk_plaintext(index).as_ptr() as usize
    }

    #[wasm_bindgen(js_name = bulkLength)]
    pub fn bulk_length(&self, index: usize) -> usize {
        self.session.bulk_plaintext(index).len()
    }

    /// The caller has encrypted stream `index` and keeps its `length` bytes until the file is
    /// written; the engine lets go of the stream's content.
    #[wasm_bindgen(js_name = bulkTaken)]
    pub fn bulk_taken(&mut self, index: usize, length: usize) -> Result<(), JsValue> {
        self.session.bulk_taken(index, length).map_err(thrown)
    }

    /// Write the result that is ready. `piece(bytes)` is called with every piece of the file, in
    /// order; `external(index, length)` where the stream the caller encrypted belongs.
    pub fn write(&mut self, piece: &Function, external: &Function) -> Result<(), JsValue> {
        let mut receiver = Receiver { piece, external, thrown: None };
        let written = self.session.write(&mut receiver);
        match (written, receiver.thrown) {
            (Ok(()), _) => Ok(()),
            (Err(_), Some(error)) => Err(error),
            (Err(error), None) => Err(thrown(error)),
        }
    }

    /// How many results have been written.
    pub fn written(&self) -> usize {
        self.session.written()
    }

    /// The end of the job: statistics, notes and what is known about each file, as JSON.
    pub fn finish(self) -> Result<String, JsValue> {
        let result = self.session.finish().map_err(thrown)?;
        let outputs = result
            .outputs
            .iter()
            .map(|output| {
                let mut entry = vec![
                    ("name".to_string(), Value::from(output.name.as_str())),
                    ("mime".to_string(), Value::from(output.mime.as_str())),
                    ("size".to_string(), Value::from(output.size)),
                ];
                entry.extend(output.extra.iter().cloned());
                Value::Map(entry)
            })
            .collect();
        Ok(map_to_json(&[
            ("outputs".to_string(), Value::List(outputs)),
            ("stats".to_string(), Value::Map(result.stats)),
            ("notes".to_string(), Value::List(result.notes.into_iter().map(Value::from).collect())),
        ]))
    }
}

/// The error for a picture that the decoder module could not read, in the engine's own words.
#[wasm_bindgen(js_name = unreadableImage)]
pub fn unreadable_image(name: &str, index: usize, too_many_pixels: bool) -> JsValue {
    thrown(if too_many_pixels { images::too_many_pixels(name) } else { images::unreadable_image(name, index) })
}

/// The error for a file that cannot be used as what it was given for, such as a watermark that is no picture.
#[wasm_bindgen(js_name = unusableAsset)]
pub fn unusable_asset(key: &str, name: &str) -> JsValue {
    thrown(paperloom_core::tools::unusable_asset(key, name))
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

/// Everything the engine holds right now, as a list of [address, size] in the order of the
/// addresses: for looking into fragmentation (scripts/experiments/trace-allocations.mjs).
#[cfg(feature = "trace-alloc")]
#[wasm_bindgen(js_name = diagnosticHeld)]
pub fn diagnostic_held() -> String {
    let blocks = alloc::held_blocks(20_000);
    let mut text = String::with_capacity(blocks.len() * 24 + 2);
    text.push('[');
    for (index, (address, size)) in blocks.iter().enumerate() {
        if index > 0 {
            text.push(',');
        }
        text.push_str(&format!("[{address},{size}]"));
    }
    text.push(']');
    text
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

// --------------------------------------------------------------------------- the tools for forms
//
// What follows exists only in the modules that hold those tools (the feature `edit`). It stands
// at the end of the file so that nothing above it moves: the core is then built from the same
// lines as before, whatever is added here.

/// The fields of the form of a PDF, as JSON: `fields` - each with its name, kind, page, place
/// and value -, `xfa` and `pages`. Asked of a module that has the tools for forms; the core
/// alone does not know what a form is.
#[cfg(feature = "edit")]
#[wasm_bindgen(js_name = formFields)]
pub fn form_fields(name: String, data: InputBuffer, password: Option<String>) -> Result<String, JsValue> {
    let mut input = InputFile { name, bytes: data.bytes, password };
    input.prepare();
    paperloom_edit::forms::describe(&input)
        .map(|facts| map_to_json(&facts))
        .map_err(thrown)
}

// --------------------------------------------------------------------------- reading scanned pages
//
// Only in the module that draws pages (the feature `render`): it draws a page that has no text
// of its own, and what reads the picture is given to it here.

/// Give the engine its reader of scanned pages: a function `(pixels, width, height, dpi)` that
/// answers with the text of the picture, or throws. `pixels` - four bytes a pixel - is a view
/// into the engine's memory and good only until the function returns: the reader has to take
/// what it needs before it does anything else. The reader is a module of its own; see
/// `modulesWanted`.
#[cfg(feature = "render")]
#[wasm_bindgen(js_name = setTextReader)]
pub fn set_text_reader(reader: Function) {
    paperloom_render::ocr::set_reader(Box::new(move |pixels, width, height, dpi| {
        // Not a copy: a page at 300 dots per inch is 35 MB, and the reader copies it into its
        // own memory at once. Nothing of the engine runs while the reader does.
        let view = unsafe { Uint8Array::view(pixels) };
        let given = Array::of4(&view, &JsValue::from(width), &JsValue::from(height), &JsValue::from_f64(dpi));
        let answer = js_sys::Reflect::apply(&reader, &JsValue::NULL, &given).map_err(|thrown| {
            let said = thrown.as_string().or_else(|| js_sys::Reflect::get(&thrown, &JsValue::from_str("message")).ok().and_then(|message| message.as_string()));
            said.unwrap_or_else(|| "the reader failed".to_string())
        })?;
        answer.as_string().ok_or_else(|| "the reader gave no text".to_string())
    }));
}
