//! How large a PNG file gets, and how long writing it takes, with each way of preparing its rows.
//!
//!     cargo run --profile quick -p paperloom-render --example png_settings -- picture.png [more.png ...]
//!
//! A tool for working on the engine; nothing that ships uses it.

use std::time::Instant;

fn main() {
    println!("{:<34} {:>11} {:>10} {:>10} {:>10} {:>10} {:>10}", "picture", "pixels", "as it is", "sub", "paeth", "by row", "by row, high");
    for path in std::env::args().skip(1) {
        let decoder = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(&path).expect("the file")));
        let mut reader = decoder.read_info().expect("a PNG file");
        let mut pixels = vec![0; reader.output_buffer_size().expect("a size")];
        let info = reader.next_frame(&mut pixels).expect("its pixels");
        pixels.truncate(info.buffer_size());
        let write = |filter: png::Filter, compression: png::Compression| {
            let started = Instant::now();
            let mut file = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut file, info.width, info.height);
                encoder.set_color(info.color_type);
                encoder.set_depth(info.bit_depth);
                encoder.set_compression(compression);
                encoder.set_filter(filter);
                let mut writer = encoder.write_header().expect("a header");
                writer.write_image_data(&pixels).expect("the rows");
                writer.finish().expect("the end");
            }
            format!("{:>6} kB {:>4.0} ms", file.len() / 1000, started.elapsed().as_secs_f64() * 1000.0)
        };
        let name = std::path::Path::new(&path).file_name().unwrap().to_string_lossy().to_string();
        println!(
            "{:<34} {:>5}x{:<5} {} | {} | {} | {} | {}",
            name,
            info.width,
            info.height,
            write(png::Filter::NoFilter, png::Compression::Balanced),
            write(png::Filter::Sub, png::Compression::Balanced),
            write(png::Filter::Paeth, png::Compression::Balanced),
            write(png::Filter::MinEntropy, png::Compression::Balanced),
            write(png::Filter::MinEntropy, png::Compression::High),
        );
    }
}
