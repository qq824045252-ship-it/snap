//! Floating GPUI Kit toolbar anchored to the active capture selection.

use crate::model::Tool;
use gpui_kit::base::Disableable;
use gpui_kit::component::Sizable;
use gpui_kit::component::button::{Button, ButtonVariants};
use gpui_kit::*;

#[derive(Clone, Copy)]
pub enum ToolbarAction {
    SelectTool(Tool),
    Undo,
    Redo,
    Ocr,
    Save,
    CopySelection,
    Close,
}

pub fn render_capture_toolbar(
    active_tool: Tool,
    can_undo: bool,
    can_redo: bool,
    ocr_busy: bool,
    x: f32,
    y: f32,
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
        .bg(hsla(0.0, 0.0, 0.1, 0.92))
        .border_1()
        .border_color(hsla(0.0, 0.0, 1.0, 0.16))
        .shadow_lg();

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
