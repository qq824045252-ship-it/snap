//! Real pixel-level mosaic (pixelate) and 3-pass separable box blur in pure Rust.

use crate::model::{MosaicKind, MosaicRegion, Rect};
use image::RgbaImage;

fn clamp_region(
    img_w: u32,
    img_h: u32,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
) -> Option<(u32, u32, u32, u32)> {
    if img_w == 0 || img_h == 0 || w == 0 || h == 0 {
        return None;
    }
    let x0 = x.max(0) as u32;
    let y0 = y.max(0) as u32;
    let x1 = (x as i64 + w as i64).clamp(0, img_w as i64) as u32;
    let y1 = (y as i64 + h as i64).clamp(0, img_h as i64) as u32;
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    Some((x0, y0, x1 - x0, y1 - y0))
}

pub fn apply_pixelate(
    img: &mut RgbaImage,
    x0: u32,
    y0: u32,
    rw: u32,
    rh: u32,
    block: u32,
) {
    let block = block.clamp(4, 64);
    let x_end = (x0 + rw).min(img.width());
    let y_end = (y0 + rh).min(img.height());

    let mut by = y0;
    while by < y_end {
        let cell_h = (by + block).min(y_end) - by;
        let mut bx = x0;
        while bx < x_end {
            let cell_w = (bx + block).min(x_end) - bx;
            let count = (cell_w * cell_h) as u64;
            let (mut r, mut g, mut b, mut a) = (0u64, 0u64, 0u64, 0u64);
            for y in by..by + cell_h {
                for x in bx..bx + cell_w {
                    let p = img.get_pixel(x, y);
                    r += u64::from(p[0]);
                    g += u64::from(p[1]);
                    b += u64::from(p[2]);
                    a += u64::from(p[3]);
                }
            }
            let avg = image::Rgba([
                (r / count) as u8,
                (g / count) as u8,
                (b / count) as u8,
                (a / count) as u8,
            ]);
            for y in by..by + cell_h {
                for x in bx..bx + cell_w {
                    img.put_pixel(x, y, avg);
                }
            }
            bx += block;
        }
        by += block;
    }
}

pub fn apply_blur(
    img: &mut RgbaImage,
    x0: u32,
    y0: u32,
    rw: u32,
    rh: u32,
    radius: u32,
) {
    let radius = radius.clamp(2, 36);
    let (img_w, img_h) = img.dimensions();
    let pad = radius * 2;
    let sx0 = x0.saturating_sub(pad);
    let sy0 = y0.saturating_sub(pad);
    let sx1 = (x0 + rw + pad).min(img_w);
    let sy1 = (y0 + rh + pad).min(img_h);
    let sw = (sx1 - sx0) as usize;
    let sh = (sy1 - sy0) as usize;
    if sw == 0 || sh == 0 {
        return;
    }

    let mut buf = vec![0u8; sw * sh * 4];
    for y in 0..sh {
        for x in 0..sw {
            let p = img.get_pixel(sx0 + x as u32, sy0 + y as u32);
            let idx = (y * sw + x) * 4;
            buf[idx..idx + 4].copy_from_slice(&p.0);
        }
    }
    let mut tmp = vec![0u8; sw * sh * 4];
    let r = radius as isize;
    let win = (radius * 2 + 1) as u32;

    for _pass in 0..3 {
        for y in 0..sh {
            let row = y * sw;
            let mut sum = [0u32; 4];
            for dx in -r..=r {
                let cx = dx.clamp(0, sw as isize - 1) as usize;
                let idx = (row + cx) * 4;
                for c in 0..4 {
                    sum[c] += u32::from(buf[idx + c]);
                }
            }
            for x in 0..sw {
                let out_idx = (row + x) * 4;
                for c in 0..4 {
                    tmp[out_idx + c] = (sum[c] / win) as u8;
                }
                let remove_x = (x as isize - r).clamp(0, sw as isize - 1) as usize;
                let add_x = (x as isize + r + 1).clamp(0, sw as isize - 1) as usize;
                let r_idx = (row + remove_x) * 4;
                let a_idx = (row + add_x) * 4;
                for c in 0..4 {
                    sum[c] = sum[c] + u32::from(buf[a_idx + c]) - u32::from(buf[r_idx + c]);
                }
            }
        }
        for x in 0..sw {
            let mut sum = [0u32; 4];
            for dy in -r..=r {
                let cy = dy.clamp(0, sh as isize - 1) as usize;
                let idx = (cy * sw + x) * 4;
                for c in 0..4 {
                    sum[c] += u32::from(tmp[idx + c]);
                }
            }
            for y in 0..sh {
                let out_idx = (y * sw + x) * 4;
                for c in 0..4 {
                    buf[out_idx + c] = (sum[c] / win) as u8;
                }
                let remove_y = (y as isize - r).clamp(0, sh as isize - 1) as usize;
                let add_y = (y as isize + r + 1).clamp(0, sh as isize - 1) as usize;
                let r_idx = (remove_y * sw + x) * 4;
                let a_idx = (add_y * sw + x) * 4;
                for c in 0..4 {
                    sum[c] = sum[c] + u32::from(tmp[a_idx + c]) - u32::from(tmp[r_idx + c]);
                }
            }
        }
    }

    let ox = (x0 - sx0) as usize;
    let oy = (y0 - sy0) as usize;
    for y in 0..rh as usize {
        for x in 0..rw as usize {
            let idx = ((oy + y) * sw + (ox + x)) * 4;
            img.put_pixel(
                x0 + x as u32,
                y0 + y as u32,
                image::Rgba([buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]),
            );
        }
    }
}

pub fn apply_regions(img: &mut RgbaImage, regions: &[MosaicRegion]) {
    let (w, h) = img.dimensions();
    for region in regions {
        let Some((x0, y0, rw, rh)) = clamp_region(
            w,
            h,
            region.rect.x.round() as i32,
            region.rect.y.round() as i32,
            region.rect.width.round().max(0.0) as u32,
            region.rect.height.round().max(0.0) as u32,
        ) else {
            continue;
        };
        match region.kind {
            MosaicKind::Pixel => {
                let block = ((region.strength as f32) * 2.4).round().clamp(6.0, 48.0) as u32;
                apply_pixelate(img, x0, y0, rw, rh, block);
            }
            MosaicKind::Blur => {
                let radius = ((region.strength as f32) * 2.0).round().clamp(4.0, 28.0) as u32;
                apply_blur(img, x0, y0, rw, rh, radius);
            }
        }
    }
}

/// Render a raw RGBA patch directly for GPUI `RenderImage` upload (zero PNG/base64 overhead).
pub fn render_region_patch(source: &RgbaImage, region: &MosaicRegion) -> Result<(Rect, RgbaImage), String> {
    let (img_w, img_h) = source.dimensions();
    let Some((x0, y0, rw, rh)) = clamp_region(
        img_w,
        img_h,
        region.rect.x.round() as i32,
        region.rect.y.round() as i32,
        region.rect.width.round().max(0.0) as u32,
        region.rect.height.round().max(0.0) as u32,
    ) else {
        return Err("区域超出图像边界".to_owned());
    };
    let pad = match region.kind {
        MosaicKind::Pixel => 0,
        MosaicKind::Blur => (((region.strength as f32) * 2.0).round().clamp(4.0, 28.0) as u32) * 2,
    };
    let sx0 = x0.saturating_sub(pad);
    let sy0 = y0.saturating_sub(pad);
    let sx1 = (x0 + rw + pad).min(img_w);
    let sy1 = (y0 + rh + pad).min(img_h);

    let mut sub = image::imageops::crop_imm(source, sx0, sy0, sx1 - sx0, sy1 - sy0).to_image();
    let local = MosaicRegion {
        id: region.id.clone(),
        rect: Rect::new((x0 - sx0) as f32, (y0 - sy0) as f32, rw as f32, rh as f32),
        kind: region.kind,
        strength: region.strength,
    };
    apply_regions(&mut sub, &[local]);
    let patch = image::imageops::crop_imm(&sub, x0 - sx0, y0 - sy0, rw, rh).to_image();
    Ok((Rect::new(x0 as f32, y0 as f32, rw as f32, rh as f32), patch))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixelate_averages_block_colors() {
        let mut img = RgbaImage::new(8, 8);
        for y in 0..8 {
            for x in 0..8 {
                let c = if x < 4 { 0 } else { 200 };
                img.put_pixel(x, y, image::Rgba([c, c, c, 255]));
            }
        }
        apply_pixelate(&mut img, 0, 0, 8, 8, 8);
        assert_eq!(img.get_pixel(0, 0)[0], 100);
        assert_eq!(img.get_pixel(7, 7)[0], 100);
    }

    #[test]
    fn blur_preserves_uniform_color_without_dark_edges() {
        let mut img = RgbaImage::from_pixel(32, 32, image::Rgba([180, 120, 60, 255]));
        apply_blur(&mut img, 4, 4, 24, 24, 6);
        assert_eq!(img.get_pixel(4, 4), &image::Rgba([180, 120, 60, 255]));
        assert_eq!(img.get_pixel(27, 27), &image::Rgba([180, 120, 60, 255]));
    }
}
