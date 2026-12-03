//! The JPEG writer of this crate against programs it shares no code with: two decoders, which
//! have to read back what was written, and a second encoder with the same settings, whose
//! pictures have to be the same.

use jpeg_encoder::{ColorType, Encoder, SamplingFactor};
use paperloom_render::jpeg::{encode, Source};
use zune_jpeg::zune_core::bytestream::ZCursor;
use zune_jpeg::JpegDecoder;

/// Numbers that look random and are the same in every run.
struct Dice(u32);

impl Dice {
    fn roll(&mut self) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0
    }
}

#[derive(Clone, Copy, Debug)]
enum Kind {
    /// One colour all over.
    Flat,
    /// Colours that change slowly, like the sky of a photograph.
    Soft,
    /// Black marks on white, like a page of text.
    Marks,
    /// Every pixel different from its neighbours: the worst a picture can be.
    Noise,
    /// A soft ground with fine grain on it, like a photograph.
    Photograph,
}

fn picture(kind: Kind, width: usize, height: usize, channels: usize, seed: u32) -> Vec<u8> {
    let mut dice = Dice(seed | 1);
    let mut data = vec![0u8; width * height * channels];
    let marks: Vec<bool> = (0..(width / 3 + 1) * (height / 5 + 1)).map(|_| dice.roll() % 3 == 0).collect();
    for y in 0..height {
        for x in 0..width {
            let pixel = &mut data[(y * width + x) * channels..][..channels];
            for (channel, value) in pixel.iter_mut().enumerate() {
                *value = match kind {
                    Kind::Flat => 40 + 70 * channel as u8,
                    Kind::Soft => ((x * (3 + channel) + y * (5 - channel)) * 255 / ((width + height) * 5)) as u8,
                    Kind::Marks => {
                        if marks[(y / 5) * (width / 3 + 1) + x / 3] && y % 5 < 3 {
                            20
                        } else {
                            255
                        }
                    }
                    Kind::Noise => (dice.roll() >> 11) as u8,
                    Kind::Photograph => {
                        let ground = 60.0 + 120.0 * ((x as f64 / 37.0 + channel as f64).sin() * (y as f64 / 53.0).cos()).abs();
                        (ground as i32 + (dice.roll() % 15) as i32 - 7).clamp(0, 255) as u8
                    }
                };
            }
        }
    }
    data
}

/// What the decoder of the renderer makes of a file - the one that reads the pictures of a PDF:
/// its size and its pixels, one byte each for a grey picture and three for one in colour.
fn read_back(file: &[u8], channels: usize) -> (usize, usize, Vec<u8>) {
    let mut decoder = JpegDecoder::new(ZCursor::new(file));
    let pixels = decoder.decode().expect("a JPEG file that can be read");
    let info = decoder.info().expect("the size of the picture");
    let (width, height) = (usize::from(info.width), usize::from(info.height));
    // It gives three bytes for a pixel of a grey picture as well.
    if channels == 1 && pixels.len() == width * height * 3 {
        (width, height, pixels.chunks_exact(3).map(|pixel| pixel[0]).collect())
    } else {
        (width, height, pixels)
    }
}

/// The same by a decoder that shares no code with it.
fn read_back_by_another(file: &[u8]) -> Vec<u8> {
    jpeg_decoder::Decoder::new(file).decode().expect("a JPEG file that a second decoder can read")
}

/// The file a second encoder writes for the same pixels, with the same settings. With `fitted`
/// its code tables are made for the picture, as ours are; it then writes the three kinds of
/// sample one after the other instead of side by side. The picture is the same either way.
fn by_the_other_encoder(data: &[u8], width: usize, height: usize, channels: usize, quality: u8, fitted: bool) -> Vec<u8> {
    let mut file = Vec::new();
    let mut encoder = Encoder::new(&mut file, quality);
    encoder.set_sampling_factor(SamplingFactor::F_1_1);
    encoder.set_optimized_huffman_tables(fitted);
    encoder.encode(data, width as u16, height as u16, if channels == 1 { ColorType::Luma } else { ColorType::Rgb }).expect("the other encoder writes it");
    file
}

/// The mean and the largest difference between two pictures, of 255.
fn difference(one: &[u8], other: &[u8]) -> (f64, u8) {
    assert_eq!(one.len(), other.len());
    let mut sum = 0u64;
    let mut largest = 0u8;
    for (a, b) in one.iter().zip(other) {
        let apart = a.abs_diff(*b);
        sum += u64::from(apart);
        largest = largest.max(apart);
    }
    (sum as f64 / one.len() as f64, largest)
}

const KINDS: [Kind; 5] = [Kind::Flat, Kind::Soft, Kind::Marks, Kind::Noise, Kind::Photograph];
/// Sizes that are and are not multiples of the block of 8 pixels, down to a single pixel.
const SIZES: [(usize, usize); 7] = [(1, 1), (7, 9), (8, 8), (17, 33), (64, 48), (200, 150), (333, 251)];

#[test]
fn what_is_written_is_what_a_second_encoder_writes() {
    let mut compared = 0;
    // The largest mean difference between the two encoders, for each quality.
    let mut worst = [0.0f64; 5];
    let mut further = f64::NEG_INFINITY;
    let mut larger = f64::NEG_INFINITY;
    let mut failures = Vec::new();
    for (number, kind) in KINDS.into_iter().enumerate() {
        for (width, height) in SIZES {
            for channels in [1usize, 3] {
                for (step, quality) in [20u8, 50, 88, 95, 100].into_iter().enumerate() {
                    let data = picture(kind, width, height, channels, 1000 + number as u32 * 7 + quality as u32);
                    let ours = encode(&Source { data: &data, width: width as u32, height: height as u32, channels: channels as u8, blend: false }, quality, Some(150)).expect("a file");
                    let (our_width, our_height, our_pixels) = read_back(&ours, channels);
                    let (_, _, their_pixels) = read_back(&by_the_other_encoder(&data, width, height, channels, quality, false), channels);
                    let what = format!("{kind:?} {width}x{height}, {channels} channels, quality {quality}");
                    assert_eq!((our_width, our_height), (width, height), "{what}");

                    // The same transform and the same steps: the two files hold the same picture
                    // wherever the two encoders round a value to the same step. They do not
                    // always. This encoder divides exactly. The other one multiplies by a
                    // rounded fraction of 15 bits, which at coarse steps (a low quality) puts a
                    // value within a few hundredths of a half step on the wrong side. (Checked
                    // by hand for a harsh pattern of 17 by 33 pixels at quality 20: 4 of 960
                    // values, each nearer to the step this encoder chose.)
                    let (mean, largest) = difference(&our_pixels, &their_pixels);
                    // In a picture of a few pixels one block is most of it: those are judged
                    // by the next measure alone.
                    if width * height >= 4096 {
                        worst[step] = worst[step].max(mean);
                        // Noise is the worst case: every value is large, so many lie near a
                        // half step, and each one that is rounded the other way moves a block.
                        let most = match (quality, matches!(kind, Kind::Noise)) {
                            (20, true) => 12.0,
                            (50, true) => 7.0,
                            (20, false) => 4.0,
                            _ => 0.5,
                        };
                        if mean >= most {
                            failures.push(format!("{what}: the pictures differ by {mean:.4} on average, {largest} at most"));
                        }
                    }
                    // So the measure is the picture itself: ours is as near to it as theirs,
                    // within a fiftieth (a tenth for a picture of a few blocks). Exact rounding
                    // is nearest for every value; for the pixels, after they are cut to the
                    // range of a byte, it is so on average.
                    let (ours_from_picture, _) = difference(&our_pixels, &data);
                    let (theirs_from_picture, _) = difference(&their_pixels, &data);
                    further = further.max(ours_from_picture - theirs_from_picture);
                    let leeway = if width * height >= 4096 { 1.02 } else { 1.1 };
                    if ours_from_picture > theirs_from_picture * leeway + 0.1 {
                        failures.push(format!("{what}: {ours_from_picture:.4} from the picture, the other encoder {theirs_from_picture:.4}"));
                    }
                    // And in as few bytes as theirs with tables made for the picture.
                    let their_size = by_the_other_encoder(&data, width, height, channels, quality, true).len();
                    larger = larger.max(ours.len() as f64 / their_size as f64);
                    if ours.len() as f64 > their_size as f64 * 1.01 + 16.0 {
                        failures.push(format!("{what}: {} bytes against {their_size} of the other encoder", ours.len()));
                    }
                    // A second decoder reads the same picture. (It is the less exact of the two:
                    // in a harsh pattern single pixels are far off, where a third decoder -
                    // libjpeg-turbo, tried by hand - reads what the first one reads.)
                    let (mean, _) = difference(&our_pixels, &read_back_by_another(&ours));
                    if mean >= 0.5 {
                        failures.push(format!("{what}: two decoders read our file differently, by {mean:.4} on average"));
                    }
                    compared += 1;
                }
            }
        }
    }
    assert_eq!(compared, 5 * 7 * 2 * 5);
    assert!(failures.is_empty(), "{} of {compared} pictures:\n{}", failures.len(), failures.join("\n"));
    println!("largest mean difference between the two encoders at quality 20, 50, 88, 95, 100: {worst:.4?} of 255");
    println!("ours is at most {further:.4} further from the picture than theirs, and at most {:.2} % larger", (larger - 1.0) * 100.0);
}

#[test]
fn what_is_written_shows_the_picture() {
    for kind in [Kind::Flat, Kind::Soft, Kind::Photograph] {
        for channels in [1usize, 3] {
            let (width, height) = (240, 135);
            let data = picture(kind, width, height, channels, 77);
            let mut before = f64::INFINITY;
            // The better the quality, the closer the picture.
            for (quality, most) in [(50u8, 6.0), (88, 3.5), (100, 1.0)] {
                let file = encode(&Source { data: &data, width: width as u32, height: height as u32, channels: channels as u8, blend: false }, quality, None).expect("a file");
                let (_, _, pixels) = read_back(&file, channels);
                let (mean, _) = difference(&pixels, &data);
                assert!(mean <= most, "{kind:?}, {channels} channels, quality {quality}: {mean:.3} from the picture on average");
                assert!(mean <= before + 0.01, "{kind:?}: quality {quality} is further from the picture than a lower one");
                before = mean;
            }
        }
    }
}

#[test]
fn what_shows_through_is_white_paper() {
    let (width, height) = (40usize, 24usize);
    let mut dice = Dice(99);
    let with_alpha: Vec<u8> = (0..width * height * 4).map(|_| (dice.roll() >> 9) as u8).collect();
    let on_white: Vec<u8> = with_alpha
        .chunks_exact(4)
        .flat_map(|pixel| {
            let alpha = u32::from(pixel[3]);
            [0, 1, 2].map(|channel| ((u32::from(pixel[channel]) * alpha + 255 * (255 - alpha) + 127) / 255) as u8)
        })
        .collect();
    let size = |data: &[u8], channels: u8, blend: bool| encode(&Source { data, width: width as u32, height: height as u32, channels, blend }, 88, None).expect("a file");
    assert_eq!(size(&with_alpha, 4, true), size(&on_white, 3, false));
    // Without blending the fourth byte of a pixel is passed over.
    let colours: Vec<u8> = with_alpha.chunks_exact(4).flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect();
    assert_eq!(size(&with_alpha, 4, false), size(&colours, 3, false));

    let grey_with_alpha: Vec<u8> = with_alpha.chunks_exact(4).flat_map(|pixel| [pixel[0], pixel[3]]).collect();
    let grey_on_white: Vec<u8> = grey_with_alpha.chunks_exact(2).map(|pixel| ((u32::from(pixel[0]) * u32::from(pixel[1]) + 255 * (255 - u32::from(pixel[1])) + 127) / 255) as u8).collect();
    assert_eq!(size(&grey_with_alpha, 2, true), size(&grey_on_white, 1, false));
}

#[test]
fn a_page_of_text_is_a_small_file() {
    // A sheet of A4 at 150 dots per inch: white paper, and lines of marks of the size of letters.
    let (width, height) = (1240usize, 1754usize);
    let mut dice = Dice(5);
    let mut data = vec![255u8; width * height * 3];
    for line in (120..height - 120).step_by(30) {
        let mut x = 110;
        while x < width - 130 {
            // A word of a few letters, then a gap.
            let letters = 2 + dice.roll() as usize % 9;
            for letter in 0..letters {
                for y in line..line + 14 {
                    for column in 0..7 {
                        if dice.roll() % 3 != 0 {
                            let at = (y * width + x + letter * 10 + column) * 3;
                            data[at..at + 3].copy_from_slice(&[25, 25, 30]);
                        }
                    }
                }
            }
            x += letters * 10 + 12;
            if x + 100 >= width - 130 {
                break;
            }
        }
    }
    let ours = encode(&Source { data: &data, width: width as u32, height: height as u32, channels: 3, blend: false }, 88, Some(150)).expect("a file");
    let (_, _, our_pixels) = read_back(&ours, 3);
    let (_, _, their_pixels) = read_back(&by_the_other_encoder(&data, width, height, 3, 88, false), 3);
    let (mean, _) = difference(&our_pixels, &their_pixels);
    assert!(mean < 0.05, "the pictures differ by {mean:.4} on average");
    // With the tables of the standard the file is far larger; with fitted ones it is ours.
    let standard = by_the_other_encoder(&data, width, height, 3, 88, false).len();
    let fitted = by_the_other_encoder(&data, width, height, 3, 88, true).len();
    println!("a page of text: {} bytes, the other encoder {fitted} with fitted tables and {standard} with those of the standard", ours.len());
    assert!(ours.len() <= fitted + 64, "{} bytes against {fitted}", ours.len());
    assert!(ours.len() * 100 < standard * 95, "{} bytes, {standard} with the tables of the standard", ours.len());
}
