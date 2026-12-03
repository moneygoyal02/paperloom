//! A page as pixels.

use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::page::Page;
use hayro::kurbo::Affine;
use hayro::vello_cpu::color::palette::css::{TRANSPARENT, WHITE};
use hayro::vello_cpu::peniko::ImageAlphaType;
use hayro::vello_cpu::{PixelMetadata, Pixmap, RasterizerSettings, RenderContext, Resources, TargetInit};
use hayro::{render_into, RenderCache, RenderSettings};
use paperloom_core::{alloc, EngineError, Outcome};

/// No picture of a page gets a longer side than this many pixels ...
pub const MAX_SIDE: f64 = 12000.0;
/// ... nor more pixels than this: a sheet of A4 at 600 dots per inch, of A2 at 300, of A0 at 150.
/// Every pixel is four bytes while a page is drawn, so the largest picture takes 160 MB.
pub const MAX_PIXELS: f64 = 40_000_000.0;

/// What is under the page.
#[derive(Clone, Copy, PartialEq)]
pub enum Paper {
    White,
    /// Nothing: where the page draws nothing, the picture is transparent.
    Clear,
}

/// Pixels, row by row from the top: 1 (grey), 2 (grey and alpha), 3 (red, green, blue) or
/// 4 (red, green, blue and alpha) bytes each. Alpha is not multiplied into the colours.
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub channels: u8,
    pub data: Vec<u8>,
    /// Every pixel is known to be opaque: the alpha, if there is one, says nothing.
    pub opaque: bool,
}

/// The size of a page as it is shown, in points: after its rotation, cut to its crop box.
pub fn shown_size(page: &Page<'_>) -> (f64, f64) {
    let (width, height) = page.render_dimensions();
    (f64::from(width), f64::from(height))
}

/// The scale a page is drawn at for `dpi` dots per inch, lowered for a page so large that its
/// picture would be longer than `MAX_SIDE` pixels or have more than `MAX_PIXELS`.
pub fn zoom_for(page: &Page<'_>, dpi: f64) -> f64 {
    let (width, height) = shown_size(page);
    let mut zoom = dpi / 72.0;
    let longest = width.max(height) * zoom;
    if longest > MAX_SIDE {
        zoom *= MAX_SIDE / longest;
    }
    let pixels = width * zoom * height * zoom;
    if pixels > MAX_PIXELS {
        zoom *= (MAX_PIXELS / pixels).sqrt();
    }
    zoom
}

/// How many pixels a length of the page covers. A page of 595.28 points at 150 dots per inch is
/// 1240.16 pixels wide: the picture gets 1241, so that nothing of the page is cut off. (The
/// renderer the first version of this application used rounds the same way.)
fn pixels(points: f64, zoom: f64) -> u32 {
    ((points * zoom - 0.001).ceil().max(1.0)) as u32
}

pub fn pixel_size(page: &Page<'_>, zoom: f64) -> (u32, u32) {
    let (width, height) = shown_size(page);
    (pixels(width, zoom), pixels(height, zoom))
}

/// Whether the engine may take this many bytes more. A job has a limit that the device sets;
/// what would go beyond it is better refused with an answer than found out by running into it.
pub fn allowed(bytes: usize) -> bool {
    alloc::limit().is_none_or(|limit| alloc::used().saturating_add(bytes) <= limit)
}

/// What pages are drawn on, kept from one page to the next.
///
/// A picture of a page is large - 35 MB for a sheet of A4 at 300 dots per inch - and memory
/// that was given back is seldom in one piece when the next page asks for as much: the engine's
/// memory would grow with every page. So the pixels of one page are drawn over by the next.
pub struct Canvas {
    context: Option<RenderContext>,
    /// The pixels of the page before.
    spare: Vec<u8>,
}

impl Default for Canvas {
    fn default() -> Self {
        Self::new()
    }
}

impl Canvas {
    pub fn new() -> Self {
        Self { context: None, spare: Vec::new() }
    }

    /// How many bytes more drawing this page takes than the canvas already holds: four for
    /// every pixel. (What the renderer needs besides does not grow with the picture.)
    pub fn needs(&self, page: &Page<'_>, zoom: f64) -> usize {
        let (width, height) = pixel_size(page, zoom);
        (width as usize * height as usize * 4).saturating_sub(self.spare.capacity())
    }

    /// Draw a page at `zoom` pixels per point. The answer has 4 bytes per pixel. Given back
    /// when it has been used (`take_back`), its memory serves for the next page.
    pub fn draw<'a>(&mut self, page: &'a Page<'a>, cache: &RenderCache<'a>, settings: &InterpreterSettings, zoom: f64, paper: Paper) -> Outcome<Pixels> {
        let (width, height) = pixel_size(page, zoom);
        if width > u32::from(u16::MAX) || height > u32::from(u16::MAX) {
            return Err(EngineError::new("LIMIT_EXCEEDED", "This page is too large to be drawn at this resolution."));
        }
        let bytes = width as usize * height as usize * 4;
        let mut data = std::mem::take(&mut self.spare);
        if data.capacity() < bytes || data.capacity() % 4 != 0 {
            // The smaller one goes before the larger one comes.
            drop(data);
            data = Vec::with_capacity(bytes);
        }
        data.clear();
        data.resize(bytes, 0);

        let context = match &mut self.context {
            Some(context) => {
                context.reset_and_resize(width as u16, height as u16);
                context
            }
            empty => empty.insert(RenderContext::new(width as u16, height as u16)),
        };
        let transform = Affine::scale(zoom) * hayro::hayro_interpret::util::TransformExt::to_kurbo(&page.initial_transform(true));
        render_into(page, cache, settings, &RenderSettings::default(), context, transform);
        context.flush();

        let mut pixmap = Pixmap::from_parts(data, width as u16, height as u16, PixelMetadata::new(ImageAlphaType::AlphaPremultiplied, true));
        let ground = if paper == Paper::White { WHITE } else { TRANSPARENT };
        context.render_with(&mut pixmap, &mut Resources::default(), RasterizerSettings { target_init: TargetInit::Clear(ground), ..Default::default() });
        // What the renderer noted about this page is of no use to the next one.
        context.reset();
        Ok(Pixels { width, height, channels: 4, data: pixmap.take_rgba8(ImageAlphaType::Alpha), opaque: paper == Paper::White })
    }

    /// The pixels of a page that has been used: the next page is drawn into their memory.
    pub fn take_back(&mut self, pixels: Pixels) {
        if pixels.data.capacity() > self.spare.capacity() {
            self.spare = pixels.data;
        }
    }
}

/// Draw one page on a canvas of its own.
pub fn draw<'a>(page: &'a Page<'a>, cache: &RenderCache<'a>, settings: &InterpreterSettings, zoom: f64, paper: Paper) -> Outcome<Pixels> {
    Canvas::new().draw(page, cache, settings, zoom, paper)
}

/// The lightness of a colour, as the eye weighs red, green and blue.
#[inline]
pub fn grey(red: u8, green: u8, blue: u8) -> u8 {
    ((u32::from(red) * 77 + u32::from(green) * 150 + u32::from(blue) * 29 + 128) >> 8) as u8
}

/// Rewrite pixels in place with fewer bytes each: `pack` makes a pixel of `to` bytes out of one
/// of `from` bytes. No second copy of the picture is made - a page can be hundreds of megabytes.
fn narrowed(data: &mut Vec<u8>, from: usize, to: usize, pack: impl Fn(&[u8], &mut [u8])) {
    const AT_ONCE: usize = 4096;
    debug_assert!(to < from && from <= 4);
    let count = data.len() / from;
    let mut held = [0u8; AT_ONCE * 4];
    let mut done = 0;
    while done < count {
        let pixels = AT_ONCE.min(count - done);
        // The pixels that are read are set aside; what is written lies before them.
        held[..pixels * from].copy_from_slice(&data[done * from..(done + pixels) * from]);
        for (source, target) in held[..pixels * from].chunks_exact(from).zip(data[done * to..(done + pixels) * to].chunks_exact_mut(to)) {
            pack(source, target);
        }
        done += pixels;
    }
    data.truncate(count * to);
}

impl Pixels {
    pub fn has_alpha(&self) -> bool {
        self.channels == 2 || self.channels == 4
    }

    /// The same picture without its alpha. What shows through is white paper.
    pub fn on_white(mut self) -> Pixels {
        let blend = |value: u8, alpha: u32| ((u32::from(value) * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
        match self.channels {
            4 => narrowed(&mut self.data, 4, 3, |source, target| {
                let alpha = u32::from(source[3]);
                target[0] = blend(source[0], alpha);
                target[1] = blend(source[1], alpha);
                target[2] = blend(source[2], alpha);
            }),
            2 => narrowed(&mut self.data, 2, 1, |source, target| target[0] = blend(source[0], u32::from(source[1]))),
            _ => return Pixels { opaque: true, ..self },
        }
        Pixels { channels: self.channels - 1, opaque: true, ..self }
    }

    /// The same picture without its alpha, taking for granted that every pixel is opaque.
    pub fn without_alpha(mut self) -> Pixels {
        match self.channels {
            4 => narrowed(&mut self.data, 4, 3, |source, target| target.copy_from_slice(&source[..3])),
            2 => narrowed(&mut self.data, 2, 1, |source, target| target[0] = source[0]),
            _ => return Pixels { opaque: true, ..self },
        }
        Pixels { channels: self.channels - 1, opaque: true, ..self }
    }

    /// The same picture in shades of grey; alpha stays as it is.
    pub fn in_grey(mut self) -> Pixels {
        match self.channels {
            3 => narrowed(&mut self.data, 3, 1, |source, target| target[0] = grey(source[0], source[1], source[2])),
            4 => narrowed(&mut self.data, 4, 2, |source, target| {
                target[0] = grey(source[0], source[1], source[2]);
                target[1] = source[3];
            }),
            _ => return self,
        }
        Pixels { channels: self.channels - 2, ..self }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_are_rounded_up_like_the_first_renderer() {
        assert_eq!(pixels(595.276, 150.0 / 72.0), 1241);
        assert_eq!(pixels(841.89, 150.0 / 72.0), 1754);
        assert_eq!(pixels(612.0, 300.0 / 72.0), 2550);
        assert_eq!(pixels(792.0, 300.0 / 72.0), 3300);
        assert_eq!(pixels(0.0, 1.0), 1);
    }

    #[test]
    fn alpha_and_grey() {
        let picture = Pixels { width: 2, height: 1, channels: 4, data: vec![255, 0, 0, 255, 0, 0, 0, 0], opaque: false };
        let flat = picture.on_white();
        assert_eq!((flat.channels, flat.data.as_slice()), (3, &[255, 0, 0, 255, 255, 255][..]));
        let shades = flat.in_grey();
        assert_eq!((shades.channels, shades.data.as_slice()), (1, &[77, 255][..]));
        let clear = Pixels { width: 1, height: 1, channels: 4, data: vec![10, 20, 30, 128], opaque: false }.in_grey();
        assert_eq!((clear.channels, clear.data.as_slice()), (2, &[18, 128][..]));
        let opaque = Pixels { width: 1, height: 1, channels: 4, data: vec![10, 20, 30, 255], opaque: false }.without_alpha();
        assert_eq!((opaque.channels, opaque.data.as_slice()), (3, &[10, 20, 30][..]));
    }
}
