//! Pure-Rust GPUI fullscreen capture overlay (Wayland LayerShell on Linux,
//! borderless topmost fullscreen window on Windows).

use crate::core::capture::{self, Frame};
use crate::core::geometry::{clamp_rect, mosaic_regions};
use crate::core::{clipboard, image_fx};
use crate::model::{Annotation, MosaicKind, MosaicRegion, Preset, Pt, Rect, Tool};
use crate::state::CaptureOverlayState;
use crate::ui::canvas::{paint_annotation, paint_scrim_and_selection, rgba_to_render_image};
use crate::ui::capture_toolbar::{ToolbarAction, render_capture_toolbar};
use gpui_kit::base::ElementExt;
use gpui_kit::*;
use std::collections::HashMap;
use std::sync::Arc;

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
    focus_handle: FocusHandle,
}

impl CaptureOverlayView {
    pub fn new(frame: Arc<Frame>, cx: &mut Context<Self>) -> Self {
        let backdrop = rgba_to_render_image(&frame.rgba);
        let state = CaptureOverlayState::new(frame.session());
        Self {
            frame,
            backdrop,
            state,
            active_tool: Tool::Arrow,
            active_color: "#ff3b30".to_owned(),
            stroke_width: 3.0,
            next_ann_id: 1,
            canvas_bounds: None,
            fx_patches: HashMap::new(),
            focus_handle: cx.focus_handle(),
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

    fn handle_mouse_down(&mut self, event: &MouseDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let pt = self.to_image_point(event.position);
        if self.state.selection.is_none() {
            self.state.begin_selection(pt);
            cx.notify();
            return;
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

    fn copy_and_close(&mut self, window: &mut Window) {
        let target = self
            .state
            .selection
            .unwrap_or_else(|| Rect::new(0.0, 0.0, self.frame.width as f32, self.frame.height as f32));
        let area = clamp_rect(target, self.frame.width, self.frame.height);
        let mut cropped = capture::crop_rect(&self.frame, area);

        // Apply pixel mosaics in crop-local coordinates
        let mut regions = mosaic_regions(&self.state.annotations);
        for r in &mut regions {
            r.rect.x -= area.x;
            r.rect.y -= area.y;
        }
        image_fx::apply_regions(&mut cropped, &regions);

        if let Ok(png) = capture::encode_png(&cropped) {
            let _ = clipboard::write_png_bytes(&png);
        }
        capture::release();
        window.remove_window();
    }

    fn handle_toolbar_action(&mut self, action: ToolbarAction, window: &mut Window, cx: &mut Context<Self>) {
        match action {
            ToolbarAction::SelectTool(tool) => {
                self.active_tool = tool;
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
            ToolbarAction::CopySelection => {
                self.copy_and_close(window);
            }
            ToolbarAction::Close => {
                capture::release();
                window.remove_window();
            }
        }
    }

    fn handle_key_down(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        match event.keystroke.key.as_str() {
            "escape" => {
                capture::release();
                window.remove_window();
            }
            "enter" => self.copy_and_close(window),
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
            _ => {}
        }
    }
}

impl Render for CaptureOverlayView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.focus_handle.is_focused(window) {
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
        let view_entity = cx.entity().clone();

        let mut root = div()
            .id("capture-overlay-root")
            .track_focus(&self.focus_handle)
            .size_full()
            .relative()
            .cursor_crosshair()
            .on_mouse_down(MouseButton::Left, cx.listener(Self::handle_mouse_down))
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
                },
            )
            .absolute()
            .size_full(),
        );

        // 4. Floating toolbar (frozen/hidden while actively dragging or drawing)
        if let Some(sel) = self.state.selection {
            if !self.state.toolbar_frozen {
                let tx = (sel.x * sx).max(8.0);
                let ty = ((sel.y + sel.height) * sy + 10.0).max(8.0);
                let entity_for_tb = cx.entity().clone();
                root = root.child(render_capture_toolbar(
                    self.active_tool,
                    !self.state.undo_stack.is_empty(),
                    !self.state.redo_stack.is_empty(),
                    tx,
                    ty,
                    move |action, window, cx| {
                        entity_for_tb.update(cx, |this, cx| {
                            this.handle_toolbar_action(action, window, cx);
                        });
                    },
                ));
            }
        }

        root
    }
}

/// Capture the primary screen and open the GPU overlay window.
pub fn open_capture_overlay(cx: &mut App) {
    let frame = match capture::capture_primary_screen() {
        Ok(frame) => frame,
        Err(err) => {
            eprintln!("nshsnap capture failed: {err}");
            cx.quit();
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

    #[cfg(not(target_os = "linux"))]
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
