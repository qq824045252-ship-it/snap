//! Offline local CJK+Latin OCR using embedded PP-OCRv6 Small models (`oar-ocr`).

use crate::core::geometry::clamp_rect;
use crate::model::{OcrLine, Rect};
use image::imageops::FilterType;
use image::{Rgb, RgbImage, RgbaImage};
use oar_ocr::core::ModelSource;
use oar_ocr::core::config::{OrtExecutionProvider, OrtSessionConfig};
use oar_ocr::domain::TextDetectionConfig;
use oar_ocr::prelude::{OAROCR, OAROCRBuilder};
use std::sync::OnceLock;

static PP_OCRV6_SMALL_DET: &[u8] =
    include_bytes!("../../ext/nshsnap-native/models/pp-ocrv6_small_det.onnx");
static PP_OCRV6_SMALL_REC: &[u8] =
    include_bytes!("../../ext/nshsnap-native/models/pp-ocrv6_small_rec.onnx");
static PP_OCRV6_DICT: &str =
    include_str!("../../ext/nshsnap-native/models/ppocrv6_dict.txt");

fn pp_ocrv6_small_detection() -> TextDetectionConfig {
    TextDetectionConfig {
        score_threshold: 0.2,
        box_threshold: 0.45,
        unclip_ratio: 1.4,
        max_candidates: 3000,
        ..TextDetectionConfig::default()
    }
}

fn low_mem_ort_config() -> OrtSessionConfig {
    // Cap ORT intra-op threads to 4 (instead of spawning N-1 workers per
    // session for both det and rec on high-core CPUs) and keep inter-op at 1
    // to curb thread count and per-thread arena overhead while keeping warm
    // single-screenshot OCR in the ~100-130 ms range.
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 4))
        .unwrap_or(4);
    OrtSessionConfig::new()
        .with_execution_providers(vec![OrtExecutionProvider::CPU])
        .with_intra_threads(threads)
        .with_inter_threads(1)
}

fn oar_engine() -> Result<&'static OAROCR, String> {
    static ENGINE: OnceLock<Result<OAROCR, String>> = OnceLock::new();
    ENGINE
        .get_or_init(|| {
            OAROCRBuilder::new(
                ModelSource::from(PP_OCRV6_SMALL_DET),
                ModelSource::from(PP_OCRV6_SMALL_REC),
                "",
            )
            .character_dict_content(PP_OCRV6_DICT)
            .text_detection_config(pp_ocrv6_small_detection())
            .ort_session(low_mem_ort_config())
            .image_batch_size(1)
            .region_batch_size(4)
            .build()
            .map_err(|e| format!("OCR 引擎初始化失败：{e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[derive(Debug)]
pub struct PreparedRegion {
    pub rgb: RgbImage,
    pub origin_x: f32,
    pub origin_y: f32,
    pub scale: f32,
    pub pad: f32,
}

/// Crop, optionally upscale small strips, and add a white margin so edge glyphs
/// are detected cleanly by PP-OCRv6.
pub fn prepare_region(rgba: &RgbaImage, rect: Rect) -> Result<PreparedRegion, String> {
    let (img_w, img_h) = rgba.dimensions();
    if img_w == 0 || img_h == 0 {
        return Err("图像尺寸为空".to_owned());
    }
    let area = clamp_rect(rect, img_w, img_h);
    let x = area.x.round() as u32;
    let y = area.y.round() as u32;
    let w = (area.width.round().max(1.0) as u32).min(img_w.saturating_sub(x));
    let h = (area.height.round().max(1.0) as u32).min(img_h.saturating_sub(y));
    if w == 0 || h == 0 {
        return Err("选区尺寸为空".to_owned());
    }

    let cropped = image::imageops::crop_imm(rgba, x, y, w, h).to_image();
    let mut rgb = RgbImage::new(w, h);
    for (px, py, p) in cropped.enumerate_pixels() {
        rgb.put_pixel(px, py, Rgb([p[0], p[1], p[2]]));
    }

    let scale = if h < 64 || w < 120 { 2.0_f32 } else { 1.0_f32 };
    let scaled = if scale > 1.0 {
        image::imageops::resize(
            &rgb,
            ((w as f32) * scale).round() as u32,
            ((h as f32) * scale).round() as u32,
            FilterType::Triangle,
        )
    } else {
        rgb
    };

    let pad_u32 = 16u32;
    let (sw, sh) = scaled.dimensions();
    let mut padded = RgbImage::from_pixel(sw + pad_u32 * 2, sh + pad_u32 * 2, Rgb([255, 255, 255]));
    image::imageops::overlay(&mut padded, &scaled, i64::from(pad_u32), i64::from(pad_u32));

    Ok(PreparedRegion {
        rgb: padded,
        origin_x: x as f32,
        origin_y: y as f32,
        scale,
        pad: pad_u32 as f32,
    })
}

/// Recognize text inside `rect` of `rgba`, returning lines in `rgba` pixel coordinates.
pub fn recognize_region(rgba: &RgbaImage, rect: Rect) -> Result<Vec<OcrLine>, String> {
    let input = prepare_region(rgba, rect)?;
    let engine = oar_engine()?;
    let results = engine
        .predict(vec![input.rgb])
        .map_err(|e| format!("OCR 推理失败：{e}"))?;
    let Some(result) = results.first() else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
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
        out.push(OcrLine {
            text: text.to_owned(),
            x: (min_x - input.pad) / input.scale + input.origin_x,
            y: (min_y - input.pad) / input.scale + input.origin_y,
            width: box_w / input.scale,
            height: box_h / input.scale,
        });
    }

    out.sort_by(|a, b| {
        let row_gap = (a.y - b.y).abs();
        let line_h = a.height.min(b.height).max(8.0);
        if row_gap < line_h * 0.5 {
            a.x.total_cmp(&b.x)
        } else {
            a.y.total_cmp(&b.y)
        }
    });
    Ok(out)
}

/// Recognize text across the full image.
pub fn recognize_image(rgba: &RgbaImage) -> Result<Vec<OcrLine>, String> {
    let (w, h) = rgba.dimensions();
    recognize_region(rgba, Rect::new(0.0, 0.0, w as f32, h as f32))
}

/// Join recognized lines into clipboard-ready text.
pub fn join_lines(lines: &[OcrLine]) -> String {
    lines
        .iter()
        .map(|l| l.text.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn prepare_region_upscales_small_strips_and_pads() {
        let img = RgbaImage::from_pixel(200, 100, Rgba([240, 240, 240, 255]));
        let prep = prepare_region(&img, Rect::new(10.0, 20.0, 80.0, 30.0)).unwrap();
        assert_eq!(prep.scale, 2.0);
        assert_eq!(prep.pad, 16.0);
        assert_eq!(prep.rgb.dimensions(), (80 * 2 + 32, 30 * 2 + 32));
    }

    #[test]
    fn embedded_models_run_offline() {
        let blank = RgbaImage::from_pixel(320, 96, Rgba([255, 255, 255, 255]));
        let lines = recognize_image(&blank).expect("embedded PP-OCRv6 runs offline");
        assert!(lines.iter().all(|l| !l.text.is_empty()));
    }
}
