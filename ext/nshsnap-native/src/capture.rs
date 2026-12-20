//! The one full-screen frame the app is working on, kept in Rust.
//!
//! A 2560×1440 capture is 14.7 MB of pixels. Encoding it as a PNG data URL,
//! carrying the base64 over the JS bridge and letting the platform decode and
//! cache it cost ~42 MB per screenshot and never came back (measured on this
//! machine). The frame now lives here alone: the overlay draws it straight into
//! Direct2D ([`crate::backdrop`]), and cropping, OCR, copy and save read it
//! from this slot. Only the finished selection — the size of the shot the user
//! asked for — is encoded, and only when it leaves the overlay.

use image::RgbaImage;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use base64::Engine as _;

/// One capture: the screen's pixels and what the overlay needs to ask for them.
pub(crate) struct Frame {
    pub(crate) id: u64,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) rgba: RgbaImage,
}

/// The current capture and nothing older: storing the next one drops the last.
static SLOT: Mutex<Option<Arc<Frame>>> = Mutex::new(None);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn slot() -> MutexGuard<'static, Option<Arc<Frame>>> {
    SLOT.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Makes `rgba` the current capture and answers its id.
pub(crate) fn store(rgba: RgbaImage) -> u64 {
    let (width, height) = rgba.dimensions();
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    *slot() = Some(Arc::new(Frame {
        id,
        width,
        height,
        rgba,
    }));
    id
}

/// The current capture, whatever its id.
pub(crate) fn latest() -> Option<Arc<Frame>> {
    slot().clone()
}

/// The current capture when it is still the one `id` names.
pub(crate) fn load(id: u64) -> Option<Arc<Frame>> {
    let frame = slot();
    frame
        .as_ref()
        .filter(|frame| frame.id == id)
        .map(Arc::clone)
}

/// Drops the current capture: its pixels are freed the moment the overlay closes.
pub(crate) fn release() {
    *slot() = None;
}

/// `width`×`height` of the capture at `(x, y)`, clamped to what it holds.
pub(crate) fn crop(frame: &Frame, x: i32, y: i32, width: u32, height: u32) -> RgbaImage {
    let x = x.clamp(0, frame.width.saturating_sub(1) as i32) as u32;
    let y = y.clamp(0, frame.height.saturating_sub(1) as i32) as u32;
    let width = width.max(1).min(frame.width.saturating_sub(x));
    let height = height.max(1).min(frame.height.saturating_sub(y));
    image::imageops::crop_imm(&frame.rgba, x, y, width, height).to_image()
}

/// Paints the overlay's annotations (`overlay_base64`: a RGBA PNG, the size of
/// the crop, straight alpha) over the crop's top-left corner.
pub(crate) fn blend_overlay(crop: &mut RgbaImage, overlay_base64: &str) -> Result<(), String> {
    let payload = overlay_base64
        .split_once("base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(overlay_base64)
        .trim();
    if payload.is_empty() {
        return Ok(());
    }
    let bytes = crate::BASE64
        .decode(payload)
        .map_err(|error| error.to_string())?;
    let annotations = image::load_from_memory(&bytes)
        .map_err(|error| error.to_string())?
        .to_rgba8();
    let (width, height) = annotations.dimensions();
    for y in 0..height.min(crop.height()) {
        for x in 0..width.min(crop.width()) {
            let source = annotations.get_pixel(x, y);
            let alpha = u32::from(source[3]);
            if alpha == 0 {
                continue;
            }
            let drop = crop.get_pixel_mut(x, y);
            let under = 255 - alpha;
            for channel in 0..3 {
                drop[channel] =
                    ((u32::from(source[channel]) * alpha + u32::from(drop[channel]) * under) / 255)
                        as u8;
            }
            drop[3] = 255;
        }
    }
    Ok(())
}

/// The capture as premultiplied BGRA rows, what a Direct2D bitmap is made of.
#[allow(dead_code)]
pub(crate) fn premultiplied_bgra(frame: &Frame) -> Vec<u8> {
    let mut out = Vec::with_capacity((frame.width * frame.height * 4) as usize);
    for pixel in frame.rgba.pixels() {
        let alpha = u32::from(pixel[3]);
        let scale = |value: u8| -> u8 {
            if alpha == 255 {
                value
            } else {
                ((u32::from(value) * alpha + 127) / 255) as u8
            }
        };
        out.extend_from_slice(&[scale(pixel[2]), scale(pixel[1]), scale(pixel[0]), pixel[3]]);
    }
    out
}

/// The smallest side the OCR engine reads well; anything smaller is scaled up.
const OCR_MIN_SIDE: f32 = 96.0;
/// The largest side the engine accepts.
const OCR_MAX_SIDE: f32 = 4096.0;

/// What the engine is given for one region, and how to read its answers back.
pub(crate) struct OcrInput {
    pub(crate) image: image::RgbImage,
    /// Margin in the prepared image, in its pixels.
    pub(crate) pad: f32,
    /// How much the region was scaled up.
    pub(crate) scale: f32,
}

/// A region of the capture prepared for the OCR engine the way the app always
/// did it in JS: small regions are scaled up (a single line of small text, up to
/// 4×), a large one is left at 1:1, and the result is padded on a dark margin so
/// text touching the edge is not clipped. Nothing is encoded on the way: the
/// pixels go from this frame straight into `predict`.
pub(crate) fn ocr_region(frame: &Frame, x: i32, y: i32, width: u32, height: u32) -> OcrInput {
    let crop = image::DynamicImage::ImageRgba8(crop(frame, x, y, width, height)).to_rgb8();
    let (width, height) = crop.dimensions();
    let short_side = width.min(height) as f32;
    let long_side = width.max(height) as f32;

    let mut scale = 2.0f32;
    if short_side < OCR_MIN_SIDE {
        scale = (OCR_MIN_SIDE / short_side.max(1.0)).clamp(2.0, 4.0);
    }
    if short_side >= 900.0 && long_side >= 1600.0 {
        scale = 1.0;
    }
    let scale = scale
        .clamp(1.0, 4.0)
        .min(OCR_MAX_SIDE / long_side.max(1.0))
        .max(1.0);

    // A small margin keeps text that touches the crop edge from being clipped away.
    let pad = (8.0 * scale).round().max(6.0) as u32;
    let content_width = ((width as f32 * scale).round() as u32).max(1);
    let content_height = ((height as f32 * scale).round() as u32).max(1);
    let out_width = (content_width + pad * 2).min(OCR_MAX_SIDE as u32);
    let out_height = (content_height + pad * 2).min(OCR_MAX_SIDE as u32);

    let content = image::imageops::resize(&crop, content_width, content_height, image::imageops::FilterType::Triangle);
    let mut canvas = image::RgbImage::from_pixel(out_width, out_height, image::Rgb([19, 19, 20]));
    image::imageops::overlay(&mut canvas, &content, i64::from(pad), i64::from(pad));
    OcrInput {
        image: canvas,
        pad: pad as f32,
        scale,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(width: u32, height: u32) -> Frame {
        Frame {
            id: 1,
            width,
            height,
            rgba: RgbaImage::from_pixel(width, height, image::Rgba([10, 20, 30, 255])),
        }
    }

    /// A single line of small text is scaled up and padded, the way the JS side
    /// used to prepare it; the margin is twice the pad on each axis.
    #[test]
    fn small_regions_are_scaled_up_and_padded() {
        let input = ocr_region(&frame(64, 24), 0, 0, 64, 24);
        assert!(input.scale > 1.0, "small region kept scale {}", input.scale);
        let (width, height) = input.image.dimensions();
        assert_eq!(
            width,
            (64.0 * input.scale).round() as u32 + input.pad as u32 * 2
        );
        assert_eq!(
            height,
            (24.0 * input.scale).round() as u32 + input.pad as u32 * 2
        );
        assert!(width <= OCR_MAX_SIDE as u32);
    }

    /// A picture-sized region is read at 1:1: upscaling it would only cost time.
    #[test]
    fn large_regions_stay_at_one() {
        let input = ocr_region(&frame(1600, 1000), 0, 0, 1600, 1000);
        assert_eq!(input.scale, 1.0);
    }

    /// Nothing is premultiplied into a colour of its own when the alpha is opaque.
    #[test]
    fn opaque_pixels_become_bgra_unchanged() {
        let bgra = premultiplied_bgra(&frame(2, 1));
        assert_eq!(&bgra[0..4], &[30, 20, 10, 255]);
    }
}
