//! Two pictures of pages laid over each other, to show where they differ.

/// A page in shades of grey: one byte for every pixel, row after row from the top.
pub struct Shades<'a> {
    pub width: u32,
    pub height: u32,
    pub data: &'a [u8],
}

impl Shades<'_> {
    /// The shade at a place; white where the page does not reach.
    #[inline(always)]
    fn at(&self, x: u32, y: u32) -> i16 {
        if x < self.width && y < self.height {
            i16::from(self.data[(y * self.width + x) as usize])
        } else {
            255
        }
    }
}

/// The lightness of every pixel of a picture that has four bytes a pixel - red, green, blue and
/// an alpha that says nothing -, as the eye weighs the three colours.
pub fn shades_of(pixels: &[u8]) -> Vec<u8> {
    pixels.chunks_exact(4).map(|pixel| ((u32::from(pixel[0]) * 77 + u32::from(pixel[1]) * 150 + u32::from(pixel[2]) * 29 + 128) >> 8) as u8).collect()
}

/// The picture of `width` by `height` pixels, three bytes each, that shows two pages over each
/// other: `removed` where the old page is darker than the new one by more than `apart`, `added`
/// where the new one is darker, and what both have faded, so that the two colours stand out. A
/// page that is not there counts as white. With the picture comes the number of pixels that differ.
pub fn overlay(old: Option<&Shades<'_>>, new: Option<&Shades<'_>>, width: u32, height: u32, apart: i16, removed: [u8; 3], added: [u8; 3]) -> (Vec<u8>, usize) {
    let mut picture: Vec<u8> = vec![0; width as usize * height as usize * 3];
    let mut different = 0usize;
    let mut target = picture.chunks_exact_mut(3);
    for y in 0..height {
        for x in 0..width {
            let (before, after) = (old.map_or(255, |page| page.at(x, y)), new.map_or(255, |page| page.at(x, y)));
            let colour = if before < after - apart {
                different += 1;
                removed
            } else if after < before - apart {
                different += 1;
                added
            } else {
                [(255.0 - f64::from(255 - before.min(after)) * 0.55) as u8; 3]
            };
            if let Some(pixel) = target.next() {
                pixel.copy_from_slice(&colour);
            }
        }
    }
    (picture, different)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_differs_is_coloured_and_counted() {
        assert_eq!(shades_of(&[255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 7]), [255, 0, 77]);
        // Two pages of two pixels by one: the old one has a mark on the left, the new one on the right.
        let (old, new) = (Shades { width: 2, height: 1, data: &[0, 255] }, Shades { width: 2, height: 1, data: &[255, 0] });
        let (picture, different) = overlay(Some(&old), Some(&new), 3, 1, 48, [200, 0, 0], [0, 150, 0]);
        // Beyond the pages there is white paper on both.
        assert_eq!((picture, different), (vec![200, 0, 0, 0, 150, 0, 255, 255, 255], 2));
        // What both have is shown faded; a page that is not there is white.
        let same = Shades { width: 1, height: 1, data: &[0] };
        assert_eq!(overlay(Some(&same), Some(&same), 1, 1, 48, [200, 0, 0], [0, 150, 0]), (vec![114, 114, 114], 0));
        assert_eq!(overlay(Some(&same), None, 1, 1, 48, [200, 0, 0], [0, 150, 0]), (vec![200, 0, 0], 1));
    }
}
