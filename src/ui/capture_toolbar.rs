//! Floating GPUI Kit toolbar anchored to the active capture selection.

use crate::model::Tool;
use gpui_kit::base::Disableable;
use gpui_kit::component::Sizable;
use gpui_kit::component::button::{Button, ButtonVariants};
use gpui_kit::*;

#[derive(Clone, Copy)]
pub struct ToolbarColors {
    pub background: Hsla,
    pub border: Hsla,
    pub foreground: Hsla,
    pub accent: Hsla,
}

#[derive(Clone)]
pub enum ToolbarAction {
    SelectTool(Tool),
    SelectColor(String),
    SelectWidth(f32),
    Undo,
    Redo,
    Ocr,
    Save,
    CopySelection,
    Close,
}

const SWATCHES: &[(&str, Hsla)] = &[
    ("#ff3b30", Hsla { h: 0.01, s: 0.95, l: 0.58, a: 1.0 }),
    ("#ff9500", Hsla { h: 0.10, s: 0.98, l: 0.50, a: 1.0 }),
    ("#ffcc00", Hsla { h: 0.13, s: 0.98, l: 0.50, a: 1.0 }),
    ("#34c759", Hsla { h: 0.37, s: 0.65, l: 0.49, a: 1.0 }),
    ("#007aff", Hsla { h: 0.59, s: 0.98, l: 0.50, a: 1.0 }),
    ("#ffffff", Hsla { h: 0.0, s: 0.0, l: 0.98, a: 1.0 }),
];

pub fn render_capture_toolbar(
    active_tool: Tool,
    active_color: &str,
    stroke_width: f32,
    can_undo: bool,
    can_redo: bool,
    ocr_busy: bool,
    x: f32,
    y: f32,
    colors: ToolbarColors,
    on_action: impl Fn(ToolbarAction, &mut Window, &mut App) + Clone + 'static,
) -> impl IntoElement {
    let tools = [
        (Tool::Arrow, "箭头"),
        (Tool::Rect, "矩形"),
        (Tool::Ellipse, "椭圆"),
        (Tool::Pen, "画笔"),
        (Tool::Highlight, "荧光"),
        (Tool::Mosaic, "马赛克"),
        (Tool::Step, "序号"),
    ];

    let mut row = div()
        .absolute()
        .left(px(x))
        .top(px(y))
        .flex()
        .flex_row()
        .items_center()
        .gap_1()
        .px_2()
        .py_1()
        .rounded_md()
        .bg(colors.background)
        .border_1()
        .border_color(colors.border)
        .shadow_lg()
        // The overlay root listens for mouse-down to start a selection or a
        // draft; a press on the toolbar must not bubble there, or the toolbar
        // freezes/hides before the button's click fires.
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation());

    for (tool, label) in tools {
        let cb = on_action.clone();
        let btn = Button::new(SharedString::from(format!("tool-{label}")))
            .label(label)
            .small()
            .on_click(move |_, window, cx| cb(ToolbarAction::SelectTool(tool), window, cx));
        let btn = if tool == active_tool {
            btn.primary()
        } else {
            btn.ghost()
        };
        row = row.child(btn);
    }

    // Color swatches
    let mut palette = div().flex().flex_row().items_center().gap_1().px_1();
    for &(hex, swatch) in SWATCHES {
        let cb = on_action.clone();
        let hex_owned = hex.to_owned();
        let selected = active_color.eq_ignore_ascii_case(hex);
        palette = palette.child(
            div()
                .id(SharedString::from(format!("swatch-{hex}")))
                .w(px(16.0))
                .h(px(16.0))
                .rounded_full()
                .bg(swatch)
                .border_2()
                .border_color(if selected {
                    colors.foreground
                } else {
                    let mut border = colors.foreground;
                    border.a *= 0.3;
                    border
                })
                .cursor_pointer()
                .on_mouse_down(MouseButton::Left, move |_, window, cx| {
                    cx.stop_propagation();
                    cb(ToolbarAction::SelectColor(hex_owned.clone()), window, cx);
                }),
        );
    }
    row = row.child(palette);

    // Stroke widths
    for (w, label) in [(2.0_f32, "细"), (4.0_f32, "中"), (7.0_f32, "粗")] {
        let cb = on_action.clone();
        let btn = Button::new(SharedString::from(format!("width-{label}")))
            .label(label)
            .small()
            .on_click(move |_, window, cx| cb(ToolbarAction::SelectWidth(w), window, cx));
        let btn = if (stroke_width - w).abs() < 0.6 {
            btn.primary()
        } else {
            btn.ghost()
        };
        row = row.child(btn);
    }

    let cb_undo = on_action.clone();
    let cb_redo = on_action.clone();
    let cb_ocr = on_action.clone();
    let cb_save = on_action.clone();
    let cb_copy = on_action.clone();
    let cb_close = on_action;

    row.child(
        Button::new("capture-undo")
            .label("撤销")
            .small()
            .ghost()
            .disabled(!can_undo)
            .on_click(move |_, window, cx| cb_undo(ToolbarAction::Undo, window, cx)),
    )
    .child(
        Button::new("capture-redo")
            .label("重做")
            .small()
            .ghost()
            .disabled(!can_redo)
            .on_click(move |_, window, cx| cb_redo(ToolbarAction::Redo, window, cx)),
    )
    .child(
        Button::new("capture-ocr")
            .label(if ocr_busy { "识别中..." } else { "OCR" })
            .small()
            .ghost()
            .disabled(ocr_busy)
            .on_click(move |_, window, cx| cb_ocr(ToolbarAction::Ocr, window, cx)),
    )
    .child(
        Button::new("capture-save")
            .label("保存")
            .small()
            .ghost()
            .on_click(move |_, window, cx| cb_save(ToolbarAction::Save, window, cx)),
    )
    .child(
        Button::new("capture-copy")
            .label("复制")
            .small()
            .primary()
            .on_click(move |_, window, cx| cb_copy(ToolbarAction::CopySelection, window, cx)),
    )
    .child(
        Button::new("capture-close")
            .label("取消")
            .small()
            .ghost()
            .on_click(move |_, window, cx| cb_close(ToolbarAction::Close, window, cx)),
    )
}
