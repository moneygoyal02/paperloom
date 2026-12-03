//! A picture with fewer pixels.

/// Which pixels of the old picture go into each pixel of the new one, and with what weight
/// (of 65536): every new pixel is the average of the stretch of old ones it covers.
fn stretches(old: usize, new: usize) -> Vec<(usize, Vec<u32>)> {
    let step = old as f64 / new as f64;
    (0..new)
        .map(|index| {
            let (from, to) = (index as f64 * step, ((index + 1) as f64 * step).min(old as f64));
            let first = (from.floor() as usize).min(old - 1);
            let last = ((to.ceil() as usize).max(first + 1)).min(old);
            let mut weights: Vec<u32> = (first..last).map(|pixel| (((pixel as f64 + 1.0).min(to) - (pixel as f64).max(from)).max(0.0) / (to - from) * 65536.0).round() as u32).collect();
            // The weights of a pixel add up to exactly one, so that a flat area stays flat.
            let sum: u32 = weights.iter().sum();
            if let Some(largest) = weights.iter_mut().max() {
                *largest = (*largest + 65536).saturating_sub(sum);
            }
            (first, weights)
        })
        .collect()
}

/// The same picture with fewer pixels. `channels` bytes a pixel.
pub fn scaled_down(data: &[u8], width: usize, height: usize, channels: usize, new_width: usize, new_height: usize) -> Vec<u8> {
    // Across first: every row gets its new width.
    let across = stretches(width, new_width);
    let mut narrow = vec![0u8; new_width * height * channels];
    for row in 0..height {
        let source = &data[row * width * channels..(row + 1) * width * channels];
        let target = &mut narrow[row * new_width * channels..(row + 1) * new_width * channels];
        for (pixel, (first, weights)) in across.iter().enumerate() {
            for channel in 0..channels {
                let sum: u32 = weights.iter().enumerate().map(|(offset, weight)| u32::from(source[(first + offset) * channels + channel]) * weight).sum();
                target[pixel * channels + channel] = ((sum + 32768) >> 16) as u8;
            }
        }
    }
    // Then down: the rows that fall into one new row are averaged.
    let down = stretches(height, new_height);
    let mut small = vec![0u8; new_width * new_height * channels];
    let mut sums = vec![0u32; new_width * channels];
    for (row, (first, weights)) in down.iter().enumerate() {
        sums.iter_mut().for_each(|sum| *sum = 0);
        for (offset, weight) in weights.iter().enumerate() {
            let source = &narrow[(first + offset) * new_width * channels..(first + offset + 1) * new_width * channels];
            for (sum, value) in sums.iter_mut().zip(source) {
                *sum += u32::from(*value) * weight;
            }
        }
        for (target, sum) in small[row * new_width * channels..(row + 1) * new_width * channels].iter_mut().zip(&sums) {
            *target = ((sum + 32768) >> 16) as u8;
        }
    }
    small
}
