//! A tool that works on one file at a time must not keep anything from one file to the next
//! outside the list that was made for it when the job started (src/kept.rs).
//!
//! The check needs the allocator's own list of what is held:
//!
//!     cargo test -p paperloom-core --features trace-alloc --test keeps_nothing
//!
//! Without the feature this file is empty. It is a program of its own with a single test, so
//! that nothing else takes or gives back memory while it counts.
#![cfg(feature = "trace-alloc")]

use paperloom_core::pdf::Sink;
use paperloom_core::{alloc, Env, InputFile, Outcome, Session, Value};

/// A PDF with one page for every 64 kB: each page shows a "picture" of bytes that do not compress
/// and that differ from page to page and from seed to seed.
fn pdf(pages: usize, seed: u32, with_details: bool) -> Vec<u8> {
    const PICTURE: usize = 64 * 1024;
    let mut file: Vec<u8> = b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut offsets = vec![0usize; 4 + pages * 3];
    let mut object = |file: &mut Vec<u8>, number: usize, body: &[u8]| {
        offsets[number] = file.len();
        file.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
        file.extend_from_slice(body);
        file.extend_from_slice(b"\nendobj\n");
    };
    let kids: Vec<String> = (0..pages).map(|index| format!("{} 0 R", 4 + index * 3)).collect();
    object(&mut file, 1, b"<< /Type /Catalog /Pages 2 0 R >>");
    object(&mut file, 2, format!("<< /Type /Pages /Kids [{}] /Count {pages} >>", kids.join(" ")).as_bytes());
    object(&mut file, 3, format!("<< /Title (File {seed}) /Author (Somebody) >>").as_bytes());
    let mut state = seed.wrapping_mul(2_654_435_761).max(1);
    for index in 0..pages {
        let page = 4 + index * 3;
        let drawing = format!("q 495 0 0 742 50 50 cm /Im0 Do Q BT /F1 10 Tf 50 20 Td (Page {} of file {seed}) Tj ET", index + 1);
        object(
            &mut file,
            page,
            format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 {} 0 R >> /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents {} 0 R >>", page + 2, page + 1).as_bytes(),
        );
        object(&mut file, page + 1, format!("<< /Length {} >>\nstream\n{drawing}\nendstream", drawing.len()).as_bytes());
        let mut picture = format!("<< /Type /XObject /Subtype /Image /Width 160 /Height 120 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {PICTURE} >>\nstream\n").into_bytes();
        for _ in 0..PICTURE {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            picture.push(state as u8);
        }
        picture.extend_from_slice(b"\nendstream");
        object(&mut file, page + 2, &picture);
    }
    let table = file.len();
    file.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for offset in offsets.iter().skip(1) {
        file.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    let details = if with_details { " /Info 3 0 R" } else { "" };
    file.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R{details} >>\nstartxref\n{table}\n%%EOF\n", offsets.len()).as_bytes());
    file
}

/// A receiver that only counts.
struct Counted(usize);

impl Sink for Counted {
    fn write(&mut self, bytes: &[u8]) -> Outcome<()> {
        self.0 += bytes.len();
        Ok(())
    }

    fn external(&mut self, _index: usize, length: usize) -> Outcome<()> {
        self.0 += length;
        Ok(())
    }
}

/// How many blocks are held, and how many bytes in all.
fn held() -> (usize, usize) {
    let blocks = alloc::held_blocks(200_000);
    (blocks.len(), blocks.iter().map(|(_, size)| size).sum())
}

fn options(entries: &[(&str, Value)]) -> Vec<(String, Value)> {
    entries.iter().map(|(name, value)| (name.to_string(), value.clone())).collect()
}

#[test]
fn a_job_holds_the_same_after_every_file() {
    let tools: Vec<(&str, Vec<(String, Value)>)> = vec![
        ("protect-pdf", options(&[("password", Value::from("keeps nothing"))])),
        ("rotate-pdf", options(&[("angle", Value::Int(90))])),
        ("add-page-numbers", options(&[("template", Value::from("Page {n} of {p}"))])),
        ("add-watermark", options(&[("type", Value::from("text")), ("text", Value::from("DRAFT"))])),
        ("remove-metadata", Vec::new()),
        ("change-permissions", options(&[("ownerPassword", Value::from("keeps nothing"))])),
    ];
    // Files of different sizes in an order that leaves holes of every size behind.
    let pages = [3usize, 12, 5, 11, 6, 10, 7, 12, 3, 12, 9, 4];
    for (tool, settings) in &tools {
        let mut session = Session::new(tool, settings, pages.len(), Env::seeded("keeps nothing")).unwrap();
        let mut after: Vec<(usize, usize)> = Vec::with_capacity(pages.len());
        for (index, count) in pages.iter().enumerate() {
            let bytes = pdf(*count, index as u32 + 1, true);
            session.add(InputFile { name: format!("a file with quite a long name, number {index}.pdf"), bytes, password: None }).unwrap();
            let mut results = 0;
            while session.next().unwrap() {
                let mut counted = Counted(0);
                session.write(&mut counted).unwrap();
                assert!(counted.0 > *count * 64 * 1024, "{tool}: file {index} gave {} bytes", counted.0);
                results += 1;
            }
            assert_eq!(results, 1, "{tool}: one result for file {index}");
            after.push(held());
        }
        // The first file may make what the job makes once. From the second on, nothing may be added.
        for (index, now) in after.iter().enumerate().skip(2) {
            assert_eq!(*now, after[1], "{tool}: after file {} the job holds {} blocks ({} bytes), after the second it held {} ({} bytes)", index + 1, now.0, now.1, after[1].0, after[1].1);
        }
        session.complete();
        let result = session.finish().unwrap();
        assert_eq!(result.outputs.len(), pages.len());
        assert!(result.outputs.iter().enumerate().all(|(index, output)| output.name.contains(&format!("number {index}"))), "{tool}: every result has the name of its file");
    }

    // Unlock PDF leaves out files that are not protected and names them at the end. Those names
    // are kept in the job's list too: the job holds the same after every such file.
    let mut session = Session::new("unlock-pdf", &Vec::new(), pages.len(), Env::seeded("keeps nothing")).unwrap();
    let mut after: Vec<(usize, usize)> = Vec::with_capacity(pages.len());
    for (index, count) in pages.iter().enumerate() {
        session.add(InputFile { name: format!("not protected, number {index}.pdf"), bytes: pdf(*count, index as u32 + 1, false), password: None }).unwrap();
        assert!(!session.next().unwrap(), "a file that is not protected gives no result");
        after.push(held());
    }
    for (index, now) in after.iter().enumerate().skip(2) {
        assert_eq!(*now, after[1], "unlock-pdf: after file {} the job holds {} blocks, after the second {}", index + 1, now.0, after[1].0);
    }
    session.complete();
    let Err(error) = session.finish() else { panic!("nothing was protected, so there is nothing to unlock") };
    assert_eq!(error.code, "NOTHING_TO_DO");
}
