//! A JPEG file from pixels, written with little memory.
//!
//! Baseline JPEG (ITU-T T.81) with 8 bits a sample: colour at full resolution, which keeps
//! coloured text and thin coloured lines sharp, or grey.
//!
//! The code tables are made for the picture. On a page of text that makes the file a third
//! smaller than the tables of the standard would, on a photograph a tenth. For that every value
//! has to be known before the first one is written, and an encoder usually keeps the whole
//! picture a second and third time for it: as planes of samples and as numbers of 16 bits - nine
//! bytes for every pixel, on top of the pixels themselves. Here the values are kept as what
//! will be written: the same symbols, a byte or two each. There are far fewer of them than
//! pixels, because most values of a JPEG file are zero and a run of zeros is one symbol. A page
//! of text at 300 dots per inch needs a megabyte for them instead of 78.
//!
//! The transform is the accurate integer one of the Independent JPEG Group's software
//! (jfdctint.c, after Loeffler, Ligtenberg and Moschytz), and the quantisation tables are those
//! of the standard, scaled the way that software scales them: "quality 88" means here what it
//! means in most other programs.

/// The order in which the 64 values of a block are written: from the coarse to the fine.
const ZIGZAG: [u8; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23,
    30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

/// The step sizes of the standard (Annex K) for lightness and for colour, at quality 50.
const LIGHTNESS_STEPS: [u8; 64] = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24,
    35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const COLOUR_STEPS: [u8; 64] = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

/// Division by a step size as a multiplication: `(value * reciprocal) >> RECIPROCAL_BITS`.
const RECIPROCAL_BITS: u32 = 27;

/// The step sizes for one kind of sample at one quality.
struct Steps {
    /// As they are written into the file.
    sizes: [u8; 64],
    /// Eight times the size (the transform gives eight times the value), by position in the block.
    divisors: [u32; 64],
    reciprocals: [u64; 64],
}

impl Steps {
    fn new(at_50: &[u8; 64], quality: u8) -> Self {
        let quality = u32::from(quality.clamp(1, 100));
        let scale = if quality < 50 { 5000 / quality } else { 200 - quality * 2 };
        let mut steps = Self { sizes: [1; 64], divisors: [8; 64], reciprocals: [0; 64] };
        for (position, &step) in at_50.iter().enumerate() {
            let size = ((u32::from(step) * scale + 50) / 100).clamp(1, 255);
            steps.sizes[position] = size as u8;
            steps.divisors[position] = size * 8;
            steps.reciprocals[position] = reciprocal(size * 8);
        }
        steps
    }

    /// A value of the transform as a number of steps, rounded to the nearest.
    #[inline(always)]
    fn count(&self, value: i32, position: usize) -> i32 {
        let steps = divided(value.unsigned_abs() + self.divisors[position] / 2, self.reciprocals[position]) as i32;
        if value < 0 {
            -steps
        } else {
            steps
        }
    }
}

/// `divided(value, reciprocal(divisor))` is `value / divisor` for every value below 65,536 and
/// every divisor up to 2,048 (the test below tries them all).
fn reciprocal(divisor: u32) -> u64 {
    (1u64 << RECIPROCAL_BITS).div_ceil(u64::from(divisor))
}

#[inline(always)]
fn divided(value: u32, reciprocal: u64) -> u32 {
    ((u64::from(value) * reciprocal) >> RECIPROCAL_BITS) as u32
}

/// The transform of one block of 8 by 8 samples, in place: from samples to waves, coarse ones
/// first. The result is eight times the true value. Arithmetic of jfdctint.c.
fn transform(block: &mut [i32; 64]) {
    const BITS: u32 = 13;
    const EXTRA: u32 = 2;
    const C0_298: i32 = 2446;
    const C0_390: i32 = 3196;
    const C0_541: i32 = 4433;
    const C0_765: i32 = 6270;
    const C0_899: i32 = 7373;
    const C1_175: i32 = 9633;
    const C1_501: i32 = 12299;
    const C1_847: i32 = 15137;
    const C1_961: i32 = 16069;
    const C2_053: i32 = 16819;
    const C2_562: i32 = 20995;
    const C3_072: i32 = 25172;
    #[inline(always)]
    fn scaled(value: i32, by: u32) -> i32 {
        (value + (1 << (by - 1))) >> by
    }

    // Rows.
    for row in block.chunks_exact_mut(8) {
        let (sum0, difference0) = (row[0] + row[7], row[0] - row[7]);
        let (sum1, difference1) = (row[1] + row[6], row[1] - row[6]);
        let (sum2, difference2) = (row[2] + row[5], row[2] - row[5]);
        let (sum3, difference3) = (row[3] + row[4], row[3] - row[4]);

        let (outer, outer_difference) = (sum0 + sum3, sum0 - sum3);
        let (inner, inner_difference) = (sum1 + sum2, sum1 - sum2);
        row[0] = (outer + inner) << EXTRA;
        row[4] = (outer - inner) << EXTRA;
        let shared = (inner_difference + outer_difference) * C0_541;
        row[2] = scaled(shared + outer_difference * C0_765, BITS - EXTRA);
        row[6] = scaled(shared - inner_difference * C1_847, BITS - EXTRA);

        let (mut odd3, mut odd2, mut odd1, mut odd0) = (difference3, difference2, difference1, difference0);
        let mut z1 = odd3 + odd0;
        let mut z2 = odd2 + odd1;
        let mut z3 = odd3 + odd1;
        let mut z4 = odd2 + odd0;
        let z5 = (z3 + z4) * C1_175;
        odd3 *= C0_298;
        odd2 *= C2_053;
        odd1 *= C3_072;
        odd0 *= C1_501;
        z1 *= -C0_899;
        z2 *= -C2_562;
        z3 = z3 * -C1_961 + z5;
        z4 = z4 * -C0_390 + z5;
        row[7] = scaled(odd3 + z1 + z3, BITS - EXTRA);
        row[5] = scaled(odd2 + z2 + z4, BITS - EXTRA);
        row[3] = scaled(odd1 + z2 + z3, BITS - EXTRA);
        row[1] = scaled(odd0 + z1 + z4, BITS - EXTRA);
    }

    // Columns.
    for column in 0..8 {
        let at = |row: usize| block[row * 8 + column];
        let (sum0, difference0) = (at(0) + at(7), at(0) - at(7));
        let (sum1, difference1) = (at(1) + at(6), at(1) - at(6));
        let (sum2, difference2) = (at(2) + at(5), at(2) - at(5));
        let (sum3, difference3) = (at(3) + at(4), at(3) - at(4));

        let (outer, outer_difference) = (sum0 + sum3, sum0 - sum3);
        let (inner, inner_difference) = (sum1 + sum2, sum1 - sum2);
        block[column] = scaled(outer + inner, EXTRA);
        block[32 + column] = scaled(outer - inner, EXTRA);
        let shared = (inner_difference + outer_difference) * C0_541;
        block[16 + column] = scaled(shared + outer_difference * C0_765, BITS + EXTRA);
        block[48 + column] = scaled(shared - inner_difference * C1_847, BITS + EXTRA);

        let (mut odd3, mut odd2, mut odd1, mut odd0) = (difference3, difference2, difference1, difference0);
        let mut z1 = odd3 + odd0;
        let mut z2 = odd2 + odd1;
        let mut z3 = odd3 + odd1;
        let mut z4 = odd2 + odd0;
        let z5 = (z3 + z4) * C1_175;
        odd3 *= C0_298;
        odd2 *= C2_053;
        odd1 *= C3_072;
        odd0 *= C1_501;
        z1 *= -C0_899;
        z2 *= -C2_562;
        z3 = z3 * -C1_961 + z5;
        z4 = z4 * -C0_390 + z5;
        block[56 + column] = scaled(odd3 + z1 + z3, BITS + EXTRA);
        block[40 + column] = scaled(odd2 + z2 + z4, BITS + EXTRA);
        block[24 + column] = scaled(odd1 + z2 + z3, BITS + EXTRA);
        block[8 + column] = scaled(odd0 + z1 + z4, BITS + EXTRA);
    }
}

/// How a number is written: how many bits it has, and those bits.
#[inline(always)]
fn as_written(value: i32) -> (u8, u16) {
    let size = (32 - value.unsigned_abs().leading_zeros()) as u8;
    // A negative number is written as one less, in as many bits.
    let bits = if value < 0 { (value - 1) & ((1 << size) - 1) } else { value };
    (size, bits as u16)
}

/// "The rest of the block is zero."
const END_OF_BLOCK: u8 = 0x00;
/// "Sixteen zeros."
const SIXTEEN_ZEROS: u8 = 0xF0;

/// What will be written, kept until the code tables are known: for every symbol its byte and,
/// after it, the bits that go with it - none, one byte or two.
///
/// Kept in pieces of a fixed size: a piece is never moved to make room, and never needs more
/// room in one stretch than a piece.
struct Symbols {
    pieces: Vec<Vec<u8>>,
}

const PIECE: usize = 256 * 1024;

impl Symbols {
    fn new() -> Self {
        Self { pieces: vec![Vec::with_capacity(PIECE)] }
    }

    #[inline(always)]
    fn push(&mut self, symbol: u8, size: u8, bits: u16) {
        let mut piece = self.pieces.last_mut().expect("there is always a piece");
        if piece.len() + 3 > PIECE {
            self.pieces.push(Vec::with_capacity(PIECE));
            piece = self.pieces.last_mut().expect("just added");
        }
        piece.push(symbol);
        if size > 0 {
            piece.push(bits as u8);
            if size > 8 {
                piece.push((bits >> 8) as u8);
            }
        }
    }
}

/// How often each symbol occurs, for the two kinds of table (the first value of a block, and
/// the others) and the two kinds of sample (lightness, colour).
struct Counts {
    first: [[u32; 257]; 2],
    others: [[u32; 257]; 2],
}

/// The bits of a file as they are written.
struct Bits {
    file: Vec<u8>,
    held: u64,
    count: u32,
}

impl Bits {
    #[inline(always)]
    fn put(&mut self, bits: u32, size: u32) {
        self.held = (self.held << size) | u64::from(bits);
        self.count += size;
        while self.count >= 8 {
            self.count -= 8;
            let byte = (self.held >> self.count) as u8;
            self.file.push(byte);
            if byte == 0xFF {
                // So that no byte of the picture can be taken for a marker.
                self.file.push(0);
            }
        }
    }

    fn finish(&mut self) {
        if self.count > 0 {
            let room = 8 - self.count;
            self.put((1 << room) - 1, room);
        }
    }
}

/// A code table: for every symbol its code and the length of the code, and the two lists the
/// file describes the table with.
struct Codes {
    code: [u16; 256],
    length: [u8; 256],
    /// How many codes there are of each length from 1 to 16.
    lengths: [u8; 16],
    /// The symbols, shortest code first.
    symbols: Vec<u8>,
}

impl Codes {
    /// The table that writes symbols occurring this often in the fewest bits, with no code
    /// longer than 16 bits (T.81, K.2 and K.3).
    fn fitted(counts: &[u32; 257]) -> Self {
        let mut frequency = *counts;
        // A symbol that never occurs takes the code of all ones, which the format reserves.
        frequency[256] = 1;
        let mut size = [0u8; 257];
        let mut next: [i32; 257] = [-1; 257];
        loop {
            // The two rarest. Among equals the later symbol goes first.
            let mut rarest: i32 = -1;
            let mut least = u32::MAX;
            for (symbol, &count) in frequency.iter().enumerate() {
                if count > 0 && count <= least {
                    least = count;
                    rarest = symbol as i32;
                }
            }
            let mut second: i32 = -1;
            let mut least = u32::MAX;
            for (symbol, &count) in frequency.iter().enumerate() {
                if count > 0 && count <= least && symbol as i32 != rarest {
                    least = count;
                    second = symbol as i32;
                }
            }
            if second < 0 {
                break;
            }
            let (mut one, mut other) = (rarest as usize, second as usize);
            frequency[one] = frequency[one].saturating_add(frequency[other]);
            frequency[other] = 0;
            // Every symbol of the two groups gets a bit longer; the groups become one.
            size[one] += 1;
            while next[one] >= 0 {
                one = next[one] as usize;
                size[one] += 1;
            }
            next[one] = other as i32;
            size[other] += 1;
            while next[other] >= 0 {
                other = next[other] as usize;
                size[other] += 1;
            }
        }

        // 257 symbols can give codes of far more than 16 bits; the count per length is cut down to 16.
        let mut of_length = [0u32; 258];
        for &bits in &size {
            if bits > 0 {
                of_length[usize::from(bits)] += 1;
            }
        }
        for length in (17..of_length.len()).rev() {
            while of_length[length] > 0 {
                let mut shorter = length - 2;
                while of_length[shorter] == 0 {
                    shorter -= 1;
                }
                of_length[length] -= 2;
                of_length[length - 1] += 1;
                of_length[shorter + 1] += 2;
                of_length[shorter] -= 1;
            }
        }
        // The symbol that never occurs has the longest code: it is taken out again.
        let mut longest = 16;
        while longest > 0 && of_length[longest] == 0 {
            longest -= 1;
        }
        of_length[longest] = of_length[longest].saturating_sub(1);

        let mut table = Self { code: [0; 256], length: [0; 256], lengths: [0; 16], symbols: Vec::with_capacity(256) };
        for (length, &count) in of_length[1..=16].iter().enumerate() {
            table.lengths[length] = count as u8;
        }
        // Shortest codes for the most frequent symbols: by the length each got above, then by value.
        for bits in 1..=u8::MAX {
            for symbol in 0..256usize {
                if size[symbol] == bits {
                    table.symbols.push(symbol as u8);
                }
            }
        }
        let mut code = 0u32;
        let mut at = 0;
        for (length, &count) in table.lengths.iter().enumerate() {
            for _ in 0..count {
                let symbol = usize::from(table.symbols[at]);
                table.code[symbol] = code as u16;
                table.length[symbol] = length as u8 + 1;
                code += 1;
                at += 1;
            }
            code <<= 1;
        }
        table
    }

    /// How many bits the symbols take in this table, without the bits that go with them.
    fn bits(&self, counts: &[u32; 257]) -> u64 {
        (0..256).map(|symbol| u64::from(counts[symbol]) * u64::from(self.length[symbol])).sum()
    }
}

/// The pixels of a picture as the encoder reads them.
pub struct Source<'a> {
    pub data: &'a [u8],
    pub width: u32,
    pub height: u32,
    /// Bytes for each pixel: 1 (grey), 2 (grey, alpha), 3 (red, green, blue) or 4 (red, green,
    /// blue, alpha).
    pub channels: u8,
    /// With `false` the alpha is passed over; with `true` what shows through is white paper.
    pub blend: bool,
}

/// Eight rows of samples of one kind, from which the blocks are taken.
struct Band {
    samples: Vec<i16>,
    width: usize,
}

impl Band {
    fn new(width: usize) -> Self {
        Self { samples: vec![0; width * 8], width }
    }

    /// The block that starts at `column`. True if all its samples are the same.
    #[inline(always)]
    fn block(&self, column: usize, block: &mut [i32; 64]) -> bool {
        let first = self.samples[column];
        let mut flat = true;
        for row in 0..8 {
            let line = &self.samples[row * self.width + column..row * self.width + column + 8];
            for (target, &sample) in block[row * 8..row * 8 + 8].iter_mut().zip(line) {
                *target = i32::from(sample);
                flat &= sample == first;
            }
        }
        flat
    }
}

#[inline(always)]
fn on_white(value: u8, alpha: u8) -> u8 {
    let alpha = u32::from(alpha);
    ((u32::from(value) * alpha + 255 * (255 - alpha) + 127) / 255) as u8
}

/// The largest side of a JPEG picture.
pub const LONGEST_SIDE: u32 = 65_535;

/// The file for `source`. `quality` runs from 1 to 100; `density` (dots per inch) is written
/// into the file, so that a program that prints the picture knows its size.
///
/// Nothing for a picture that the format cannot hold: no pixels, or a side longer than 65,535.
pub fn encode(source: &Source<'_>, quality: u8, density: Option<u16>) -> Option<Vec<u8>> {
    let (width, height) = (source.width as usize, source.height as usize);
    let channels = usize::from(source.channels);
    if width == 0 || height == 0 || source.width > LONGEST_SIDE || source.height > LONGEST_SIDE || !(1..=4).contains(&channels) || source.data.len() != width * height * channels
    {
        return None;
    }
    let colour = channels >= 3;
    let kinds = if colour { 3 } else { 1 };
    let steps = [Steps::new(&LIGHTNESS_STEPS, quality), Steps::new(&COLOUR_STEPS, quality)];

    // ---- First pass: every block becomes symbols, and the symbols are counted.
    let across = width.div_ceil(8);
    let down = height.div_ceil(8);
    let padded = across * 8;
    let mut bands: Vec<Band> = (0..kinds).map(|_| Band::new(padded)).collect();
    let mut symbols = Symbols::new();
    let mut counts = Counts { first: [[0; 257]; 2], others: [[0; 257]; 2] };
    // Bits that go with the symbols: their number does not depend on the tables.
    let mut plain_bits = 0u64;
    let mut before = [0i32; 3];
    let mut block = [0i32; 64];

    for band_row in 0..down {
        for row in 0..8 {
            // Below the picture its last row is repeated, to its right its last column.
            let y = (band_row * 8 + row).min(height - 1);
            let line = &source.data[y * width * channels..(y + 1) * width * channels];
            let start = row * padded;
            if colour {
                let (lightness, rest) = bands.split_at_mut(1);
                let (blue, red) = rest.split_at_mut(1);
                let lightness = &mut lightness[0].samples[start..start + padded];
                let blue = &mut blue[0].samples[start..start + padded];
                let red = &mut red[0].samples[start..start + padded];
                for (x, pixel) in line.chunks_exact(channels).enumerate() {
                    let (mut r, mut g, mut b) = (pixel[0], pixel[1], pixel[2]);
                    if source.blend && channels == 4 && pixel[3] != 255 {
                        r = on_white(r, pixel[3]);
                        g = on_white(g, pixel[3]);
                        b = on_white(b, pixel[3]);
                    }
                    let (r, g, b) = (i32::from(r), i32::from(g), i32::from(b));
                    // Lightness and two colour differences (JFIF), in sixteen bits of fraction.
                    lightness[x] = (((19595 * r + 38470 * g + 7471 * b + 0x7FFF) >> 16) - 128) as i16;
                    blue[x] = (((-11059 * r - 21709 * g + 32768 * b + (128 << 16) + 0x7FFF) >> 16) - 128) as i16;
                    red[x] = (((32768 * r - 27439 * g - 5329 * b + (128 << 16) + 0x7FFF) >> 16) - 128) as i16;
                }
                for samples in [lightness, blue, red] {
                    let last = samples[width - 1];
                    samples[width..].fill(last);
                }
            } else {
                let samples = &mut bands[0].samples[start..start + padded];
                for (x, pixel) in line.chunks_exact(channels).enumerate() {
                    let value = if source.blend && channels == 2 && pixel[1] != 255 { on_white(pixel[0], pixel[1]) } else { pixel[0] };
                    samples[x] = i16::from(value) - 128;
                }
                let last = samples[width - 1];
                samples[width..].fill(last);
            }
        }

        for column in (0..padded).step_by(8) {
            for (kind, band) in bands.iter().enumerate() {
                let table = usize::from(kind > 0);
                let steps = &steps[table];
                let flat = band.block(column, &mut block);
                let first = if flat {
                    // One shade all over: the transform has one value, the sum of the samples.
                    steps.count(block[0] * 64, 0)
                } else {
                    transform(&mut block);
                    steps.count(block[0], 0)
                };
                let (size, bits) = as_written(first - before[kind]);
                before[kind] = first;
                counts.first[table][usize::from(size)] += 1;
                plain_bits += u64::from(size);
                symbols.push(size, size, bits);
                if flat {
                    counts.others[table][usize::from(END_OF_BLOCK)] += 1;
                    symbols.push(END_OF_BLOCK, 0, 0);
                    continue;
                }
                let mut zeros = 0u8;
                for &position in &ZIGZAG[1..] {
                    let position = usize::from(position);
                    let value = steps.count(block[position], position);
                    if value == 0 {
                        zeros += 1;
                        continue;
                    }
                    while zeros >= 16 {
                        counts.others[table][usize::from(SIXTEEN_ZEROS)] += 1;
                        symbols.push(SIXTEEN_ZEROS, 0, 0);
                        zeros -= 16;
                    }
                    // No value of a picture of 8 bits is larger; the format has no symbol for one.
                    let (size, bits) = as_written(value.clamp(-1023, 1023));
                    let symbol = (zeros << 4) | size;
                    counts.others[table][usize::from(symbol)] += 1;
                    plain_bits += u64::from(size);
                    symbols.push(symbol, size, bits);
                    zeros = 0;
                }
                if zeros > 0 {
                    counts.others[table][usize::from(END_OF_BLOCK)] += 1;
                    symbols.push(END_OF_BLOCK, 0, 0);
                }
            }
        }
    }
    drop(bands);

    // ---- The tables for these symbols.
    let tables = if colour { 2 } else { 1 };
    let first_codes: Vec<Codes> = (0..tables).map(|table| Codes::fitted(&counts.first[table])).collect();
    let other_codes: Vec<Codes> = (0..tables).map(|table| Codes::fitted(&counts.others[table])).collect();
    let picture_bits: u64 = plain_bits + (0..tables).map(|table| first_codes[table].bits(&counts.first[table]) + other_codes[table].bits(&counts.others[table])).sum::<u64>();

    // ---- The file. Its size is known but for the bytes that are doubled.
    let picture_bytes = picture_bits.div_ceil(8) as usize;
    let mut file = Vec::with_capacity(1024 + picture_bytes + picture_bytes / 64);
    let segment = |file: &mut Vec<u8>, marker: u8, content: &[u8]| {
        file.extend_from_slice(&[0xFF, marker]);
        file.extend_from_slice(&((content.len() + 2) as u16).to_be_bytes());
        file.extend_from_slice(content);
    };
    file.extend_from_slice(&[0xFF, 0xD8]);
    let mut head = b"JFIF\0\x01\x02".to_vec();
    match density {
        Some(dots) => {
            head.push(1);
            head.extend_from_slice(&dots.max(1).to_be_bytes());
            head.extend_from_slice(&dots.max(1).to_be_bytes());
        }
        // No size is known: the pixels are square.
        None => head.extend_from_slice(&[0, 0, 1, 0, 1]),
    }
    head.extend_from_slice(&[0, 0]);
    segment(&mut file, 0xE0, &head);
    for (table, steps) in steps.iter().enumerate().take(tables) {
        let mut content = vec![table as u8];
        content.extend(ZIGZAG.iter().map(|&position| steps.sizes[usize::from(position)]));
        segment(&mut file, 0xDB, &content);
    }
    let mut frame = vec![8];
    frame.extend_from_slice(&(source.height as u16).to_be_bytes());
    frame.extend_from_slice(&(source.width as u16).to_be_bytes());
    frame.push(kinds as u8);
    for kind in 0..kinds {
        frame.extend_from_slice(&[kind as u8 + 1, 0x11, u8::from(kind > 0)]);
    }
    segment(&mut file, 0xC0, &frame);
    for table in 0..tables {
        for (class, codes) in [(0u8, &first_codes[table]), (1u8, &other_codes[table])] {
            let mut content = vec![(class << 4) | table as u8];
            content.extend_from_slice(&codes.lengths);
            content.extend_from_slice(&codes.symbols);
            segment(&mut file, 0xC4, &content);
        }
    }
    let mut scan = vec![kinds as u8];
    for kind in 0..kinds {
        let table = u8::from(kind > 0);
        scan.extend_from_slice(&[kind as u8 + 1, (table << 4) | table]);
    }
    scan.extend_from_slice(&[0, 63, 0]);
    segment(&mut file, 0xDA, &scan);

    // ---- Second pass: the symbols in their codes.
    let mut bits = Bits { file, held: 0, count: 0 };
    let mut kind = 0;
    // Which value of the block comes next; 0 is the first.
    let mut position = 0u32;
    for piece in &symbols.pieces {
        let mut at = 0;
        while at < piece.len() {
            let symbol = piece[at];
            at += 1;
            let table = usize::from(kind > 0);
            let size = if position == 0 { symbol } else { symbol & 15 };
            let codes = if position == 0 { &first_codes[table] } else { &other_codes[table] };
            bits.put(u32::from(codes.code[usize::from(symbol)]), u32::from(codes.length[usize::from(symbol)]));
            if size > 0 {
                let mut value = u32::from(piece[at]);
                at += 1;
                if size > 8 {
                    value |= u32::from(piece[at]) << 8;
                    at += 1;
                }
                bits.put(value, u32::from(size));
            }
            position = if position == 0 {
                1
            } else if symbol == END_OF_BLOCK {
                64
            } else if symbol == SIXTEEN_ZEROS {
                position + 16
            } else {
                position + u32::from(symbol >> 4) + 1
            };
            if position >= 64 {
                position = 0;
                kind = (kind + 1) % kinds;
            }
        }
    }
    drop(symbols);
    bits.finish();
    let mut file = bits.file;
    file.extend_from_slice(&[0xFF, 0xD9]);
    Some(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn division_by_multiplication_is_exact() {
        for divisor in 1..=2048u32 {
            let reciprocal = reciprocal(divisor);
            for value in 0..65_536u32 {
                assert_eq!(divided(value, reciprocal), value / divisor, "{value} / {divisor}");
            }
        }
    }

    #[test]
    fn step_sizes_follow_the_quality() {
        let middle = Steps::new(&LIGHTNESS_STEPS, 50);
        assert_eq!(middle.sizes, LIGHTNESS_STEPS);
        let best = Steps::new(&COLOUR_STEPS, 100);
        assert!(best.sizes.iter().all(|&size| size == 1));
        let coarse = Steps::new(&LIGHTNESS_STEPS, 1);
        assert_eq!(coarse.sizes[0], 255);
        // Rounded to the nearest step, away from zero at the half.
        let steps = Steps::new(&LIGHTNESS_STEPS, 50);
        assert_eq!(steps.divisors[0], 128);
        assert_eq!([steps.count(63, 0), steps.count(64, 0), steps.count(-63, 0), steps.count(-64, 0), steps.count(191, 0), steps.count(192, 0)], [0, 1, 0, -1, 1, 2]);
    }

    #[test]
    fn numbers_as_they_are_written() {
        assert_eq!(as_written(0), (0, 0));
        assert_eq!(as_written(1), (1, 1));
        assert_eq!(as_written(-1), (1, 0));
        assert_eq!(as_written(5), (3, 5));
        assert_eq!(as_written(-5), (3, 2));
        assert_eq!(as_written(1023), (10, 1023));
        assert_eq!(as_written(-2047), (11, 0));
    }

    #[test]
    fn the_transform_of_one_shade_is_its_sum() {
        for shade in [-128, -1, 0, 37, 127] {
            let mut block = [shade; 64];
            transform(&mut block);
            assert_eq!(block[0], shade * 64);
            assert!(block[1..].iter().all(|&value| value == 0));
        }
    }

    #[test]
    fn the_transform_agrees_with_its_definition() {
        // A block of every kind of content, against the sum of cosines the transform stands for.
        let mut state = 0x2545_F491u32;
        for round in 0..50 {
            let mut samples = [0i32; 64];
            for sample in samples.iter_mut() {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                *sample = if round % 2 == 0 { (state % 256) as i32 - 128 } else { ((state % 64) as i32 - 32) * (round / 17 + 1) };
            }
            let mut block = samples;
            transform(&mut block);
            for v in 0..8 {
                for u in 0..8 {
                    let mut sum = 0.0f64;
                    for y in 0..8 {
                        for x in 0..8 {
                            sum += f64::from(samples[y * 8 + x])
                                * ((2 * x + 1) as f64 * u as f64 * std::f64::consts::PI / 16.0).cos()
                                * ((2 * y + 1) as f64 * v as f64 * std::f64::consts::PI / 16.0).cos();
                        }
                    }
                    let scale = |index: usize| if index == 0 { std::f64::consts::FRAC_1_SQRT_2 } else { 1.0 };
                    // Eight times the true value.
                    let exact = 8.0 * 0.25 * scale(u) * scale(v) * sum;
                    assert!((f64::from(block[v * 8 + u]) - exact).abs() < 1.6, "value {u},{v}: {} against {exact}", block[v * 8 + u]);
                }
            }
        }
    }

    #[test]
    fn tables_give_short_codes_to_frequent_symbols_and_none_longer_than_16_bits() {
        // Frequencies that fall off so steeply that the plain construction needs more than 16 bits.
        let mut counts = [0u32; 257];
        let mut count = 1u32;
        for symbol in 0..30 {
            counts[symbol] = count;
            count = count.saturating_mul(2);
        }
        let table = Codes::fitted(&counts);
        assert_eq!(table.symbols.len(), 30);
        assert_eq!(table.lengths.iter().map(|&count| usize::from(count)).sum::<usize>(), 30);
        assert!(table.length[..30].iter().all(|&length| (1..=16).contains(&length)));
        assert_eq!(table.length[29], 1);
        assert!(table.length[0] >= table.length[15]);
        // No code is the beginning of another, and none is all ones.
        let codes: Vec<(u16, u8)> = (0..30).map(|symbol| (table.code[symbol], table.length[symbol])).collect();
        for (index, &(code, length)) in codes.iter().enumerate() {
            assert_ne!(u32::from(code), (1u32 << length) - 1, "symbol {index} has the code of all ones");
            for &(other, other_length) in &codes[index + 1..] {
                let shared = length.min(other_length);
                assert_ne!(code >> (length - shared), other >> (other_length - shared), "two codes begin alike");
            }
        }
        // One symbol alone still gets a code of one bit.
        let mut single = [0u32; 257];
        single[7] = 1000;
        let table = Codes::fitted(&single);
        assert_eq!((table.symbols.as_slice(), table.length[7], table.code[7]), (&[7u8][..], 1, 0));
    }

    #[test]
    fn refuses_what_the_format_cannot_hold() {
        assert!(encode(&Source { data: &[], width: 0, height: 0, channels: 3, blend: false }, 88, None).is_none());
        assert!(encode(&Source { data: &[0; 5], width: 2, height: 1, channels: 3, blend: false }, 88, None).is_none());
        let file = encode(&Source { data: &[200; 6], width: 2, height: 1, channels: 3, blend: false }, 88, Some(150)).expect("a file");
        assert_eq!(&file[..4], &[0xFF, 0xD8, 0xFF, 0xE0]);
        assert_eq!(&file[file.len() - 2..], &[0xFF, 0xD9]);
        // Dots per inch, twice, after "JFIF", its version and the unit.
        assert_eq!(&file[13..18], &[1, 0, 150, 0, 150]);
    }
}
