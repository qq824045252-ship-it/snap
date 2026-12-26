#![cfg_attr(all(target_os = "windows", not(test)), windows_subsystem = "windows")]

//! Pure-Rust GPUI Kit entrypoint for nshsnap (Capture Overlay + Viewer + Offline OCR).

use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::*;
use std::path::PathBuf;

enum LaunchMode {
    Capture,
    Viewer(Option<PathBuf>),
}

fn parse_launch_mode() -> LaunchMode {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        None | Some("--capture") | Some("-c") => LaunchMode::Capture,
        Some("--viewer") | Some("-v") => LaunchMode::Viewer(args.next().map(PathBuf::from)),
        Some("--open") | Some("-o") => LaunchMode::Viewer(args.next().map(PathBuf::from)),
        Some(path) => LaunchMode::Viewer(Some(PathBuf::from(path))),
    }
}

fn main() {
    let mode = parse_launch_mode();
    application()
        // Closing the last window must not race the pending save dialog:
        // main.rs owns quitting via on_window_closed + PENDING_SAVE.
        .with_quit_mode(QuitMode::Explicit)
        .with_assets(assets::Assets)
        .run(move |cx| {
            init(cx);
            // Keep the dark visual identity by default, while every surface
            // uses semantic theme colors so light mode stays legible too.
            let theme_mode = match std::env::var("NSHSNAP_THEME").ok().as_deref() {
                Some("light") => ThemeMode::Light,
                Some("dark") => ThemeMode::Dark,
                _ => ThemeMode::Dark,
            };
            Theme::change(theme_mode, None, cx);
            cx.on_window_closed(|cx, _window_id| {
                if cx.windows().is_empty() && !nshsnap::ui::capture_overlay::pending_save() {
                    cx.quit();
                }
            })
            .detach();

            match mode {
                LaunchMode::Capture => nshsnap::ui::capture_overlay::open_capture_overlay(cx),
                LaunchMode::Viewer(path) => nshsnap::ui::viewer::open_viewer_window(path, cx),
            }
        });
}
