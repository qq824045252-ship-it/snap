//! Pure-Rust GPUI Kit entrypoint scaffold for nshsnap (Phase 1).
//!
//! Phase 2 will initialize `gpui_kit` here, wire single-instance IPC / global
//! shortcuts / tray, and open `CaptureOverlay` (Wayland LayerShell on Linux,
//! borderless topmost fullscreen window on Windows) and `MainWindow`.

fn main() {
    let capture_now = std::env::args().any(|arg| arg == "--capture");
    let _state = nshsnap::state::AppState::new();
    println!(
        "nshsnap GPUI Phase 1 scaffold ready (capture_now={capture_now}). Wire gpui-kit Application in Phase 2."
    );
}
