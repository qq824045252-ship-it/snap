use serde::{Deserialize, Serialize};

/// A point in image pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pt {
    pub x: f32,
    pub y: f32,
}

impl Pt {
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
}

/// A rectangle in image pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Rect {
    pub const fn new(x: f32, y: f32, width: f32, height: f32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub fn right(&self) -> f32 {
        self.x + self.width
    }

    pub fn bottom(&self) -> f32 {
        self.y + self.height
    }

    pub fn contains(&self, pt: Pt) -> bool {
        pt.x >= self.x && pt.x <= self.right() && pt.y >= self.y && pt.y <= self.bottom()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tool {
    Arrow,
    Rect,
    Ellipse,
    Pen,
    Highlight,
    Mosaic,
    Step,
    Dot,
    Text,
}

/// How the arrow tool draws its line: plain, one head, or two.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ArrowHead {
    Line,
    Arrow,
    Double,
}

/// The arrow tool's presets, each a common line-and-head combination.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ArrowStyle {
    Line,
    Arrow,
    Double,
    Dashed,
    DashedArrow,
}

/// A tool's common style preset: one meaning per tool that offers it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Preset {
    Line,
    Arrow,
    Double,
    Dashed,
    DashedArrow,
    Outline,
    Filled,
    DashedRect,
    Solid,
    Soft,
    Brush,
    Block,
    Pixel,
    Blur,
    Small,
    Medium,
    Large,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Sample,
    Local,
    Capture,
}

/// One annotation, kept in image pixel space so zoom, pan, and rotation never rewrite it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub tool: Tool,
    pub color: String,
    pub width: f32,
    pub points: Vec<Pt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset: Option<Preset>,
}

/// Pixel-level redaction request passed directly to `core::image_fx` without PNG/base64 round-trips.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MosaicKind {
    Pixel,
    Blur,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MosaicRegion {
    pub id: String,
    pub rect: Rect,
    pub kind: MosaicKind,
    pub strength: u32,
}

/// One recognized OCR line in image pixel coordinates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OcrStatus {
    #[default]
    Idle,
    Loading,
    Ready,
    Error,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrState {
    pub status: OcrStatus,
    pub progress: f32,
    pub status_text: String,
    pub text: String,
    pub lines: Vec<OcrLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roi: Option<Rect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryItem {
    pub id: String,
    pub name: String,
    pub source: Source,
    /// Local file path or internal capture key (replaces `file:`/`blob:`/`asset:` URLs).
    pub src: String,
    pub width: u32,
    pub height: u32,
    /// 0, 90, 180, or 270 degrees clockwise.
    pub rotation: u16,
    pub annotations: Vec<Annotation>,
    pub ocr: OcrState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_folder_path: Option<String>,
    #[serde(default)]
    pub auto_loaded: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(default)]
    pub cropped: bool,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedImage {
    pub name: String,
    pub src: String,
    pub width: u32,
    pub height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_folder_path: Option<String>,
    #[serde(default)]
    pub auto_loaded: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub annotations: Vec<Annotation>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFolder {
    pub path: String,
    pub name: String,
    pub pinned: bool,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedImageRecord {
    pub path: String,
    #[serde(default)]
    pub capture: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// One visible desktop window rect in captured screen pixel coordinates (top-most first).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedWindow {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub title: String,
    pub app_name: String,
}

impl DetectedWindow {
    pub const fn rect(&self) -> Rect {
        Rect::new(self.x, self.y, self.width, self.height)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSession {
    pub id: u64,
    pub width: u32,
    pub height: u32,
    pub windows: Vec<DetectedWindow>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn annotation_serde_matches_ts_camel_case() {
        let ann = Annotation {
            id: "a1".to_string(),
            tool: Tool::Arrow,
            color: "#ff3b30".to_string(),
            width: 3.0,
            points: vec![Pt::new(10.0, 20.0), Pt::new(100.0, 80.0)],
            text: None,
            step: None,
            preset: Some(Preset::DashedArrow),
        };
        let json = serde_json::to_string(&ann).expect("serialize annotation");
        assert!(json.contains("\"tool\":\"arrow\""));
        assert!(json.contains("\"preset\":\"dashedArrow\""));
        let decoded: Annotation = serde_json::from_str(&json).expect("deserialize annotation");
        assert_eq!(decoded, ann);
    }
}
