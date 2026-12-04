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
