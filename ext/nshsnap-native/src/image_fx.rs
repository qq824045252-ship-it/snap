//! Real pixel-level mosaic (pixelate) and blur effects + image composition in Rust.
//!
//! Keeps heavy pixel processing out of TSX `<Canvas>`:
//! - Capture overlay reads directly from `crate::capture::SLOT`.
//! - Main stage caches the single active decoded `RgbaImage` by `itemId` and drops
//!   the previous one on switch.

use crate::{BASE64, capture, json_escape, png_data_url};
use base64::Engine as _;
use image::{DynamicImage, RgbaImage};
use nsh_core::prelude::*;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FxMode {
    Pixel,
    Blur,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct FxRegion {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) mode: FxMode,
    /// Brush width / strength from TSX (`a.width`).
    pub(crate) strength: f32,
}

struct ActiveImage {
    id: String,
    rgba: Arc<RgbaImage>,
}

static ACTIVE_IMAGE: Mutex<Option<ActiveImage>> = Mutex::new(None);

fn active_slot() -> MutexGuard<'static, Option<ActiveImage>> {
    ACTIVE_IMAGE.lock().unwrap_or_else(|p| p.into_inner())
}

pub(crate) fn parse_mode(raw: Option<&str>) -> FxMode {
    match raw {
        Some("blur") => FxMode::Blur,
        _ => FxMode::Pixel,
    }
}

pub(crate) fn parse_regions(value: Option<&serde_json::Value>) -> Vec<FxRegion> {
    let Some(items) = value.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let x = item.get("x")?.as_f64()?.round() as i32;
            let y = item.get("y")?.as_f64()?.round() as i32;
            let width = item.get("width")?.as_f64()?.round().max(0.0) as u32;
            let height = item.get("height")?.as_f64()?.round().max(0.0) as u32;
            if width == 0 || height == 0 {
                return None;
            }
            let mode = parse_mode(item.get("mode").and_then(|v| v.as_str()));
            let strength = item
                .get("strength")
                .and_then(|v| v.as_f64())
                .unwrap_or(6.0) as f32;
            Some(FxRegion {
                x,
                y,
                width,
                height,
                mode,
                strength,
            })
        })
        .collect()
}

/// Clamps `(x, y, w, h)` to image bounds; returns `None` if completely outside.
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

/// Block-average pixelation on `(x0, y0, rw, rh)` in place.
pub(crate) fn apply_pixelate(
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

/// Fast 3-pass separable box blur (visually equivalent to Gaussian blur, O(W*H)).
/// Samples a padded neighborhood with clamped borders so edges never darken.
pub(crate) fn apply_blur(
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
        // Horizontal pass: buf -> tmp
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
        // Vertical pass: tmp -> buf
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

    // Write back only the requested rectangle.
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

/// Applies ordered mosaic/blur regions onto `img` in place.
/// Coordinates are in `img` pixel space.
pub(crate) fn apply_regions(img: &mut RgbaImage, regions: &[FxRegion]) {
    let (w, h) = img.dimensions();
    for region in regions {
        let Some((x0, y0, rw, rh)) =
            clamp_region(w, h, region.x, region.y, region.width, region.height)
        else {
            continue;
        };
        match region.mode {
            FxMode::Pixel => {
                let block = (region.strength * 2.4).round().clamp(6.0, 48.0) as u32;
                apply_pixelate(img, x0, y0, rw, rh, block);
            }
            FxMode::Blur => {
                let radius = (region.strength * 2.0).round().clamp(4.0, 28.0) as u32;
                apply_blur(img, x0, y0, rw, rh, radius);
            }
        }
    }
}

/// Renders one region patch (for live Canvas preview) by applying FX on a padded crop
/// and returning just the exact `(x0, y0, rw, rh)` patch as a PNG data URL.
fn render_region_patch(source: &RgbaImage, region: FxRegion) -> Result<String, String> {
    let (img_w, img_h) = source.dimensions();
    let Some((x0, y0, rw, rh)) =
        clamp_region(img_w, img_h, region.x, region.y, region.width, region.height)
    else {
        return Err("区域超出图像边界".to_owned());
    };
    let pad = match region.mode {
        FxMode::Pixel => 0,
        FxMode::Blur => ((region.strength * 2.0).round().clamp(4.0, 28.0) as u32) * 2,
    };
    let sx0 = x0.saturating_sub(pad);
    let sy0 = y0.saturating_sub(pad);
    let sx1 = (x0 + rw + pad).min(img_w);
    let sy1 = (y0 + rh + pad).min(img_h);

    let mut sub =
        image::imageops::crop_imm(source, sx0, sy0, sx1 - sx0, sy1 - sy0).to_image();
    let local_region = FxRegion {
        x: (x0 - sx0) as i32,
        y: (y0 - sy0) as i32,
        width: rw,
        height: rh,
        mode: region.mode,
        strength: region.strength,
    };
    apply_regions(&mut sub, &[local_region]);
    let patch = image::imageops::crop_imm(&sub, x0 - sx0, y0 - sy0, rw, rh).to_image();
    let data_url = png_data_url(&DynamicImage::ImageRgba8(patch))?;
    Ok(format!(
        "{{\"ok\":true,\"dataUrl\":\"{}\",\"x\":{},\"y\":{},\"width\":{},\"height\":{}}}",
        data_url, x0, y0, rw, rh
    ))
}

fn load_source_image(
    item_id: &str,
    file_path: Option<&str>,
    data_url: Option<&str>,
) -> Result<Arc<RgbaImage>, String> {
    {
        let guard = active_slot();
        if let Some(cached) = guard.as_ref() {
            if cached.id == item_id {
                return Ok(Arc::clone(&cached.rgba));
            }
        }
    }

    let decoded = if let Some(path) = file_path.filter(|p| !p.is_empty()) {
        image::open(Path::new(path))
            .map_err(|e| format!("读取图片失败：{e}"))?
            .to_rgba8()
    } else if let Some(url) = data_url.filter(|u| !u.is_empty()) {
        let payload = url
            .split_once("base64,")
            .map(|(_, r)| r)
            .unwrap_or(url)
            .trim();
        let bytes = BASE64
            .decode(payload)
            .map_err(|e| format!("Base64 解码失败：{e}"))?;
        image::load_from_memory(&bytes)
            .map_err(|e| format!("图片解码失败：{e}"))?
            .to_rgba8()
    } else {
        return Err("缺少图片路径或数据".to_owned());
    };

    let arc = Arc::new(decoded);
    *active_slot() = Some(ActiveImage {
        id: item_id.to_owned(),
        rgba: Arc::clone(&arc),
    });
    Ok(arc)
}

/// Real pixel mosaic/blur effects and image composition (capture and gallery).
#[module]
pub struct ImageFx;

#[module]
impl ImageFx {
    /// Generates a real mosaic/blur preview patch directly from `capture::SLOT`.
    pub async fn capture_region_fx(args: String) -> String {
        let result = (|| -> Result<String, String> {
            let req: serde_json::Value =
                serde_json::from_str(&args).map_err(|e| format!("参数无效：{e}"))?;
            let frame = capture::latest().ok_or_else(|| "没有正在处理的截图".to_owned())?;
            let region = FxRegion {
                x: req.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0).round() as i32,
                y: req.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0).round() as i32,
                width: req
                    .get("width")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .round()
                    .max(0.0) as u32,
                height: req
                    .get("height")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .round()
                    .max(0.0) as u32,
                mode: parse_mode(req.get("mode").and_then(|v| v.as_str())),
                strength: req.get("strength").and_then(|v| v.as_f64()).unwrap_or(6.0) as f32,
            };
            render_region_patch(&frame.rgba, region)
        })();
        match result {
            Ok(json) => json,
            Err(msg) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&msg)),
        }
    }

    /// Generates a real mosaic/blur preview patch for the active gallery image.
    pub async fn image_region_fx(args: String) -> String {
        let result = (|| -> Result<String, String> {
            let req: serde_json::Value =
                serde_json::from_str(&args).map_err(|e| format!("参数无效：{e}"))?;
            let item_id = req.get("itemId").and_then(|v| v.as_str()).unwrap_or_default();
            let file_path = req.get("filePath").and_then(|v| v.as_str());
            let data_url = req.get("dataUrl").and_then(|v| v.as_str());
            let img = load_source_image(item_id, file_path, data_url)?;
            let region = FxRegion {
                x: req.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0).round() as i32,
                y: req.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0).round() as i32,
                width: req
                    .get("width")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .round()
                    .max(0.0) as u32,
                height: req
                    .get("height")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .round()
                    .max(0.0) as u32,
                mode: parse_mode(req.get("mode").and_then(|v| v.as_str())),
                strength: req.get("strength").and_then(|v| v.as_f64()).unwrap_or(6.0) as f32,
            };
            render_region_patch(&img, region)
        })();
        match result {
            Ok(json) => json,
            Err(msg) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&msg)),
        }
    }

    /// Composes mosaics + vector overlay PNG + optional rotation onto an image in Rust.
    pub async fn compose(args: String) -> String {
        let result = (|| -> Result<String, String> {
            let req: serde_json::Value =
                serde_json::from_str(&args).map_err(|e| format!("参数无效：{e}"))?;
            let item_id = req.get("itemId").and_then(|v| v.as_str()).unwrap_or_default();
            let file_path = req.get("filePath").and_then(|v| v.as_str());
            let data_url = req.get("dataUrl").and_then(|v| v.as_str());
            let overlay = req.get("overlay").and_then(|v| v.as_str()).unwrap_or_default();
            let rotation = req
                .get("rotation")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                .rem_euclid(360);
            let mosaics = parse_regions(req.get("mosaics"));

            let base = load_source_image(item_id, file_path, data_url)?;
            let mut canvas = (*base).clone();
            apply_regions(&mut canvas, &mosaics);
            capture::blend_overlay(&mut canvas, overlay)?;

            let rotated = match rotation {
                90 => image::imageops::rotate90(&canvas),
                180 => image::imageops::rotate180(&canvas),
                270 => image::imageops::rotate270(&canvas),
                _ => canvas,
            };
            let (width, height) = rotated.dimensions();
            let out_url = png_data_url(&DynamicImage::ImageRgba8(rotated))?;
            Ok(format!(
                "{{\"ok\":true,\"dataUrl\":\"{}\",\"width\":{},\"height\":{}}}",
                out_url, width, height
            ))
        })();
        match result {
            Ok(json) => json,
            Err(msg) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&msg)),
        }
    }

    /// Drops the cached active gallery image from Rust memory.
    pub async fn release_image() {
        *active_slot() = None;
    }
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

    #[test]
    fn blur_smooths_sharp_step() {
        let mut img = RgbaImage::new(32, 16);
        for y in 0..16 {
            for x in 0..32 {
                let v = if x < 16 { 0 } else { 255 };
                img.put_pixel(x, y, image::Rgba([v, v, v, 255]));
            }
        }
        apply_blur(&mut img, 8, 0, 16, 16, 4);
        let mid = img.get_pixel(16, 8)[0];
        assert!(mid > 80 && mid < 180, "expected blurred mid value, got {mid}");
    }
}
