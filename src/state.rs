use std::collections::HashMap;

use crate::core::geometry::{
    DEFAULT_FREEHAND_MIN_DIST_SQ, find_window_at, normalize_rect, push_freehand_point,
};
use crate::model::{
    Annotation, CaptureSession, GalleryItem, ImportedFolder, OcrState, Preset, Pt, Rect, Tool,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ViewMode {
    #[default]
    Viewer,
    Annotate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum GalleryFilter {
    #[default]
    All,
    Capture,
    Folders,
}

/// Hot-path state for the fullscreen capture overlay.
/// Enforces hover index deduplication, in-place freehand point accumulation,
/// and frozen toolbar anchor positioning during active drags.
#[derive(Debug, Clone)]
pub struct CaptureOverlayState {
    pub session: CaptureSession,
    pub hovered_window: Option<usize>,
    pub selection: Option<Rect>,
    pub drag_origin: Option<Pt>,
    pub annotations: Vec<Annotation>,
    pub draft: Option<Annotation>,
    pub undo_stack: Vec<Vec<Annotation>>,
    pub redo_stack: Vec<Vec<Annotation>>,
    pub toolbar_frozen: bool,
    pub next_step: u32,
}

impl CaptureOverlayState {
    pub fn new(session: CaptureSession) -> Self {
        Self {
            session,
            hovered_window: None,
            selection: None,
            drag_origin: None,
            annotations: Vec::new(),
            draft: None,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            toolbar_frozen: false,
            next_step: 1,
        }
    }

    /// Update hovered window index. Returns `true` ONLY when the hovered target changed,
    /// eliminating per-pointer-move redraws while hovering over the same window or empty area.
    pub fn on_hover_move(&mut self, pt: Pt) -> bool {
        if self.drag_origin.is_some() || self.selection.is_some() {
            return false;
        }
        let next = find_window_at(&self.session.windows, pt);
        if next == self.hovered_window {
            return false;
        }
        self.hovered_window = next;
        true
    }

    pub fn begin_selection(&mut self, start: Pt) {
        self.drag_origin = Some(start);
        self.selection = Some(Rect::new(start.x, start.y, 0.0, 0.0));
        self.toolbar_frozen = true;
    }

    pub fn update_selection(&mut self, current: Pt) -> bool {
        let Some(origin) = self.drag_origin else {
            return false;
        };
        let next = normalize_rect(origin, current);
        if self.selection == Some(next) {
            return false;
        }
        self.selection = Some(next);
        true
    }

    pub fn end_selection(&mut self) {
        self.drag_origin = None;
        self.toolbar_frozen = false;
    }

    pub fn begin_draft(&mut self, annotation: Annotation) {
        self.draft = Some(annotation);
        self.toolbar_frozen = true;
    }

    /// Update the active draft in place. Freehand tools (`Pen` / `Highlight`) append
    /// in place with 2.5px minimum spacing; shape tools update the second endpoint.
    pub fn update_draft_point(&mut self, pt: Pt) -> bool {
        let Some(draft) = self.draft.as_mut() else {
            return false;
        };
        match draft.tool {
            Tool::Pen | Tool::Highlight => {
                push_freehand_point(&mut draft.points, pt, DEFAULT_FREEHAND_MIN_DIST_SQ)
            }
            _ => {
                if draft.points.len() < 2 {
                    draft.points.push(pt);
                    true
                } else if draft.points[1] != pt {
                    draft.points[1] = pt;
                    true
                } else {
                    false
                }
            }
        }
    }

    pub fn commit_draft(&mut self) -> Option<Annotation> {
        self.toolbar_frozen = false;
        let finished = self.draft.take()?;
        // A plain click (or a sub-2px drag) with a two-point tool is not a
        // mark: drop it instead of pushing an empty step onto the undo stack.
        if is_degenerate(&finished) {
            return None;
        }
        self.undo_stack.push(self.annotations.clone());
        self.redo_stack.clear();
        if finished.tool == Tool::Step {
            self.next_step += 1;
        }
        self.annotations.push(finished.clone());
        Some(finished)
    }

    pub fn undo(&mut self) -> bool {
        let Some(prev) = self.undo_stack.pop() else {
            return false;
        };
        self.redo_stack.push(std::mem::replace(&mut self.annotations, prev));
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(next) = self.redo_stack.pop() else {
            return false;
        };
        self.undo_stack.push(std::mem::replace(&mut self.annotations, next));
        true
    }
}

/// Whether a two-point draft is too small to be a real mark.
fn is_degenerate(ann: &Annotation) -> bool {
    match ann.tool {
        Tool::Arrow | Tool::Mosaic => {
            let Some(first) = ann.points.first() else {
                return true;
            };
            let Some(last) = ann.points.last() else {
                return true;
            };
            (last.x - first.x).hypot(last.y - first.y) < 2.0
        }
        Tool::Rect | Tool::Ellipse => {
            let Some(first) = ann.points.first() else {
                return true;
            };
            let Some(last) = ann.points.last() else {
                return true;
            };
            (last.x - first.x).abs() < 2.0 && (last.y - first.y).abs() < 2.0
        }
        _ => false,
    }
}

/// Top-level viewer/editor application state (port of `src/state.ts`).
#[derive(Debug, Clone)]
pub struct AppState {
    pub items: Vec<GalleryItem>,
    pub folders: Vec<ImportedFolder>,
    pub active_id: Option<String>,
    pub view: ViewMode,
    pub gallery_collapsed: bool,
    pub gallery_filter: GalleryFilter,
    pub tool: Tool,
    pub tool_presets: HashMap<Tool, Preset>,
    pub color: String,
    pub stroke_width: f32,
    pub zoom: f32,
    pub pan: Pt,
    pub crop_mode: bool,
    pub crop_rect: Option<Rect>,
    pub ocr_mode: bool,
    pub capture: Option<CaptureOverlayState>,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    pub fn new() -> Self {
        Self {
            items: Vec::new(),
            folders: Vec::new(),
            active_id: None,
            view: ViewMode::Viewer,
            gallery_collapsed: false,
            gallery_filter: GalleryFilter::All,
            tool: Tool::Arrow,
            tool_presets: HashMap::new(),
            color: "#ff3b30".to_string(),
            stroke_width: 3.0,
            zoom: 1.0,
            pan: Pt::new(0.0, 0.0),
            crop_mode: false,
            crop_rect: None,
            ocr_mode: false,
            capture: None,
        }
    }

    pub fn active_item(&self) -> Option<&GalleryItem> {
        let id = self.active_id.as_deref()?;
        self.items.iter().find(|item| item.id == id)
    }

    pub fn active_item_mut(&mut self) -> Option<&mut GalleryItem> {
        let id = self.active_id.as_deref()?;
        self.items.iter_mut().find(|item| item.id == id)
    }

    pub fn set_active_ocr(&mut self, ocr: OcrState) {
        if let Some(item) = self.active_item_mut() {
            item.ocr = ocr;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::DetectedWindow;

    fn sample_session() -> CaptureSession {
        CaptureSession {
            id: 1,
            width: 3200,
            height: 2000,
            windows: vec![DetectedWindow {
                x: 100.0,
                y: 100.0,
                width: 800.0,
                height: 600.0,
                title: "Editor".into(),
                app_name: "zed".into(),
            }],
        }
    }

    #[test]
    fn hover_move_dedupes_same_window_and_empty_space() {
        let mut overlay = CaptureOverlayState::new(sample_session());
        assert!(!overlay.on_hover_move(Pt::new(10.0, 10.0)));
        assert!(overlay.on_hover_move(Pt::new(200.0, 200.0)));
        assert_eq!(overlay.hovered_window, Some(0));
        // Moving inside the same window must NOT trigger a redraw.
        assert!(!overlay.on_hover_move(Pt::new(250.0, 260.0)));
        // Leaving to empty space triggers once, then stays quiet.
        assert!(overlay.on_hover_move(Pt::new(5.0, 5.0)));
        assert!(!overlay.on_hover_move(Pt::new(6.0, 6.0)));
    }

    #[test]
    fn draft_freehand_freezes_toolbar_and_supports_undo_redo() {
        let mut overlay = CaptureOverlayState::new(sample_session());
        overlay.begin_draft(Annotation {
            id: "stroke-1".into(),
            tool: Tool::Pen,
            color: "#ff3b30".into(),
            width: 3.0,
            points: vec![Pt::new(50.0, 50.0)],
            text: None,
            step: None,
            preset: Some(Preset::Solid),
        });
        assert!(overlay.toolbar_frozen);
        assert!(!overlay.update_draft_point(Pt::new(51.0, 51.0)));
        assert!(overlay.update_draft_point(Pt::new(60.0, 50.0)));

        let committed = overlay.commit_draft().expect("commit draft");
        assert!(!overlay.toolbar_frozen);
        assert_eq!(committed.points.len(), 2);
        assert_eq!(overlay.annotations.len(), 1);

        assert!(overlay.undo());
        assert!(overlay.annotations.is_empty());
        assert!(overlay.redo());
        assert_eq!(overlay.annotations.len(), 1);
    }

    #[test]
    fn degenerate_click_does_not_pollute_undo_stack() {
        let mut overlay = CaptureOverlayState::new(sample_session());
        overlay.begin_draft(Annotation {
            id: "click-1".into(),
            tool: Tool::Arrow,
            color: "#ff3b30".into(),
            width: 4.0,
            points: vec![Pt::new(50.0, 50.0), Pt::new(50.5, 50.5)],
            text: None,
            step: None,
            preset: None,
        });
        assert!(overlay.commit_draft().is_none());
        assert!(overlay.annotations.is_empty());
        assert!(overlay.undo_stack.is_empty());
        assert!(!overlay.toolbar_frozen);
    }
}
