//! Where the time of drawing a page goes: drawing, and writing the picture in several ways.
//!
//!     cargo run --profile quick -p paperloom-render --example stages -- file.pdf [dpi] [page]
//!
//! A tool for working on the engine; nothing that ships uses it.

use std::time::Instant;

use hayro::hayro_syntax::Pdf;
use hayro::RenderCache;
use paperloom_render::doc::Watch;
use paperloom_render::draw::{draw, zoom_for, Paper, Pixels};

fn main() {
    let mut arguments = std::env::args().skip(1);
    let path = arguments.next().expect("a PDF file");
    let dpi: f64 = arguments.next().and_then(|text| text.parse().ok()).unwrap_or(150.0);
    let number: usize = arguments.next().and_then(|text| text.parse().ok()).unwrap_or(1);
    let pdf = Pdf::new(std::fs::read(&path).expect("the file")).expect("a PDF the renderer reads");
    let page = &pdf.pages()[number - 1];
    let watch = Watch::new();

    let time = |label: &str, work: &mut dyn FnMut() -> usize| {
        let mut best = f64::INFINITY;
        let mut size = 0;
        for _ in 0..3 {
            let started = Instant::now();
            size = work();
            best = best.min(started.elapsed().as_secs_f64() * 1000.0);
        }
        println!("{label:<34} {best:9.1} ms {size:>10} bytes");
    };

    let cache = RenderCache::new();
    let zoom = zoom_for(page, dpi);
    time("draw", &mut || draw(page, &cache, &watch.settings, zoom, Paper::White).unwrap().data.len());
    let pixels = draw(page, &cache, &watch.settings, zoom, Paper::White).unwrap().without_alpha();
    println!("{} x {} pixels", pixels.width, pixels.height);
    let copy = |pixels: &Pixels| Pixels { width: pixels.width, height: pixels.height, channels: pixels.channels, data: pixels.data.clone(), opaque: pixels.opaque };

    for (label, compression) in [
        ("png, fastest", png::Compression::Fastest),
        ("png, fast", png::Compression::Fast),
        ("png, balanced", png::Compression::Balanced),
        ("png, high", png::Compression::High),
    ] {
        time(label, &mut || {
            let mut file = Vec::new();
            let mut encoder = png::Encoder::new(&mut file, pixels.width, pixels.height);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_compression(compression);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&pixels.data).unwrap();
            writer.finish().unwrap();
            file.len()
        });
    }
    for (label, filter) in [
        ("png, balanced, no filter", png::Filter::NoFilter),
        ("png, balanced, sub", png::Filter::Sub),
        ("png, balanced, up", png::Filter::Up),
        ("png, balanced, paeth", png::Filter::Paeth),
        ("png, balanced, least entropy", png::Filter::MinEntropy),
    ] {
        time(label, &mut || {
            let mut file = Vec::new();
            let mut encoder = png::Encoder::new(&mut file, pixels.width, pixels.height);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_compression(png::Compression::Balanced);
            encoder.set_filter(filter);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&pixels.data).unwrap();
            writer.finish().unwrap();
            file.len()
        });
    }
    for quality in [70u8, 88, 95] {
        time(&format!("jpeg, quality {quality}"), &mut || paperloom_render::encode::jpeg(&pixels, quality, Some(dpi)).unwrap().len());
    }
    time("to grey", &mut || copy(&pixels).in_grey().data.len());
    let with_alpha = draw(page, &cache, &watch.settings, zoom, Paper::White).unwrap();
    time("without alpha", &mut || copy(&with_alpha).without_alpha().data.len());
    time("on white", &mut || Pixels { opaque: false, ..copy(&with_alpha) }.on_white().data.len());
}
