//! How large the picture of a page may get, without drawing one.

use paperloom_render::draw::{pixel_size, zoom_for, MAX_PIXELS, MAX_SIDE};
use paperloom_render::hayro::hayro_syntax::Pdf;

/// A PDF of one empty page of this size, in points.
fn one_page(width: u32, height: u32) -> Pdf {
    let mut file = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for object in [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] >>"),
    ] {
        offsets.push(file.len());
        file.push_str(&format!("{} 0 obj\n{object}\nendobj\n", offsets.len()));
    }
    let table = file.len();
    file.push_str("xref\n0 4\n0000000000 65535 f \n");
    for offset in offsets {
        file.push_str(&format!("{offset:010} 00000 n \n"));
    }
    file.push_str(&format!("trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{table}\n%%EOF\n"));
    Pdf::new(file.into_bytes()).expect("a PDF the renderer reads")
}

fn drawn(width: u32, height: u32, dpi: f64) -> (u32, u32, f64) {
    let pdf = one_page(width, height);
    let page = &pdf.pages()[0];
    let zoom = zoom_for(page, dpi);
    let (columns, rows) = pixel_size(page, zoom);
    (columns, rows, zoom * 72.0)
}

#[test]
fn common_pages_are_drawn_as_asked() {
    // A4 and Letter at every resolution the tools offer, up to 600 dots per inch.
    for (width, height) in [(595, 842), (612, 792), (842, 595)] {
        for dpi in [36.0, 96.0, 150.0, 300.0, 600.0] {
            let (columns, rows, at) = drawn(width, height, dpi);
            assert_eq!(at, dpi);
            assert_eq!((columns, rows), ((f64::from(width) * dpi / 72.0 - 0.001).ceil() as u32, (f64::from(height) * dpi / 72.0 - 0.001).ceil() as u32));
        }
    }
    // A sheet of A2 at 300 and one of A0 at 150 are within what is drawn, just.
    assert_eq!(drawn(1191, 1684, 300.0).2, 300.0);
    assert_eq!(drawn(2384, 3370, 150.0).2, 150.0);
}

#[test]
fn a_sheet_with_too_many_pixels_is_drawn_smaller() {
    // A0 at 300 dots per inch would be 139 million pixels.
    let (columns, rows, at) = drawn(2384, 3370, 300.0);
    let pixels = f64::from(columns) * f64::from(rows);
    assert!(pixels <= MAX_PIXELS * 1.001 && pixels > MAX_PIXELS * 0.99, "{columns} x {rows}");
    assert!((at - 160.66).abs() < 0.05, "drawn at {at} dots per inch");
    // The sheet keeps its shape.
    assert!((f64::from(rows) / f64::from(columns) - 3370.0 / 2384.0).abs() < 0.001);
}

#[test]
fn a_long_strip_is_cut_to_the_longest_side() {
    // A banner of 200 by 4 inches at 300 dots per inch would be 60,000 pixels long.
    let (columns, rows, at) = drawn(14400, 288, 300.0);
    assert!(f64::from(columns) <= MAX_SIDE + 1.0 && f64::from(columns) > MAX_SIDE - 2.0, "{columns} pixels long");
    assert!((at - 60.0).abs() < 0.1);
    assert_eq!(rows, 240);
}
