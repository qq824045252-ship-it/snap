//! Lightweight pure-Rust GPUI image viewer with folder browsing and offline OCR.

use crate::core::{clipboard, ocr};
use crate::model::OcrLine;
use crate::ui::canvas::rgba_to_render_image;
use crate::ui::capture_overlay::open_capture_overlay;
use gpui_kit::base::Disableable;
use gpui_kit::component::{ActiveTheme, Sizable};
use gpui_kit::component::button::{Button, ButtonVariants};
use gpui_kit::*;
use image::RgbaImage;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif"];

pub struct ViewerView {
    current_path: Option<PathBuf>,
    siblings: Vec<PathBuf>,
    sibling_index: usize,
    rgba: Option<Arc<RgbaImage>>,
    texture: Option<Arc<RenderImage>>,
    img_size: (u32, u32),
    zoom: f32,
    ocr_lines: Vec<OcrLine>,
    ocr_text: String,
    ocr_busy: bool,
    status: String,
    focus_handle: FocusHandle,
}

impl ViewerView {
    pub fn new(initial: Option<PathBuf>, cx: &mut Context<Self>) -> Self {
        let mut view = Self {
            current_path: None,
            siblings: Vec::new(),
            sibling_index: 0,
            rgba: None,
            texture: None,
            img_size: (0, 0),
            zoom: 1.0,
            ocr_lines: Vec::new(),
            ocr_text: String::new(),
            ocr_busy: false,
            status: "点击「打开」选择图片，或点击「截图」开始截屏".to_owned(),
            focus_handle: cx.focus_handle(),
        };
        if let Some(path) = initial {
            view.load_path(path, None, cx);
        }
        view
    }

    fn drop_current_texture(&mut self, window: Option<&mut Window>, cx: &mut Context<Self>) {
        if let Some(old) = self.texture.take() {
            cx.drop_image(old, window);
        }
    }

    fn load_path(&mut self, path: PathBuf, window: Option<&mut Window>, cx: &mut Context<Self>) {
        match image::open(&path) {
            Ok(dyn_img) => {
                self.drop_current_texture(window, cx);
                let rgba = dyn_img.to_rgba8();
                let dims = rgba.dimensions();
                let tex = rgba_to_render_image(&rgba);
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("image")
                    .to_owned();
                self.siblings = scan_sibling_images(&path);
                self.sibling_index = self
                    .siblings
                    .iter()
                    .position(|p| p == &path)
                    .unwrap_or(0);
                self.current_path = Some(path);
                self.rgba = Some(Arc::new(rgba));
                self.texture = Some(tex);
                self.img_size = dims;
                self.zoom = 1.0;
                self.ocr_lines.clear();
                self.ocr_text.clear();
                self.status = format!("{name} ({}×{})", dims.0, dims.1);
            }
            Err(err) => {
                self.status = format!("无法打开图片：{err}");
            }
        }
    }

    fn open_file_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(path) = rfd::FileDialog::new()
            .add_filter("Images", IMAGE_EXTS)
            .pick_file()
        {
            self.load_path(path, Some(window), cx);
            cx.notify();
        }
    }

    fn step_sibling(&mut self, delta: isize, window: &mut Window, cx: &mut Context<Self>) {
        if self.siblings.len() < 2 {
            return;
        }
        let len = self.siblings.len() as isize;
        let next = (self.sibling_index as isize + delta).rem_euclid(len) as usize;
        let path = self.siblings[next].clone();
        self.load_path(path, Some(window), cx);
        cx.notify();
    }

    fn run_ocr(&mut self, cx: &mut Context<Self>) {
        let Some(rgba) = self.rgba.clone() else {
            return;
        };
        if self.ocr_busy {
            return;
        }
        self.ocr_busy = true;
        self.status = "正在离线 OCR 识别...".to_owned();
        cx.notify();

        cx.spawn(async move |view, cx| {
            let res = cx
                .background_executor()
                .spawn(async move { ocr::recognize_image(&rgba) })
                .await;
            let _ = view.update(cx, |this, cx| {
                this.ocr_busy = false;
                match res {
                    Ok(lines) => {
                        this.ocr_text = ocr::join_lines(&lines);
                        this.status = if lines.is_empty() {
                            "未识别到文字".to_owned()
                        } else {
                            format!("OCR 完成：识别到 {} 行", lines.len())
                        };
                        this.ocr_lines = lines;
                    }
                    Err(err) => {
                        this.status = err;
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn handle_key_down(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        match event.keystroke.key.as_str() {
            "left" => self.step_sibling(-1, window, cx),
            "right" => self.step_sibling(1, window, cx),
            "=" | "+" => {
                self.zoom = (self.zoom * 1.2).min(8.0);
                cx.notify();
            }
            "-" => {
                self.zoom = (self.zoom / 1.2).max(0.2);
                cx.notify();
            }
            "0" => {
                self.zoom = 1.0;
                cx.notify();
            }
            "o" => self.run_ocr(cx),
            "escape" => { self.drop_current_texture(Some(window), cx); window.remove_window(); },
            _ => {}
        }
    }
}

impl Render for ViewerView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.focus_handle.is_focused(window) {
            window.focus(&self.focus_handle, cx);
        }

        let has_image = self.texture.is_some();
        let has_siblings = self.siblings.len() > 1;
        let has_ocr = !self.ocr_text.is_empty();
        let ocr_copy_text = self.ocr_text.clone();
        let (background, panel, border, foreground, muted_foreground) = {
            let theme = cx.theme();
            (
                theme.background,
                theme.secondary,
                theme.border,
                theme.foreground,
                theme.muted_foreground,
            )
        };

        let topbar = div()
            .flex()
            .flex_row()
            .items_center()
            .justify_between()
            .px_3()
            .py_2()
            .bg(panel)
            .border_b_1()
            .border_color(border)
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2()
                    .child(
                        Button::new("viewer-open")
                            .label("打开")
                            .small()
                            .primary()
                            .on_click(cx.listener(|this, _, window, cx| this.open_file_dialog(window, cx))),
                    )
                    .child(
                        Button::new("viewer-prev")
                            .label("上一张")
                            .small()
                            .ghost()
                            .disabled(!has_siblings)
                            .on_click(cx.listener(|this, _, window, cx| this.step_sibling(-1, window, cx))),
                    )
                    .child(
                        Button::new("viewer-next")
                            .label("下一张")
                            .small()
                            .ghost()
                            .disabled(!has_siblings)
                            .on_click(cx.listener(|this, _, window, cx| this.step_sibling(1, window, cx))),
                    )
                    .child(
                        Button::new("viewer-capture")
                            .label("截图")
                            .small()
                            .ghost()
                            .on_click(|_, _, cx| open_capture_overlay(cx)),
                    )
                    .child(
                        Button::new("viewer-ocr")
                            .label(if self.ocr_busy { "识别中..." } else { "OCR" })
                            .small()
                            .ghost()
                            .disabled(!has_image || self.ocr_busy)
                            .on_click(cx.listener(|this, _, _, cx| this.run_ocr(cx))),
                    )
                    .child(
                        Button::new("viewer-copy-ocr")
                            .label("复制文字")
                            .small()
                            .ghost()
                            .disabled(!has_ocr)
                            .on_click(move |_, _, _| {
                                let _ = clipboard::write_text(&ocr_copy_text);
                            }),
                    ),
            )
            .child(
                div()
                    .text_sm()
                    .text_color(foreground)
                    .child(self.status.clone()),
            );

        let stage = if let Some(tex) = &self.texture {
            let w = (self.img_size.0 as f32 * self.zoom).max(32.0);
            let h = (self.img_size.1 as f32 * self.zoom).max(32.0);
            div()
                .flex_1()
                .size_full()
                .flex()
                .items_center()
                .justify_center()
                .overflow_hidden()
                .child(img(tex.clone()).w(px(w)).h(px(h)).object_fit(ObjectFit::Contain))
        } else {
            div()
                .flex_1()
                .size_full()
                .flex()
                .items_center()
                .justify_center()
                .text_color(muted_foreground)
                .child("打开一张图片，或点击左上角「截图」")
        };

        let mut root = div()
            .id("viewer-root")
            .track_focus(&self.focus_handle)
            .on_key_down(cx.listener(Self::handle_key_down))
            .size_full()
            .flex()
            .flex_col()
            .bg(background)
            .child(topbar)
            .child(stage);

        if has_ocr {
            root = root.child(
                div()
                    .max_h(px(180.0))
                    .px_3()
                    .py_2()
                    .bg(panel)
                    .border_t_1()
                    .border_color(border)
                    .text_sm()
                    .text_color(foreground)
                    .child(self.ocr_text.clone()),
            );
        }

        root
    }
}

fn scan_sibling_images(path: &Path) -> Vec<PathBuf> {
    let Some(dir) = path.parent() else {
        return vec![path.to_path_buf()];
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return vec![path.to_path_buf()];
    };
    let mut list: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| IMAGE_EXTS.contains(&e.to_ascii_lowercase().as_str()))
                    .unwrap_or(false)
        })
        .collect();
    list.sort();
    list
}

/// Open the GPU image viewer window.
pub fn open_viewer_window(initial: Option<PathBuf>, cx: &mut App) {
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
            None,
            size(px(1080.0), px(720.0)),
            cx,
        ))),
        titlebar: Some(TitlebarOptions {
            title: Some("nshsnap".into()),
            ..Default::default()
        }),
        app_id: Some("nshsnap".to_owned()),
        focus: true,
        show: true,
        ..Default::default()
    };
    open_window(options, cx, |_, cx| cx.new(|cx| ViewerView::new(initial, cx)))
        .detach_and_log_err(cx);
}
