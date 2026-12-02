//! nshsnap's Rust: pure-local CJK+Latin OCR (Windows.Media.Ocr on Windows,
//! lazy-loaded PP-OCRv6 via oar-ocr on Linux/macOS) and on-demand screen
//! capture (xcap), exported to `App.tsx` as `nshsnap-native`'s `Ocr` and
//! `Screen` modules.

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use image::{DynamicImage, ImageFormat};
use nsh_core::prelude::*;
use std::io::Cursor;

/// The nshm's exports, imported from `nshsnap-native` in TSX.
#[native_module("nshsnap-native")]
fn native(registry: &mut Registry) {
    registry.module::<Ocr>().module::<Screen>();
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

    #[cfg(target_os = "windows")]
    {
        recognize_windows(&bytes)
    }

    #[cfg(not(target_os = "windows"))]
    {
        recognize_oar(&bytes)
    }
}

#[cfg(target_os = "windows")]
fn is_ascii_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '/' | '%' | ':')
}

/// CJK ideographs (incl. Extension A and compatibility forms), not CJK punctuation.
#[cfg(target_os = "windows")]
fn is_han(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}')
}

/// Joins WinRT OCR words cleanly: keeps spaces between Latin words and at the
/// Han/Latin boundary, while removing the spurious spaces Windows.Media.Ocr
/// inserts between adjacent CJK characters. Digits never get a space either:
/// the engine splits a long run (an ID number arrives as "1101 0119 9001 ...")
/// and "1990年1月1日" must read back joined.
#[cfg(target_os = "windows")]
fn join_ocr_words(words: &[String]) -> String {
    let mut out = String::new();
    for word in words {
        let trimmed = word.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let (Some(prev), Some(next)) = (out.chars().last(), trimmed.chars().next()) {
            let prev_latin = is_ascii_word_char(prev);
            let next_latin = is_ascii_word_char(next);
            let boundary = (prev_latin && next_latin)
                || (prev_latin && is_han(next))
                || (is_han(prev) && next_latin);
            // A digit on either side of the boundary means one token was cut apart.
            // The trailing X of an ID number is part of the same token too.
            let inside_number = (prev.is_ascii_digit() && next.is_ascii_digit())
                || (prev.is_ascii_digit() && is_han(next))
                || (is_han(prev) && next.is_ascii_digit())
                || (prev.is_ascii_digit() && matches!(next, 'X' | 'x'));
            if boundary && !inside_number {
                out.push(' ');
            }
        }
        out.push_str(trimmed);
    }
    out
}

#[cfg(target_os = "windows")]
fn recognize_windows(png_bytes: &[u8]) -> Result<String, String> {
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::BitmapDecoder;
    use windows::Media::Ocr::OcrEngine as WinOcrEngine;
    use windows::Storage::Streams::{DataWriter, IRandomAccessStream, InMemoryRandomAccessStream};
    use windows::core::{HSTRING, Interface};

    let stream = InMemoryRandomAccessStream::new().map_err(|e| e.to_string())?;
    let output = stream.GetOutputStreamAt(0).map_err(|e| e.to_string())?;
    let writer = DataWriter::CreateDataWriter(&output).map_err(|e| e.to_string())?;
    writer.WriteBytes(png_bytes).map_err(|e| e.to_string())?;
    writer
        .StoreAsync()
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;
    writer
        .FlushAsync()
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;
    let _ = writer.DetachStream();
    stream.Seek(0).map_err(|e| e.to_string())?;

    let ras: IRandomAccessStream = stream.cast().map_err(|e| e.to_string())?;
    let decoder = BitmapDecoder::CreateAsync(&ras)
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;
    let bitmap = decoder
        .GetSoftwareBitmapAsync()
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;

    // Prefer Simplified Chinese (recognizes both Chinese and English), else user profile languages.
    let engine = Language::CreateLanguage(&HSTRING::from("zh-Hans-CN"))
        .ok()
        .filter(|lang| WinOcrEngine::IsLanguageSupported(lang).unwrap_or(false))
        .and_then(|lang| WinOcrEngine::TryCreateFromLanguage(&lang).ok())
        .or_else(|| WinOcrEngine::TryCreateFromUserProfileLanguages().ok())
        .ok_or_else(|| "Windows OCR engine unavailable".to_owned())?;

    let result = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;

    let mut out: Vec<String> = Vec::new();
    let lines = result.Lines().map_err(|e| e.to_string())?;
    for line in lines {
        let words = line.Words().map_err(|e| e.to_string())?;
        let mut word_texts: Vec<String> = Vec::new();
        let mut min_x = f32::MAX;
        let mut min_y = f32::MAX;
        let mut max_x = f32::MIN;
        let mut max_y = f32::MIN;
        for word in words {
            if let Ok(text) = word.Text() {
                word_texts.push(text.to_string());
            }
            if let Ok(rect) = word.BoundingRect() {
                min_x = min_x.min(rect.X);
                min_y = min_y.min(rect.Y);
                max_x = max_x.max(rect.X + rect.Width);
                max_y = max_y.max(rect.Y + rect.Height);
            }
        }
        let text = join_ocr_words(&word_texts);
        if text.is_empty() || !min_x.is_finite() {
            continue;
        }
        out.push(format!(
            "{{\"text\":\"{}\",\"x\":{:.1},\"y\":{:.1},\"width\":{:.1},\"height\":{:.1}}}",
            json_escape(&text),
            min_x,
            min_y,
            (max_x - min_x).max(4.0),
            (max_y - min_y).max(6.0)
        ));
    }
    Ok(out.join(","))
}

#[cfg(not(target_os = "windows"))]
fn oar_engine() -> Result<&'static oar_ocr::oarocr::OAROCR, String> {
    use oar_ocr::prelude::{OAROCR, OAROCRBuilder, PpOcrV6Size};
    use std::sync::OnceLock;

    static ENGINE: OnceLock<Result<OAROCR, String>> = OnceLock::new();
    ENGINE
        .get_or_init(|| {
            OAROCRBuilder::pp_ocrv6(PpOcrV6Size::Small)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[cfg(not(target_os = "windows"))]
fn recognize_oar(bytes: &[u8]) -> Result<String, String> {
    let image = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
    let rgb = image.to_rgb8();
    let (width, height) = rgb.dimensions();
    if width == 0 || height == 0 {
        return Err("empty region".to_owned());
    }

    let engine = oar_engine()?;
    let results = engine.predict(vec![rgb]).map_err(|e| e.to_string())?;
    let Some(result) = results.first() else {
        return Ok(String::new());
    };

    let mut out: Vec<String> = Vec::new();
    for region in &result.text_regions {
        let Some(text) = region.text.as_deref().map(str::trim) else {
            continue;
        };
        if text.is_empty() {
            continue;
        }
        let bbox = &region.bounding_box;
        let min_x = bbox.x_min();
        let min_y = bbox.y_min();
        let box_w = (bbox.x_max() - min_x).max(4.0);
        let box_h = (bbox.y_max() - min_y).max(6.0);
        out.push(format!(
            "{{\"text\":\"{}\",\"x\":{:.1},\"y\":{:.1},\"width\":{:.1},\"height\":{:.1}}}",
            json_escape(text),
            min_x,
            min_y,
            box_w,
            box_h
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

#[cfg(all(test, target_os = "windows"))]
mod join_ocr_words_tests {
    use super::*;

    fn to_words(input: &[&str]) -> Vec<String> {
        input.iter().map(|word| word.to_string()).collect()
    }

    #[test]
    fn drops_spaces_between_cjk_characters() {
        assert_eq!(join_ocr_words(&to_words(&["中", "文", "测", "试"])), "中文测试");
    }

    #[test]
    fn keeps_spaces_between_latin_words() {
        assert_eq!(join_ocr_words(&to_words(&["hello", "world"])), "hello world");
    }

    #[test]
    fn keeps_space_at_han_latin_boundary() {
        assert_eq!(
            join_ocr_words(&to_words(&["项目", "Alpha", "2026", "验收"])),
            "项目 Alpha 2026验收"
        );
        assert_eq!(join_ocr_words(&to_words(&["中文", "OCR", "测试"])), "中文 OCR 测试");
    }

    #[test]
    fn keeps_split_numbers_together() {
        assert_eq!(
            join_ocr_words(&to_words(&["1101", "0119", "9001", "0112", "34"])),
            "110101199001011234"
        );
        assert_eq!(
            join_ocr_words(&to_words(&["1990", "年", "1", "月", "1", "日"])),
            "1990年1月1日"
        );
        assert_eq!(join_ocr_words(&to_words(&["55", "℃", "恒", "温", "岛"])), "55℃恒温岛");
        assert_eq!(
            join_ocr_words(&to_words(&["11010119900101123", "X"])),
            "11010119900101123X"
        );
    }

    #[test]
    fn keeps_no_space_before_cjk_punctuation() {
        assert_eq!(
            join_ocr_words(&to_words(&["你好", "，", "世界", "！"])),
            "你好，世界！"
        );
        assert_eq!(join_ocr_words(&to_words(&["OCR", "：", "测试"])), "OCR：测试");
    }
}
