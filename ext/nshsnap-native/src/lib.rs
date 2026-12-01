//! nshsnap's Rust: pure-local OCR (ocrs + rten, no server, no API key) and
//! on-demand screen capture (xcap), exported to `App.tsx` as
//! `nshsnap-native`'s `Ocr` and `Screen` modules.

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use image::{DynamicImage, ImageFormat};
use nsh_core::prelude::*;
use ocrs::{ImageSource, OcrEngine, OcrEngineParams};
use std::io::Cursor;
use std::sync::OnceLock;

/// The nshm's exports, imported from `nshsnap-native` in TSX.
#[native_module("nshsnap-native")]
fn native(registry: &mut Registry) {
    registry.module::<Ocr>().module::<Screen>();
}

/// The bundled ocrs models, compiled into the binary so OCR needs no files,
/// no download and no network at run time.
static DETECTION_MODEL: &[u8] = include_bytes!("../models/text-detection.rten");
static RECOGNITION_MODEL: &[u8] = include_bytes!("../models/text-recognition.rten");
static OCR_ENGINE: OnceLock<Result<OcrEngine, String>> = OnceLock::new();

fn ocr_engine() -> Result<&'static OcrEngine, String> {
    OCR_ENGINE
        .get_or_init(|| {
            let detection =
                rten::Model::load_static_slice(DETECTION_MODEL).map_err(|e| e.to_string())?;
            let recognition =
                rten::Model::load_static_slice(RECOGNITION_MODEL).map_err(|e| e.to_string())?;
            OcrEngine::new(OcrEngineParams {
                detection_model: Some(detection),
                recognition_model: Some(recognition),
                ..Default::default()
            })
            .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Escapes a string for JSON (UTF-8 in, ASCII-safe out is not required).
fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn png_data_url(image: &DynamicImage) -> Result<String, String> {
    let mut buffer = Cursor::new(Vec::new());
    image
        .write_to(&mut buffer, ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let encoded = BASE64.encode(buffer.into_inner());
    Ok(format!("data:image/png;base64,{encoded}"))
}

/// Pure-local text recognition.
#[module]
pub struct Ocr;

#[module]
impl Ocr {
    /// Recognises the text of `png_base64` (a `data:` URL or bare base64 PNG of
    /// the region to read) and resolves with JSON:
    /// `{"ok":true,"lines":[{"text","x","y","width","height"}]}`, coordinates in
    /// the PNG's own pixels.
    pub async fn recognize(png_base64: String) -> String {
        match recognize_inner(&png_base64) {
            Ok(lines) => format!("{{\"ok\":true,\"lines\":[{lines}]}}"),
            Err(message) => format!(
                "{{\"ok\":false,\"error\":\"{}\"}}",
                json_escape(&message)
            ),
        }
    }
}

fn recognize_inner(png_base64: &str) -> Result<String, String> {
    let payload = png_base64
        .split_once("base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(png_base64);
    let bytes = BASE64.decode(payload.trim()).map_err(|e| e.to_string())?;
    let image = image::load_from_memory(&bytes).map_err(|e| e.to_string())?;
    let rgb = image.to_rgb8();
    let (width, height) = rgb.dimensions();
    if width == 0 || height == 0 {
        return Err("empty region".to_owned());
    }

    let engine = ocr_engine()?;
    let source = ImageSource::from_bytes(rgb.as_raw(), (width, height)).map_err(|e| e.to_string())?;
    let input = engine.prepare_input(source).map_err(|e| e.to_string())?;
    let words = engine.detect_words(&input).map_err(|e| e.to_string())?;
    let lines = engine.find_text_lines(&input, &words);
    let texts = engine
        .recognize_text(&input, &lines)
        .map_err(|e| e.to_string())?;

    let mut out: Vec<String> = Vec::new();
    for (rects, maybe_line) in lines.iter().zip(texts.iter()) {
        let Some(line) = maybe_line else { continue };
        let text = line.to_string();
        if text.trim().is_empty() || rects.is_empty() {
            continue;
        }
        let mut min_x = f32::MAX;
        let mut min_y = f32::MAX;
        let mut max_x = f32::MIN;
        let mut max_y = f32::MIN;
        for rect in rects {
            for corner in rect.corners() {
                min_x = min_x.min(corner.x);
                min_y = min_y.min(corner.y);
                max_x = max_x.max(corner.x);
                max_y = max_y.max(corner.y);
            }
        }
        out.push(format!(
            "{{\"text\":\"{}\",\"x\":{:.1},\"y\":{:.1},\"width\":{:.1},\"height\":{:.1}}}",
            json_escape(text.trim()),
            min_x,
            min_y,
            (max_x - min_x).max(4.0),
            (max_y - min_y).max(6.0)
        ));
    }
    Ok(out.join(","))
}

/// The screen, captured once when it is asked for: nothing runs in the
/// background and no frame is kept after the call.
#[module]
pub struct Screen;

#[module]
impl Screen {
    /// Captures the primary display and resolves with JSON:
    /// `{"ok":true,"dataUrl":"data:image/png;base64,…","width":…,"height":…}`.
    pub async fn capture() -> String {
        match capture_inner() {
            Ok((data_url, width, height)) => format!(
                "{{\"ok\":true,\"dataUrl\":\"{}\",\"width\":{},\"height\":{}}}",
                data_url, width, height
            ),
            Err(message) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message)),
        }
    }
}

fn capture_inner() -> Result<(String, u32, u32), String> {
    let monitors = xcap::Monitor::all().map_err(|e| e.to_string())?;
    let primary = monitors
        .into_iter()
        .find(|monitor| monitor.is_primary().unwrap_or(false))
        .or_else(|| xcap::Monitor::all().ok().and_then(|all| all.into_iter().next()))
        .ok_or_else(|| "no display found".to_owned())?;
    let frame = primary.capture_image().map_err(|e| e.to_string())?;
    let (width, height) = frame.dimensions();
    let image = DynamicImage::ImageRgba8(frame);
    Ok((png_data_url(&image)?, width, height))
}
