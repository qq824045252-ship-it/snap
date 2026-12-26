//! Pure-Rust GPUI fullscreen capture overlay (Wayland LayerShell on Linux,
//! borderless topmost fullscreen window on Windows).

use crate::core::capture::{self, Frame};
use crate::core::geometry::clamp_rect;
use crate::core::{clipboard, image_fx, ocr, render_export};
use crate::model::{Annotation, MosaicKind, MosaicRegion, OcrLine, Preset, Pt, Rect, Tool};
use gpui_kit::component::{ActiveTheme, Sizable};
use gpui_kit::component::button::{Button, ButtonVariants};
use crate::state::CaptureOverlayState;
use crate::ui::canvas::{paint_annotation, paint_scrim_and_selection, parse_hex_color, rgba_to_render_image};
use crate::ui::capture_toolbar::{ToolbarAction, ToolbarColors, render_capture_toolbar};
use gpui_kit::base::ElementExt;
use gpui_kit::*;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// Set while a save dialog is open after the overlay window closed: the app
/// must stay alive until the dialog returns and the file is written.
static PENDING_SAVE: AtomicBool = AtomicBool::new(false);

/// Whether a save dialog is still pending (main.rs keeps the app alive).
pub fn pending_save() -> bool {
    PENDING_SAVE.load(Ordering::SeqCst)
}

fn set_pending_save(value: bool) {
    PENDING_SAVE.store(value, Ordering::SeqCst);
}

/// One of the 8 selection resize handles.
#[derive(Clone, Copy, PartialEq, Eq)]
enum ResizeHandle {
    N,
    S,
    E,
    W,
    NE,
    NW,
    SE,
    SW,
}

pub struct CaptureOverlayView {
    frame: Arc<Frame>,
    backdrop: Arc<RenderImage>,
    state: CaptureOverlayState,
    active_tool: Tool,
    active_color: String,
    stroke_width: f32,
    next_ann_id: u64,
    canvas_bounds: Option<Bounds<Pixels>>,
    fx_patches: HashMap<String, (Rect, Arc<RenderImage>)>,
    ocr_lines: Vec<OcrLine>,
    ocr_busy: bool,
    ocr_message: Option<String>,
    /// Active selection resize: which handle and the rect it started from.
    resize: Option<(ResizeHandle, Rect)>,
    focus_handle: FocusHandle,
    _key_intercept: Subscription,
}

impl CaptureOverlayView {
    pub fn new(frame: Arc<Frame>, cx: &mut Context<Self>) -> Self {
        let backdrop = rgba_to_render_image(&frame.rgba);
        let state = CaptureOverlayState::new(frame.session());
        let weak = cx.entity().downgrade();
        let key_intercept = cx.intercept_keystrokes(move |event, window, cx| {
            if event.keystroke.key.as_str() == "escape" {
                if weak
                    .update(cx, |this, cx| this.close_overlay(window, cx))
                    .is_err()
                {
                    capture::release();
                    window.remove_window();
                }
            }
        });
        Self {
            frame,
            backdrop,
            state,
            active_tool: Tool::Arrow,
            active_color: "#ff3b30".to_owned(),
            stroke_width: 4.0,
            next_ann_id: 1,
            canvas_bounds: None,
            fx_patches: HashMap::new(),
            ocr_lines: Vec::new(),
            ocr_busy: false,
            ocr_message: None,
            resize: None,
            focus_handle: cx.focus_handle(),
            _key_intercept: key_intercept,
        }
    }

    fn scales(&self) -> (f32, f32) {
        let Some(bounds) = self.canvas_bounds else {
            return (1.0, 1.0);
        };
        let bw = f32::from(bounds.size.width).max(1.0);
        let bh = f32::from(bounds.size.height).max(1.0);
        (bw / self.frame.width.max(1) as f32, bh / self.frame.height.max(1) as f32)
    }

    fn to_image_point(&self, pos: Point<Pixels>) -> Pt {
        let Some(bounds) = self.canvas_bounds else {
            return Pt::new(f32::from(pos.x), f32::from(pos.y));
        };
        let (sx, sy) = self.scales();
        let lx = f32::from(pos.x - bounds.origin.x);
        let ly = f32::from(pos.y - bounds.origin.y);
        Pt::new((lx / sx).clamp(0.0, self.frame.width as f32), (ly / sy).clamp(0.0, self.frame.height as f32))
    }

    /// The 8 handle positions of `sel` in image coordinates.
    fn handle_positions(sel: Rect) -> [(ResizeHandle, Pt); 8] {
        let cx = sel.x + sel.width * 0.5;
        let cy = sel.y + sel.height * 0.5;
        let right = sel.x + sel.width;
        let bottom = sel.y + sel.height;
        [
            (ResizeHandle::NW, Pt::new(sel.x, sel.y)),
            (ResizeHandle::N, Pt::new(cx, sel.y)),
            (ResizeHandle::NE, Pt::new(right, sel.y)),
            (ResizeHandle::E, Pt::new(right, cy)),
            (ResizeHandle::SE, Pt::new(right, bottom)),
            (ResizeHandle::S, Pt::new(cx, bottom)),
            (ResizeHandle::SW, Pt::new(sel.x, bottom)),
            (ResizeHandle::W, Pt::new(sel.x, cy)),
        ]
    }

    /// Which resize handle (if any) is under `pt`; tolerance is 8 logical px.
    fn hit_resize_handle(&self, sel: Rect, pt: Pt) -> Option<ResizeHandle> {
        let (sx, sy) = self.scales();
        let tol_x = 8.0 / sx.max(0.01);
        let tol_y = 8.0 / sy.max(0.01);
        Self::handle_positions(sel).into_iter().find_map(|(handle, pos)| {
            if (pt.x - pos.x).abs() <= tol_x && (pt.y - pos.y).abs() <= tol_y {
                Some(handle)
            } else {
                None
            }
        })
    }

    fn apply_resize(&mut self, handle: ResizeHandle, start: Rect, pt: Pt) {
        let mut left = start.x;
        let mut top = start.y;
        let mut right = start.x + start.width;
        let mut bottom = start.y + start.height;
        match handle {
            ResizeHandle::N => top = pt.y,
            ResizeHandle::S => bottom = pt.y,
            ResizeHandle::E => right = pt.x,
            ResizeHandle::W => left = pt.x,
            ResizeHandle::NE => {
                top = pt.y;
                right = pt.x;
            }
            ResizeHandle::NW => {
                top = pt.y;
                left = pt.x;
            }
            ResizeHandle::SE => {
                bottom = pt.y;
                right = pt.x;
            }
            ResizeHandle::SW => {
                bottom = pt.y;
                left = pt.x;
            }
        }
        let x = left.min(right).clamp(0.0, self.frame.width as f32);
        let y = top.min(bottom).clamp(0.0, self.frame.height as f32);
        let w = (right - left).abs().min(self.frame.width as f32 - x).max(1.0);
        let h = (bottom - top).abs().min(self.frame.height as f32 - y).max(1.0);
        self.state.selection = Some(Rect::new(x, y, w, h));
    }

    fn handle_mouse_down(&mut self, event: &MouseDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let pt = self.to_image_point(event.position);
        if self.state.selection.is_none() {
            self.state.begin_selection(pt);
            cx.notify();
            return;
        }
        // A press on one of the 8 selection handles resizes the selection
        // instead of starting an annotation.
        if let Some(sel) = self.state.selection {
            if let Some(handle) = self.hit_resize_handle(sel, pt) {
                self.resize = Some((handle, sel));
                self.state.toolbar_frozen = true;
                self.ocr_lines.clear();
                self.ocr_message = None;
                cx.notify();
                return;
            }
        }
        let id = format!("ann-{}", self.next_ann_id);
        self.next_ann_id += 1;
        let step = if self.active_tool == Tool::Step {
            Some(self.state.next_step)
        } else {
            None
        };
        let preset = match self.active_tool {
            Tool::Mosaic => Some(Preset::Pixel),
            Tool::Pen => Some(Preset::Solid),
            _ => None,
        };
        self.state.begin_draft(Annotation {
            id,
            tool: self.active_tool,
            color: self.active_color.clone(),
            width: self.stroke_width,
            points: vec![pt],
            text: None,
            step,
            preset,
        });
        cx.notify();
    }

    fn handle_mouse_move(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        let pt = self.to_image_point(event.position);
        if let Some((handle, start)) = self.resize {
            self.apply_resize(handle, start, pt);
            cx.notify();
            return;
        }
        if self.state.drag_origin.is_some() {
            if self.state.update_selection(pt) {
                cx.notify();
            }
            return;
        }
        if self.state.draft.is_some() {
            if self.state.update_draft_point(pt) {
                cx.notify();
            }
            return;
        }
        if self.state.on_hover_move(pt) {
            cx.notify();
        }
    }

    fn handle_mouse_up(&mut self, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.resize.take().is_some() {
            self.state.toolbar_frozen = false;
            cx.notify();
            return;
        }
        if self.state.drag_origin.is_some() {
            self.state.end_selection();
            if let Some(sel) = self.state.selection {
                if sel.width < 4.0 && sel.height < 4.0 {
                    if let Some(idx) = self.state.hovered_window {
                        if let Some(win) = self.state.session.windows.get(idx) {
                            self.state.selection = Some(win.rect());
                        }
                    } else {
                        self.state.selection = None;
                    }
                }
            }
            cx.notify();
            return;
        }

        if let Some(committed) = self.state.commit_draft() {
            if committed.tool == Tool::Mosaic && committed.points.len() >= 2 {
                self.spawn_mosaic_patch(committed, cx);
            }
            cx.notify();
        }
    }

    fn spawn_mosaic_patch(&self, ann: Annotation, cx: &mut Context<Self>) {
        let frame = Arc::clone(&self.frame);
        let region = MosaicRegion {
            id: ann.id.clone(),
            rect: crate::core::geometry::normalize_rect(ann.points[0], ann.points[1]),
            kind: match ann.preset {
                Some(Preset::Blur) => MosaicKind::Blur,
                _ => MosaicKind::Pixel,
            },
            strength: ann.width.round().max(1.0) as u32,
        };
        let ann_id = ann.id;
        cx.spawn(async move |view, cx| {
            let result = cx
                .background_executor()
                .spawn(async move { image_fx::render_region_patch(&frame.rgba, &region) })
                .await;
            if let Ok((rect, rgba)) = result {
                let tex = rgba_to_render_image(&rgba);
                let _ = view.update(cx, |this, cx| {
                    this.fx_patches.insert(ann_id, (rect, tex));
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn active_crop_area(&self) -> Rect {
        let target = self
            .state
            .selection
            .unwrap_or_else(|| Rect::new(0.0, 0.0, self.frame.width as f32, self.frame.height as f32));
        clamp_rect(target, self.frame.width, self.frame.height)
    }

    fn render_cropped_png(&self) -> Result<Vec<u8>, String> {
        let area = self.active_crop_area();
        let mut cropped = capture::crop_rect(&self.frame, area);
        // The overlay draws in logical pixels; the frame is in physical pixels.
        // 1/sx is the display scale (2.0 on a 2x screen), so fixed-size UI marks
        // like the step badge export at the size they were previewed.
        let (sx, _) = self.scales();
        let ui_scale = if sx > 0.0 { 1.0 / sx } else { 1.0 };
        render_export::composite_annotations(&mut cropped, area, &self.state.annotations, ui_scale);
        capture::encode_png(&cropped)
    }

    /// Release GPU sprite-atlas textures for the full-screen backdrop and all
    /// mosaic patches before tearing down the overlay window.
    fn close_overlay(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        cx.drop_image(self.backdrop.clone(), Some(window));
        for (_, (_, tex)) in self.fx_patches.drain() {
            cx.drop_image(tex, Some(window));
        }
        capture::release();
        window.remove_window();
    }

    fn handle_right_click(&mut self, _: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.state.selection.is_some() {
            self.state.selection = None;
            self.state.annotations.clear();
            self.state.undo_stack.clear();
            self.state.redo_stack.clear();
            for (_, (_, tex)) in self.fx_patches.drain() {
                cx.drop_image(tex, Some(window));
            }
            self.ocr_lines.clear();
            self.ocr_message = None;
            cx.notify();
        } else {
            self.close_overlay(window, cx);
        }
    }

    fn copy_and_close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Ok(png) = self.render_cropped_png() {
            let _ = clipboard::write_png_bytes(&png);
        }
        self.close_overlay(window, cx);
    }

    fn save_and_close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Ok(png) = self.render_cropped_png() else {
            return;
        };
        // The overlay is a Layer::Overlay surface above every normal window:
        // a file dialog opened while it is up would sit behind it and never be
        // reachable. Close the overlay first, keep the app alive with
        // PENDING_SAVE, then run the dialog off the UI thread.
        set_pending_save(true);
        self.close_overlay(window, cx);
        cx.spawn(async move |_view, cx| {
            let path = cx
                .background_executor()
                .spawn(async move {
                    rfd::FileDialog::new()
                        .set_file_name("screenshot.png")
                        .add_filter("PNG", &["png"])
                        .save_file()
                })
                .await;
            if let Some(path) = path {
                let _ = std::fs::write(path, png);
            }
            set_pending_save(false);
            let _ = cx.update(|cx| {
                if cx.windows().is_empty() {
                    cx.quit();
                }
            });
        })
        .detach();
    }

    fn run_ocr(&mut self, cx: &mut Context<Self>) {
        if self.ocr_busy {
            return;
        }
        let area = self.active_crop_area();
        let frame = Arc::clone(&self.frame);
        self.ocr_busy = true;
        self.ocr_message = Some("正在离线识别文字...".to_owned());
        cx.notify();

        cx.spawn(async move |view, cx| {
            let result = cx
                .background_executor()
                .spawn(async move { ocr::recognize_region(&frame.rgba, area) })
                .await;
            let _ = view.update(cx, |this, cx| {
                this.ocr_busy = false;
                match result {
                    Ok(lines) => {
                        if lines.is_empty() {
                            this.ocr_lines.clear();
                            this.ocr_message = Some("未识别到文字".to_owned());
                        } else {
                            let text = ocr::join_lines(&lines);
                            let _ = clipboard::write_text(&text);
                            this.ocr_message = Some(format!("已识别 {} 行并复制到剪贴板", lines.len()));
                            this.ocr_lines = lines;
                        }
                    }
                    Err(err) => {
                        this.ocr_lines.clear();
                        this.ocr_message = Some(err);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn handle_toolbar_action(&mut self, action: ToolbarAction, window: &mut Window, cx: &mut Context<Self>) {
        match action {
            ToolbarAction::SelectTool(tool) => {
                self.active_tool = tool;
                cx.notify();
            }
            ToolbarAction::SelectColor(hex) => {
                self.active_color = hex;
                cx.notify();
            }
            ToolbarAction::SelectWidth(w) => {
                self.stroke_width = w;
                cx.notify();
            }
            ToolbarAction::Undo => {
                if self.state.undo() {
                    cx.notify();
                }
            }
            ToolbarAction::Redo => {
                if self.state.redo() {
                    cx.notify();
                }
            }
            ToolbarAction::Ocr => {
                self.run_ocr(cx);
            }
            ToolbarAction::Save => {
                self.save_and_close(window, cx);
            }
            ToolbarAction::CopySelection => {
                self.copy_and_close(window, cx);
            }
            ToolbarAction::Close => {
                self.close_overlay(window, cx);
            }
        }
    }

    fn handle_key_down(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        match event.keystroke.key.as_str() {
            "escape" => self.close_overlay(window, cx),
            "enter" => self.copy_and_close(window, cx),
            "z" if event.keystroke.modifiers.control && event.keystroke.modifiers.shift => {
                if self.state.redo() {
                    cx.notify();
                }
            }
            "z" if event.keystroke.modifiers.control => {
                if self.state.undo() {
                    cx.notify();
                }
            }
            "a" => { self.active_tool = Tool::Arrow; cx.notify(); }
            "r" => { self.active_tool = Tool::Rect; cx.notify(); }
            "e" => { self.active_tool = Tool::Ellipse; cx.notify(); }
            "p" => { self.active_tool = Tool::Pen; cx.notify(); }
            "h" => { self.active_tool = Tool::Highlight; cx.notify(); }
            "m" => { self.active_tool = Tool::Mosaic; cx.notify(); }
            "n" => { self.active_tool = Tool::Step; cx.notify(); }
            "d" => { self.active_tool = Tool::Dot; cx.notify(); }
            "1" => { self.stroke_width = 2.0; cx.notify(); }
            "2" => { self.stroke_width = 4.0; cx.notify(); }
            "3" => { self.stroke_width = 7.0; cx.notify(); }
            "o" => self.run_ocr(cx),
            "s" => self.save_and_close(window, cx),
            _ => {}
        }
    }
}

impl Render for CaptureOverlayView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.focus_handle.is_focused(window) {
            window.activate_window();
            window.focus(&self.focus_handle, cx);
        }

        let (sx, sy) = self.scales();
        let hole = self.state.selection.or_else(|| {
            self.state
                .hovered_window
                .and_then(|idx| self.state.session.windows.get(idx))
                .map(|w| w.rect())
        });
        let is_selection = self.state.selection.is_some();
        let annotations = self.state.annotations.clone();
        let draft = self.state.draft.clone();
        let ocr_lines = self.ocr_lines.clone();
        let view_entity = cx.entity().clone();
        let theme = cx.theme();
        let toolbar_colors = ToolbarColors {
            background: theme.popover,
            border: theme.border,
            foreground: theme.popover_foreground,
            accent: theme.primary,
        };

        let mut root = div()
            .id("capture-overlay-root")
            .track_focus(&self.focus_handle)
            .size_full()
            .relative()
            .cursor_crosshair()
            .on_mouse_down(MouseButton::Left, cx.listener(Self::handle_mouse_down))
            .on_mouse_down(MouseButton::Right, cx.listener(Self::handle_right_click))
            .on_mouse_move(cx.listener(Self::handle_mouse_move))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::handle_mouse_up))
            .on_key_down(cx.listener(Self::handle_key_down))
            .on_prepaint(move |bounds, _window, cx| {
                view_entity.update(cx, |this, _| {
                    this.canvas_bounds = Some(bounds);
                });
            })
            // 1. GPU-resident full-screen backdrop texture (zero copy per frame)
            .child(img(self.backdrop.clone()).absolute().size_full());

        // 2. Precomputed mosaic/blur GPU patch textures
        for ann in &self.state.annotations {
            if ann.tool == Tool::Mosaic {
                if let Some((rect, tex)) = self.fx_patches.get(&ann.id) {
                    root = root.child(
                        img(tex.clone())
                            .absolute()
                            .left(px(rect.x * sx))
                            .top(px(rect.y * sy))
                            .w(px(rect.width * sx))
                            .h(px(rect.height * sy)),
                    );
                }
            }
        }

        // 3. GPU scrim quads + selection handles + vector annotations
        root = root.child(
            canvas(
                move |bounds, _, _| bounds,
                move |_, bounds, window, _| {
                    for ann in &annotations {
                        paint_annotation(ann, bounds.origin, sx, sy, window);
                    }
                    if let Some(d) = &draft {
                        paint_annotation(d, bounds.origin, sx, sy, window);
                    }
                    paint_scrim_and_selection(bounds, hole, is_selection, sx, sy, window);
                    for line in &ocr_lines {
                        let box_bounds = Bounds::new(
                            point(bounds.origin.x + px(line.x * sx), bounds.origin.y + px(line.y * sy)),
                            size(px(line.width * sx), px(line.height * sy)),
                        );
                        window.paint_quad(quad(
                            box_bounds,
                            Corners::all(px(2.0)),
                            hsla(0.58, 0.9, 0.55, 0.18),
                            Edges::all(px(1.0)),
                            hsla(0.58, 0.9, 0.6, 0.85),
                            BorderStyle::Solid,
                        ));
                    }
                },
            )
            .absolute()
            .size_full(),
        );

        // 3b. Step badges: circle + number as GPUI divs, matching the exported
        // 5x7 bitmap badge (canvas.rs no longer paints a bare circle for Step).
        let mut step_badges: Vec<Annotation> = self
            .state
            .annotations
            .iter()
            .filter(|a| a.tool == Tool::Step)
            .cloned()
            .collect();
        if let Some(d) = &self.state.draft {
            if d.tool == Tool::Step {
                step_badges.push(d.clone());
            }
        }
        for ann in step_badges {
            let Some(p) = ann.points.first() else { continue };
            let cx_px = p.x * sx;
            let cy_px = p.y * sy;
            let badge = div()
                .absolute()
                .left(px(cx_px - 13.0))
                .top(px(cy_px - 13.0))
                .w(px(26.0))
                .h(px(26.0))
                .rounded_full()
                .bg(parse_hex_color(&ann.color, 1.0))
                .border_2()
                .border_color(hsla(0.0, 0.0, 1.0, 1.0))
                .flex()
                .items_center()
                .justify_center()
                .text_sm()
                .font_weight(FontWeight::BOLD)
                .text_color(hsla(0.0, 0.0, 1.0, 1.0))
                .child(SharedString::from(ann.step.unwrap_or(1).to_string()));
            root = root.child(badge);
        }

        // 4. Floating toolbar (frozen/hidden while actively drawing)
        if let Some(sel) = self.state.selection {
            if !self.state.toolbar_frozen {
                let win_w = self.canvas_bounds.map(|b| f32::from(b.size.width)).unwrap_or(1600.0);
                let win_h = self.canvas_bounds.map(|b| f32::from(b.size.height)).unwrap_or(1000.0);
                let tx = (sel.x * sx).clamp(8.0, (win_w - 760.0).max(8.0));
                let below = (sel.y + sel.height) * sy + 10.0;
                let ty = if below + 44.0 <= win_h {
                    below
                } else {
                    (sel.y * sy - 46.0).max(8.0)
                };
                let entity_for_tb = cx.entity().clone();
                root = root.child(render_capture_toolbar(
                    self.active_tool,
                    &self.active_color,
                    self.stroke_width,
                    !self.state.undo_stack.is_empty(),
                    !self.state.redo_stack.is_empty(),
                    self.ocr_busy,
                    tx,
                    ty,
                    toolbar_colors,
                    move |action, window, cx| {
                        entity_for_tb.update(cx, |this, cx| {
                            this.handle_toolbar_action(action, window, cx);
                        });
                    },
                ));
            }
        }

        // 5. Compact OCR status / copy banner above selection
        if let Some(msg) = &self.ocr_message {
            let banner_x = hole.map(|h| (h.x * sx).max(8.0)).unwrap_or(16.0);
            let banner_y = hole.map(|h| (h.y * sy - 38.0).max(8.0)).unwrap_or(16.0);
            let has_text = !self.ocr_lines.is_empty();
            let text_to_copy = ocr::join_lines(&self.ocr_lines);
            let banner_entity = cx.entity().clone();
            let mut banner = div()
                .absolute()
                .left(px(banner_x))
                .top(px(banner_y))
                .flex()
                .flex_row()
                .items_center()
                .gap_2()
                .px_3()
                .py_1()
                .rounded_md()
                .bg(toolbar_colors.background)
                .border_1()
                .border_color(toolbar_colors.accent)
                .text_sm()
                .text_color(toolbar_colors.foreground)
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
                .child(msg.clone());
            if has_text {
                banner = banner.child(
                    Button::new("ocr-copy-close")
                        .label("复制文字并关闭")
                        .small()
                        .primary()
                        .on_click(move |_, window, cx| {
                            let _ = clipboard::write_text(&text_to_copy);
                            banner_entity.update(cx, |this, cx| this.close_overlay(window, cx));
                        }),
                );
            }
            root = root.child(banner);
        }

        root
    }
}

/// Capture the active screen and open the GPU overlay window.
pub fn open_capture_overlay(cx: &mut App) {
    let frame = match capture::capture_primary_screen() {
        Ok(frame) => frame,
        Err(err) => {
            eprintln!("nshsnap capture failed: {err}");
            // At startup this runs inside `run`'s launch callback, before the
            // event loop ticks: `App::quit()` only stops a loop that is
            // already running, so without windows the process would linger.
            // Exit directly when nothing else is open.
            if cx.windows().is_empty() {
                std::process::exit(1);
            }
            return;
        }
    };

    #[cfg(target_os = "linux")]
    let options = {
        use gpui_kit::layer_shell::{Anchor, KeyboardInteractivity, Layer, LayerShellOptions};
        WindowOptions {
            kind: WindowKind::LayerShell(LayerShellOptions {
                namespace: "nshsnap-capture".to_owned(),
                layer: Layer::Overlay,
                anchor: Anchor::TOP | Anchor::BOTTOM | Anchor::LEFT | Anchor::RIGHT,
                exclusive_zone: Some(px(-1.0)),
                keyboard_interactivity: KeyboardInteractivity::Exclusive,
                ..Default::default()
            }),
            // Layer-shell: a 0x0 requested size with all four edges anchored
            // lets the compositor hand us the full output size (see
            // WaylandLayerSurfaceState::configured_size: requested 0 -> suggested).
            window_bounds: Some(WindowBounds::Windowed(Bounds::new(
                point(px(0.0), px(0.0)),
                size(px(0.0), px(0.0)),
            ))),
            titlebar: None,
            focus: true,
            show: true,
            ..Default::default()
        }
    };

    #[cfg(target_os = "windows")]
    let options = {
        // Pick the display under the cursor for both the captured frame and the
        // overlay. `Fullscreen` gives a borderless `WS_POPUP` sized to the
        // display's physical bounds, so the backdrop is drawn 1:1 without
        // stretching and no caption/taskbar appears.
        let display_id = capture::cursor_monitor_display_id().map(DisplayId::new);
        let restore_bounds = display_id
            .and_then(|id| cx.find_display(id))
            .map(|display| display.bounds())
            .or_else(|| cx.primary_display().map(|display| display.bounds()))
            .unwrap_or_else(|| {
                Bounds::new(point(px(0.0), px(0.0)), size(px(1920.0), px(1080.0)))
            });
        WindowOptions {
            kind: WindowKind::PopUp,
            window_bounds: Some(WindowBounds::Fullscreen(restore_bounds)),
            titlebar: None,
            focus: true,
            show: true,
            is_movable: false,
            is_resizable: false,
            is_minimizable: false,
            display_id,
            ..Default::default()
        }
    };

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    let options = WindowOptions {
        kind: WindowKind::PopUp,
        titlebar: None,
        focus: true,
        show: true,
        is_movable: false,
        ..Default::default()
    };

    open_window(options, cx, |_, cx| cx.new(|cx| CaptureOverlayView::new(frame, cx)))
        .detach_and_log_err(cx);
}
