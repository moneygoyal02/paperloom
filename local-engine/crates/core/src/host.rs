//! What the engine needs from its surroundings: random bytes and somewhere to report progress.
//!
//! Both are passed in, so the same code runs in a browser worker, in the command-line runner and in
//! tests. With a seeded source of random bytes a job gives the same file, byte for byte, wherever it
//! runs; that is how the browser build is compared with the native one.

use sha2::{Digest, Sha256};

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
    pool: Vec<u8>,
}

impl SeededRandom {
    pub fn new(seed: &str) -> Self {
        Self { seed: Sha256::digest(seed.as_bytes()).into(), counter: 0, pool: Vec::new() }
    }
}

impl RandomSource for SeededRandom {
    fn fill(&mut self, buffer: &mut [u8]) {
        for byte in buffer.iter_mut() {
            if self.pool.is_empty() {
                let mut hasher = Sha256::new();
                hasher.update(self.seed);
                hasher.update(self.counter.to_le_bytes());
                self.counter += 1;
                self.pool = hasher.finalize().to_vec();
                self.pool.reverse();
            }
            *byte = self.pool.pop().unwrap_or(0);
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
