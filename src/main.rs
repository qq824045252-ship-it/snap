//! Pure-Rust GPUI Kit entrypoint for nshsnap (Phase 2: GPU Capture Overlay).

use gpui_kit::*;

fn main() {
    application()
        .with_assets(assets::Assets)
        .run(|cx| {
            init(cx);
            nshsnap::ui::capture_overlay::open_capture_overlay(cx);
        });
}
