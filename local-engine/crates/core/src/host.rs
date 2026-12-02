//! What the engine needs from its surroundings: random bytes and somewhere to report progress.
//!
//! Both are passed in, so the same code runs in a browser worker, in the command-line runner and in
//! tests. With a seeded source of random bytes a job gives the same file, byte for byte, wherever it
//! runs; that is how the browser build is compared with the native one.

use sha2::{Digest, Sha256};

/// Decodes Brotli data of at most `limit` decoded bytes.
pub type BrotliDecoder = fn(input: &[u8], limit: usize) -> std::io::Result<Vec<u8>>;

/// Give the engine its Brotli decoder. The decoder is not part of the engine: next to no PDF
/// needs it, so the browser fetches it as a module of its own when one does.
pub fn set_brotli_decoder(decoder: BrotliDecoder) {
    brotli_decompressor::set_decoder(decoder);
}

/// Prepares a password with SASLprep, or says that it must not be used.
pub type PasswordPreparer = fn(&str) -> Result<String, ()>;

/// Give the engine the full preparation of passwords. The engine itself prepares passwords of
/// plain ASCII characters only; the Unicode tables that any other password needs are a module of
/// their own in the browser. (The native program has them built in, and this changes nothing.)
pub fn set_password_preparer(preparer: PasswordPreparer) {
    stringprep::set_preparer(preparer);
}

/// The names of the modules a job needed since this was last asked and that were not there:
/// `brotli` for a file with Brotli-compressed streams, `saslprep` for a password beyond plain
/// ASCII. What the engine made of that job is not to be used: the modules are to be fetched and
/// given to the engine, and the job run again.
pub fn modules_wanted() -> Vec<&'static str> {
    let mut wanted = Vec::new();
    if brotli_decompressor::take_wanted() {
        wanted.push("brotli");
    }
    if stringprep::take_wanted() {
        wanted.push("saslprep");
    }
    wanted
}

pub trait RandomSource {
    fn fill(&mut self, buffer: &mut [u8]);
}

/// The platform's cryptographic random source: `crypto.getRandomValues` in a browser.
pub struct SystemRandom;

impl RandomSource for SystemRandom {
    fn fill(&mut self, buffer: &mut [u8]) {
        // Without a secure random source no file may be encrypted, so stopping is the only safe answer.
        getrandom::fill(buffer).expect("the platform offers no secure random source");
    }
}

/// Reproducible bytes for tests and for comparing builds: SHA-256 over the seed and a counter.
/// Never used unless a seed is asked for explicitly.
pub struct SeededRandom {
    seed: [u8; 32],
    counter: u64,
    /// The bytes of the current round. They lie here and not in a list of their own: a list that
    /// is made anew every 32 bytes would be a small block in the middle of the memory that a
    /// large file has just left (see `kept.rs`).
    pool: [u8; 32],
    /// How many bytes of the pool have not been given out yet.
    left: usize,
}

impl SeededRandom {
    pub fn new(seed: &str) -> Self {
        Self { seed: Sha256::digest(seed.as_bytes()).into(), counter: 0, pool: [0; 32], left: 0 }
    }
}

impl RandomSource for SeededRandom {
    fn fill(&mut self, buffer: &mut [u8]) {
        for byte in buffer.iter_mut() {
            if self.left == 0 {
                let mut hasher = Sha256::new();
                hasher.update(self.seed);
                hasher.update(self.counter.to_le_bytes());
                self.counter += 1;
                self.pool = hasher.finalize().into();
                self.left = self.pool.len();
            }
            *byte = self.pool[self.pool.len() - self.left];
            self.left -= 1;
        }
    }
}

/// Random bytes from a seed when one is given, from the platform otherwise.
pub fn random_source(seed: Option<&str>) -> Box<dyn RandomSource> {
    match seed {
        Some(seed) => Box::new(SeededRandom::new(seed)),
        None => Box::new(SystemRandom),
    }
}

pub type ProgressSink = Box<dyn FnMut(f64, &str)>;

/// The surroundings of one job.
pub struct Env {
    pub random: Box<dyn RandomSource>,
    pub progress: ProgressSink,
}

impl Env {
    pub fn new(seed: Option<&str>, progress: ProgressSink) -> Self {
        Self { random: random_source(seed), progress }
    }

    /// A quiet environment for tests.
    pub fn seeded(seed: &str) -> Self {
        Self { random: Box::new(SeededRandom::new(seed)), progress: Box::new(|_, _| {}) }
    }

    pub fn report(&mut self, fraction: f64, message: &str) {
        (self.progress)(fraction.clamp(0.0, 1.0), message);
    }

    pub fn random_bytes<const LENGTH: usize>(&mut self) -> [u8; LENGTH] {
        let mut bytes = [0u8; LENGTH];
        self.random.fill(&mut bytes);
        bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeded_bytes_repeat_and_differ_by_seed() {
        let mut first = SeededRandom::new("one");
        let mut again = SeededRandom::new("one");
        let mut other = SeededRandom::new("two");
        let (mut a, mut b, mut c) = ([0u8; 100], [0u8; 100], [0u8; 100]);
        first.fill(&mut a);
        again.fill(&mut b);
        other.fill(&mut c);
        assert_eq!(a, b);
        assert_ne!(a, c);
        // Drawing in pieces gives the same stream as drawing at once.
        let mut pieces = SeededRandom::new("one");
        let mut d = [0u8; 100];
        for chunk in d.chunks_mut(7) {
            pieces.fill(chunk);
        }
        assert_eq!(a, d);
    }
}
