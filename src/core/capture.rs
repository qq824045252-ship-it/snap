//! Full-screen capture slot and cropping kept purely in Rust memory.

use crate::model::{CaptureSession, DetectedWindow, Rect};
use image::{DynamicImage, ImageFormat, RgbaImage};
use std::io::Cursor;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

pub struct Frame {
    pub id: u64,
    pub width: u32,
    pub height: u32,
    pub rgba: RgbaImage,
    pub windows: Vec<DetectedWindow>,
}

impl Frame {
    pub fn session(&self) -> CaptureSession {
        CaptureSession {
            id: self.id,
            width: self.width,
            height: self.height,
            windows: self.windows.clone(),
        }
    }
}

static SLOT: Mutex<Option<Arc<Frame>>> = Mutex::new(None);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn slot() -> MutexGuard<'static, Option<Arc<Frame>>> {
    SLOT.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn store(rgba: RgbaImage, windows: Vec<DetectedWindow>) -> Arc<Frame> {
    let (width, height) = rgba.dimensions();
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let frame = Arc::new(Frame {
        id,
        width,
        height,
        rgba,
        windows,
    });
    *slot() = Some(Arc::clone(&frame));
    frame
}

pub fn latest() -> Option<Arc<Frame>> {
    slot().clone()
}

pub fn load(id: u64) -> Option<Arc<Frame>> {
    slot()
        .as_ref()
        .filter(|frame| frame.id == id)
        .map(Arc::clone)
}

pub fn release() {
    *slot() = None;
}

/// Cursor position in physical screen pixels on Windows.
#[cfg(target_os = "windows")]
fn cursor_position() -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point).ok()? };
    Some((point.x, point.y))
}

#[cfg(not(target_os = "windows"))]
fn cursor_position() -> Option<(i32, i32)> {
    None
}

/// Raw platform monitor handle under the mouse (`HMONITOR` on Windows), so the
/// capture frame and the fullscreen overlay use the same display.
#[cfg(target_os = "windows")]
pub fn cursor_monitor_display_id() -> Option<u64> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONEAREST, MonitorFromPoint};

    let (x, y) = cursor_position()?;
    let monitor = unsafe { MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST) };
    if monitor.0.is_null() {
        None
    } else {
        Some(monitor.0 as usize as u64)
    }
}

/// Capture the active monitor (focused output on Wayland/Hyprland, monitor
/// under the cursor on Windows, primary on other X11 paths) and visible windows
/// into the Rust frame slot.
pub fn capture_primary_screen() -> Result<Arc<Frame>, String> {
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        return capture_wayland();
    }

    capture_xcap()
}

#[cfg(target_os = "linux")]
fn capture_wayland() -> Result<Arc<Frame>, String> {
    use libwayshot::WayshotConnection;

    let focused = crate::core::window_linux::focused_monitor();
    let wayshot = WayshotConnection::new()
        .map_err(|e| format!("无法连接 Wayland 截屏协议 (wlr-screencopy)：{e}"))?;
    let outputs = wayshot.get_all_outputs();
    let output = focused
        .as_ref()
        .and_then(|mon| outputs.iter().find(|o| o.name == mon.name))
        .or_else(|| outputs.first())
        .ok_or_else(|| "未找到可用 Wayland 显示器".to_owned())?;

    let rgba = wayshot
        .screenshot_single_output(output, false)
        .map_err(|e| format!("Wayland 截屏失败：{e}"))?
        .into_rgba8();
    let (img_w, img_h) = rgba.dimensions();

    let (mon_x, mon_y, mon_w, mon_h) = match focused {
        Some(mon) => (mon.x, mon.y, mon.logical_w, mon.logical_h),
        None => (0, 0, img_w, img_h),
    };

    let windows = collect_visible_windows(mon_x, mon_y, mon_w, mon_h, img_w, img_h);
    Ok(store(rgba, windows))
}

fn capture_xcap() -> Result<Arc<Frame>, String> {
    let monitors = xcap::Monitor::all().map_err(|e| format!("无法枚举显示器：{e}"))?;
    let cursor_monitor = cursor_position().and_then(|(x, y)| xcap::Monitor::from_point(x, y).ok());
    let monitor = cursor_monitor
        .or_else(|| monitors.iter().find(|m| m.is_primary().unwrap_or(false)).cloned())
        .or_else(|| monitors.into_iter().next())
        .ok_or_else(|| "未找到可用显示器".to_owned())?;

    let mon_x = monitor.x().unwrap_or(0);
    let mon_y = monitor.y().unwrap_or(0);
    let mon_w = monitor.width().unwrap_or(0);
    let mon_h = monitor.height().unwrap_or(0);

    let rgba = monitor
        .capture_image()
        .map_err(|e| format!("截屏失败：{e}"))?;
    let (img_w, img_h) = rgba.dimensions();

    let windows = collect_visible_windows(mon_x, mon_y, mon_w, mon_h, img_w, img_h);
    Ok(store(rgba, windows))
}

fn collect_visible_windows(
    mon_x: i32,
    mon_y: i32,
    mon_w: u32,
    mon_h: u32,
    img_w: u32,
    img_h: u32,
) -> Vec<DetectedWindow> {
    #[cfg(target_os = "linux")]
    if let Some(windows) =
        crate::core::window_linux::collect_windows(mon_x, mon_y, mon_w, mon_h, img_w, img_h)
    {
        return windows;
    }

    let sx = if mon_w > 0 { img_w as f32 / mon_w as f32 } else { 1.0 };
    let sy = if mon_h > 0 { img_h as f32 / mon_h as f32 } else { 1.0 };
    let my_pid = std::process::id();

    let Ok(list) = xcap::Window::all() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for win in list {
        if win.is_minimized().unwrap_or(false) {
            continue;
        }
        if win.pid().ok() == Some(my_pid) {
            continue;
        }
        let Ok(wx) = win.x() else { continue };
        let Ok(wy) = win.y() else { continue };
        let Ok(ww) = win.width() else { continue };
        let Ok(wh) = win.height() else { continue };
        if ww < 24 || wh < 24 {
            continue;
        }
        let title = win.title().unwrap_or_default();
        let app_name = win.app_name().unwrap_or_default();
        let x1 = ((wx - mon_x) as f32 * sx).clamp(0.0, img_w as f32);
        let y1 = ((wy - mon_y) as f32 * sy).clamp(0.0, img_h as f32);
        let x2 = ((wx + ww as i32 - mon_x) as f32 * sx).clamp(0.0, img_w as f32);
        let y2 = ((wy + wh as i32 - mon_y) as f32 * sy).clamp(0.0, img_h as f32);
        let cw = x2 - x1;
        let ch = y2 - y1;
        if cw < 24.0 || ch < 24.0 {
            continue;
        }
        out.push(DetectedWindow {
            x: x1.round(),
            y: y1.round(),
            width: cw.round(),
            height: ch.round(),
            title,
            app_name,
        });
    }
    out
}

pub fn crop_rect(frame: &Frame, rect: Rect) -> RgbaImage {
    let x = (rect.x.round() as i32).clamp(0, frame.width.saturating_sub(1) as i32) as u32;
    let y = (rect.y.round() as i32).clamp(0, frame.height.saturating_sub(1) as i32) as u32;
    let width = (rect.width.round().max(1.0) as u32).min(frame.width.saturating_sub(x));
    let height = (rect.height.round().max(1.0) as u32).min(frame.height.saturating_sub(y));
    image::imageops::crop_imm(&frame.rgba, x, y, width, height).to_image()
}

pub fn encode_png(rgba: &RgbaImage) -> Result<Vec<u8>, String> {
    let mut cursor = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(rgba.clone())
        .write_to(&mut cursor, ImageFormat::Png)
        .map_err(|e| format!("PNG 编码失败：{e}"))?;
    Ok(cursor.into_inner())
}
