pub mod geometry;

use crate::model::{DetectedWindow, MosaicRegion, OcrLine, Rect};

/// Raw RGBA screen capture frame kept in Rust memory (never serialized to JS/base64).
#[derive(Debug, Clone)]
pub struct CaptureFrame {
    pub id: u64,
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    pub windows: Vec<DetectedWindow>,
}

/// Raw RGBA patch returned by `image_fx` for direct GPU `RenderImage` upload.
#[derive(Debug, Clone)]
pub struct FxPatch {
    pub id: String,
    pub rect: Rect,
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// Pure-Rust backend contracts that existing `ext/nshsnap-native/src/*.rs` modules
/// plug into directly once `nshm` macros are removed.
pub trait CaptureBackend {
    fn capture_screen(&mut self) -> Result<CaptureFrame, String>;
    fn release_frame(&mut self, id: u64);
}

pub trait FxBackend {
    fn render_region_fx(&self, frame: &CaptureFrame, region: &MosaicRegion) -> Result<FxPatch, String>;
}

pub trait OcrBackend {
    fn recognize_rgba(&self, width: u32, height: u32, rgba: &[u8]) -> Result<Vec<OcrLine>, String>;
}

pub trait ClipboardBackend {
    fn write_png(&self, png_bytes: &[u8]) -> Result<(), String>;
    fn has_image(&self) -> bool;
}
