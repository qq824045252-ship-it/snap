//! nshsnap's Rust: unified cross-platform local CJK+Latin OCR (lazy-loaded
//! PP-OCRv6 via oar-ocr, models compiled in), on-demand screen capture + window
//! geometry detection (xcap), native folder picker/scanner (rfd), and the
//! clipboard image writer that pastes are made of, exported to `App.tsx` as
//! `nshsnap-native`'s `Ocr`, `Screen`, `Folder` and `ClipboardImage` modules.

mod clipboard_image;
mod capture;
mod image_fx;
mod scroll_shot;
mod shell;

#[cfg(target_os = "linux")]
mod window_linux;

#[cfg(target_os = "windows")]
mod backdrop;

#[cfg(target_os = "linux")]
mod backdrop_linux;

use clipboard_image::ClipboardImage;
pub(crate) use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use image::{DynamicImage, ImageFormat};
use nsh_core::prelude::*;
use oar_ocr::core::ModelSource;
use oar_ocr::domain::TextDetectionConfig;
use oar_ocr::prelude::{OAROCR, OAROCRBuilder};
use scroll_shot::ScrollShot;
use shell::Shell;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The nshm's exports, imported from `nshsnap-native` in TSX.
#[native_module("nshsnap-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<Ocr>()
        .module::<Screen>()
        .module::<Folder>()
        .module::<ClipboardImage>()
        .module::<Shell>()
        .module::<ScrollShot>()
        .module::<image_fx::ImageFx>();
}

/// The native components this crate adds: the capture overlay's backdrop.
#[cfg(target_os = "windows")]
#[nsh_core::element::native_components(windows)]
fn components(components: &nsh_platform_windows::Components) {
    // Every picture the app shows is decoded through the platform's shared
    // image cache. Screenshots used to land in it as 2560×1440 entries that were
    // never reused; the frame no longer goes near it, and the pictures that do
    // stay under this ceiling instead of the 256 MiB default.
    nsh_core::image::budget().set_limit(64 * 1024 * 1024);
    backdrop::register(components);
}

/// The Linux counterpart of the Windows backdrop: a GTK picture showing the
/// same capture frame in the overlay.
#[cfg(target_os = "linux")]
#[nsh_core::element::native_components(linux)]
fn components(components: &nsh_platform_linux::Components) {
    nsh_core::image::budget().set_limit(64 * 1024 * 1024);
    backdrop_linux::register(components);
}

/// Escapes a string for JSON (UTF-8 in, ASCII-safe out is not required).
pub(crate) fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn png_data_url(image: &DynamicImage) -> Result<String, String> {
    let mut buffer = Cursor::new(Vec::new());
    image
        .write_to(&mut buffer, ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let encoded = BASE64.encode(buffer.into_inner());
    Ok(format!("data:image/png;base64,{encoded}"))
}

fn mime_for_path(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

/// Pure-local cross-platform text recognition (PP-OCRv6 Small, lazy-loaded).
#[module]
pub struct Ocr;

#[module]
impl Ocr {
    /// Recognises the text of `png_base64` (a `data:` URL or bare base64 PNG of
    /// the region to read) and resolves with JSON:
    /// `{"ok":true,"lines":[{"text","x","y","width","height"}]}`, coordinates in
    /// the PNG's own pixels.
    pub async fn recognize(png_base64: String) -> String {
        match recognize_inner(&png_base64) {
            Ok(lines) => format!("{{\"ok\":true,\"lines\":[{lines}]}}"),
            Err(message) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message)),
        }
    }
}

/// PP-OCRv6 Small's two ONNX models and its character dictionary, compiled into
/// the binary. Nothing is fetched and no model file is opened at runtime.
static PP_OCRV6_SMALL_DET: &[u8] = include_bytes!("../models/pp-ocrv6_small_det.onnx");
static PP_OCRV6_SMALL_REC: &[u8] = include_bytes!("../models/pp-ocrv6_small_rec.onnx");
static PP_OCRV6_DICT: &str = include_str!("../models/ppocrv6_dict.txt");

/// The official PP-OCRv6 detection defaults (`DBPostProcess`: `thresh` 0.2,
/// `box_thresh` 0.45, `unclip_ratio` 1.4, `max_candidates` 3000).
/// `OAROCRBuilder::pp_ocrv6` would set these, but it resolves model names as
/// paths through the auto-download registry, which this crate leaves off.
fn pp_ocrv6_small_detection() -> TextDetectionConfig {
    TextDetectionConfig {
        score_threshold: 0.2,
        box_threshold: 0.45,
        unclip_ratio: 1.4,
        max_candidates: 3000,
        ..TextDetectionConfig::default()
    }
}

fn oar_engine() -> Result<&'static OAROCR, String> {
    static ENGINE: OnceLock<Result<OAROCR, String>> = OnceLock::new();
    ENGINE
        .get_or_init(|| {
            // An empty dictionary path is fine: `character_dict_content` wins.
            OAROCRBuilder::new(
                ModelSource::from(PP_OCRV6_SMALL_DET),
                ModelSource::from(PP_OCRV6_SMALL_REC),
                "",
            )
            .character_dict_content(PP_OCRV6_DICT)
            .text_detection_config(pp_ocrv6_small_detection())
            .build()
            .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// One recognised line, in the pixels of the image the engine was given.
struct OcrLine {
    text: String,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
}

fn lines_json(lines: &[OcrLine]) -> String {
    lines
        .iter()
        .map(|line| {
            format!(
                "{{\"text\":\"{}\",\"x\":{:.1},\"y\":{:.1},\"width\":{:.1},\"height\":{:.1}}}",
                json_escape(&line.text),
                line.x,
                line.y,
                line.width,
                line.height
            )
        })
        .collect::<Vec<_>>()
        .join(",")
}

fn recognize_inner(png_base64: &str) -> Result<String, String> {
    let payload = png_base64
        .split_once("base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(png_base64);
    let bytes = BASE64.decode(payload.trim()).map_err(|e| e.to_string())?;
    let image = image::load_from_memory(&bytes).map_err(|e| e.to_string())?;
    Ok(lines_json(&recognize_rgb(image.to_rgb8())?))
}

fn recognize_rgb(rgb: image::RgbImage) -> Result<Vec<OcrLine>, String> {
    let (width, height) = rgb.dimensions();
    if width == 0 || height == 0 {
        return Err("empty region".to_owned());
    }

    let engine = oar_engine()?;
    let results = engine.predict(vec![rgb]).map_err(|e| e.to_string())?;
    let Some(result) = results.first() else {
        return Ok(Vec::new());
    };

    let mut out: Vec<OcrLine> = Vec::new();
    for region in &result.text_regions {
        let Some(text) = region.text.as_deref().map(str::trim) else {
            continue;
        };
        if text.is_empty() {
            continue;
        }
        let bbox = &region.bounding_box;
        let min_x = bbox.x_min();
        let min_y = bbox.y_min();
        let box_w = (bbox.x_max() - min_x).max(4.0);
        let box_h = (bbox.y_max() - min_y).max(6.0);
        out.push(OcrLine {
            text: text.to_owned(),
            x: min_x,
            y: min_y,
            width: box_w,
            height: box_h,
        });
    }
    Ok(out)
}

/// The screen, captured once when it is asked for: nothing runs in the
/// background and no frame is kept after the call.
#[module]
pub struct Screen;

#[module]
impl Screen {
    /// Captures the primary display into the crate's one frame slot, plus visible
    /// top-to-bottom desktop window rects in capture pixel coordinates:
    /// `{"ok":true,"id":…,"width":…,"height":…,"windows":[…]}`. The pixels stay
    /// in Rust: the overlay draws them, and [`Self::crop`] cuts what leaves.
    pub async fn capture() -> String {
        match capture_inner() {
            Ok((id, width, height, windows_json)) => format!(
                "{{\"ok\":true,\"id\":{},\"width\":{},\"height\":{},\"windows\":[{}]}}",
                id, width, height, windows_json
            ),
            Err(message) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message)),
        }
    }

    /// Frees the captured frame. The overlay calls it as it closes, so a
    /// screenshot costs memory only while it is on screen.
    pub async fn release() {
        capture::release();
    }

    /// Cuts `{"x","y","width","height","overlay"}` out of the current capture and
    /// answers `{"ok":true,"dataUrl":"data:image/png;base64,…","width":…,"height":…}`.
    /// `overlay` is an optional RGBA PNG of the annotations, straight alpha,
    /// the size of the crop; it is alpha-blended over the pixels here, so only
    /// the finished shot — never the whole screen — becomes a PNG.
    pub async fn crop(args: String) -> String {
        match crop_inner(&args) {
            Ok(json) => json,
            Err(message) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message)),
        }
    }

    /// Reads the text of `(x, y, width, height)` of the current capture, straight
    /// from the frame slot: the region is scaled and padded for the engine here,
    /// with no PNG and no trip through the UI. Answers like [`Ocr::recognize`],
    /// with coordinates in the screen's own pixels:
    /// `{"ok":true,"lines":[{"text","x","y","width","height"}]}`.
    pub async fn ocr(x: i32, y: i32, width: u32, height: u32) -> String {
        let Some(frame) = capture::latest() else {
            return "{\"ok\":false,\"error\":\"没有正在处理的截图\"}".to_owned();
        };
        let input = capture::ocr_region(&frame, x, y, width, height);
        match recognize_rgb(input.image) {
            Ok(lines) => {
                // Undo the padding and the upscale, then move to the screen's own
                // coordinates: the overlay draws from the capture's pixels.
                let mapped: Vec<OcrLine> = lines
                    .into_iter()
                    .map(|line| {
                        let x = (line.x - input.pad) / input.scale + x as f32;
                        let y = (line.y - input.pad) / input.scale + y as f32;
                        OcrLine {
                            text: line.text,
                            x,
                            y,
                            width: line.width / input.scale,
                            height: line.height / input.scale,
                        }
                    })
                    .collect();
                format!("{{\"ok\":true,\"lines\":[{}]}}", lines_json(&mapped))
            }
            Err(message) => {
                format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message))
            }
        }
    }

    /// Brings the app's own full-screen window (the capture overlay) to the
    /// foreground and gives it the keyboard, returning whether it holds it.
    ///
    /// The overlay opens from a global hotkey, so the desktop still has another
    /// app in front, and Windows refuses `SetForegroundWindow` from a process
    /// that only received a hotkey: the window then never hears Enter or Escape.
    /// Attaching to the foreground thread's input first is what Windows accepts.
    pub async fn focus_overlay() -> bool {
        foreground::focus_full_screen_window()
    }
}

#[cfg(target_os = "windows")]
mod foreground {
    use std::ffi::c_void;

    type Hwnd = *mut c_void;

    #[repr(C)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn EnumWindows(cb: unsafe extern "system" fn(Hwnd, isize) -> i32, lparam: isize) -> i32;
        fn IsWindowVisible(hwnd: Hwnd) -> i32;
        fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut u32) -> u32;
        fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> i32;
        fn GetForegroundWindow() -> Hwnd;
        fn SetForegroundWindow(hwnd: Hwnd) -> i32;
        fn BringWindowToTop(hwnd: Hwnd) -> i32;
        fn AttachThreadInput(attach: u32, to: u32, what: i32) -> i32;
        fn SetFocus(hwnd: Hwnd) -> Hwnd;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThreadId() -> u32;
    }

    /// The largest visible window of this process: the overlay, since the main
    /// window is hidden while it is up.
    unsafe extern "system" fn largest_of_ours(hwnd: Hwnd, lparam: isize) -> i32 {
        let found = unsafe { &mut *(lparam as *mut (Hwnd, i64)) };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid != std::process::id() || unsafe { IsWindowVisible(hwnd) } == 0 {
            return 1;
        }
        let mut rect = Rect { left: 0, top: 0, right: 0, bottom: 0 };
        if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
            return 1;
        }
        let area = (rect.right - rect.left) as i64 * (rect.bottom - rect.top) as i64;
        if area > found.1 {
            *found = (hwnd, area);
        }
        1
    }

    pub(super) fn focus_full_screen_window() -> bool {
        unsafe {
            let mut found: (Hwnd, i64) = (std::ptr::null_mut(), 0);
            EnumWindows(largest_of_ours, &mut found as *mut _ as isize);
            let (hwnd, area) = found;
            if hwnd.is_null() || area <= 0 {
                return false;
            }
            let front = GetForegroundWindow();
            if front == hwnd {
                return true;
            }
            let mine = GetCurrentThreadId();
            let theirs = GetWindowThreadProcessId(front, std::ptr::null_mut());
            let attached = !front.is_null() && theirs != 0 && theirs != mine
                && AttachThreadInput(mine, theirs, 1) != 0;
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
            SetFocus(hwnd);
            if attached {
                AttachThreadInput(mine, theirs, 0);
            }
            GetForegroundWindow() == hwnd
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod foreground {
    pub(super) fn focus_full_screen_window() -> bool {
        false
    }
}

fn collect_windows(mon_x: i32, mon_y: i32, mon_w: u32, mon_h: u32, img_w: u32, img_h: u32) -> String {
    // Wayland compositors don't publish their native windows through X11, so
    // Linux asks the compositor's IPC first (Hyprland/`hyprctl`) and only falls
    // back to xcap for X11 sessions and compositors without an IPC we speak.
    #[cfg(target_os = "linux")]
    if let Some(windows) =
        window_linux::collect_windows(mon_x, mon_y, mon_w, mon_h, img_w, img_h)
    {
        return windows;
    }
    collect_windows_xcap(mon_x, mon_y, mon_w, mon_h, img_w, img_h)
}

fn collect_windows_xcap(
    mon_x: i32,
    mon_y: i32,
    mon_w: u32,
    mon_h: u32,
    img_w: u32,
    img_h: u32,
) -> String {
    let Ok(all) = xcap::Window::all() else {
        return String::new();
    };
    let my_pid = std::process::id();
    let sx = if mon_w > 0 { img_w as f32 / mon_w as f32 } else { 1.0 };
    let sy = if mon_h > 0 { img_h as f32 / mon_h as f32 } else { 1.0 };

    let mut out: Vec<String> = Vec::new();
    for win in all {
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
        let trimmed_title = title.trim();
        let trimmed_app = app_name.trim();
        if trimmed_title.eq_ignore_ascii_case("Program Manager")
            || trimmed_title.eq_ignore_ascii_case("Desktop")
            || trimmed_title.eq_ignore_ascii_case("Windows Input Experience")
        {
            continue;
        }

        // Map desktop coordinates into captured image pixel coordinates and clamp to screen.
        let x1 = ((wx - mon_x) as f32 * sx).clamp(0.0, img_w as f32);
        let y1 = ((wy - mon_y) as f32 * sy).clamp(0.0, img_h as f32);
        let x2 = ((wx - mon_x + ww as i32) as f32 * sx).clamp(0.0, img_w as f32);
        let y2 = ((wy - mon_y + wh as i32) as f32 * sy).clamp(0.0, img_h as f32);
        let cw = x2 - x1;
        let ch = y2 - y1;
        if cw < 24.0 || ch < 24.0 {
            continue;
        }

        let label = if !trimmed_title.is_empty() {
            trimmed_title
        } else if !trimmed_app.is_empty() {
            trimmed_app
        } else {
            "窗口"
        };

        out.push(format!(
            "{{\"x\":{:.0},\"y\":{:.0},\"width\":{:.0},\"height\":{:.0},\"title\":\"{}\",\"appName\":\"{}\"}}",
            x1,
            y1,
            cw,
            ch,
            json_escape(label),
            json_escape(trimmed_app)
        ));
    }
    out.join(",")
}

/// The primary display's pixels, where it sits on the desktop and how large it
/// is in points. Used by `Screen.capture` and, frame after frame, by the rolling
/// capture.
pub(crate) fn primary_monitor_frame() -> Result<(image::RgbaImage, i32, i32, u32, u32), String> {
    let monitors = xcap::Monitor::all().map_err(|e| e.to_string())?;
    let primary = monitors
        .into_iter()
        .find(|monitor| monitor.is_primary().unwrap_or(false))
        .or_else(|| {
            xcap::Monitor::all()
                .ok()
                .and_then(|all| all.into_iter().next())
        })
        .ok_or_else(|| "no display found".to_owned())?;
    let x = primary.x().unwrap_or(0);
    let y = primary.y().unwrap_or(0);
    let width = primary.width().unwrap_or(0);
    let height = primary.height().unwrap_or(0);
    let frame = primary.capture_image().map_err(|e| e.to_string())?;
    Ok((frame, x, y, width, height))
}

fn capture_inner() -> Result<(u64, u32, u32, String), String> {
    let (frame, mon_x, mon_y, mon_w, mon_h) = primary_monitor_frame()?;
    let (width, height) = frame.dimensions();
    let windows_json = collect_windows(mon_x, mon_y, mon_w, mon_h, width, height);
    let id = capture::store(frame);
    Ok((id, width, height, windows_json))
}

fn crop_inner(args: &str) -> Result<String, String> {
    let request: serde_json::Value =
        serde_json::from_str(args).map_err(|error| format!("裁剪参数无效：{error}"))?;
    let x = request.get("x").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    let y = request.get("y").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    let width = request.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let height = request
        .get("height")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let overlay = request
        .get("overlay")
        .and_then(|v| v.as_str())
        .unwrap_or_default();
    let mosaics = image_fx::parse_regions(request.get("mosaics"));

    let frame = capture::latest().ok_or_else(|| "没有正在处理的截图".to_owned())?;
    let cx = x.clamp(0, frame.width.saturating_sub(1) as i32);
    let cy = y.clamp(0, frame.height.saturating_sub(1) as i32);
    let mut cropped = capture::crop(&frame, x, y, width, height);
    if !mosaics.is_empty() {
        let shifted: Vec<image_fx::FxRegion> = mosaics
            .into_iter()
            .map(|region| image_fx::FxRegion {
                x: region.x - cx,
                y: region.y - cy,
                ..region
            })
            .collect();
        image_fx::apply_regions(&mut cropped, &shifted);
    }
    capture::blend_overlay(&mut cropped, overlay)?;
    let (width, height) = cropped.dimensions();
    let data_url = png_data_url(&DynamicImage::ImageRgba8(cropped))?;
    Ok(format!(
        "{{\"ok\":true,\"dataUrl\":\"{}\",\"width\":{},\"height\":{}}}",
        data_url, width, height
    ))
}

/// Native folder picker & image scanner for one-off or pinned local folders.
#[module]
pub struct Folder;

#[module]
impl Folder {
    /// Opens the system folder picker and returns `{"ok":true,"path":"..." | null}`.
    pub async fn pick() -> String {
        let picked = rfd::FileDialog::new()
            .set_title("选择图片文件夹")
            .pick_folder();
        match picked {
            Some(path) => format!(
                "{{\"ok\":true,\"path\":\"{}\"}}",
                json_escape(&path.to_string_lossy())
            ),
            None => "{\"ok\":true,\"path\":null}".to_owned(),
        }
    }

    /// Scans `dir_path` (top-level) for supported images and returns metadata:
    /// `{"ok":true,"name":"...","path":"...","files":[{"path","name","width","height"}]}`.
    pub async fn scan(dir_path: String) -> String {
        match scan_folder_inner(&dir_path) {
            Ok(json) => json,
            Err(message) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message)),
        }
    }

    /// Reads one image file as a `data:<mime>;base64,...` URL.
    pub async fn read(file_path: String) -> String {
        match read_image_inner(&file_path) {
            Ok(data_url) => format!("{{\"ok\":true,\"dataUrl\":\"{}\"}}", data_url),
            Err(message) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message)),
        }
    }

    /// Opens the system file picker for images and returns the absolute paths
    /// the user picked, so the app can reload them (and pin the ones it should
    /// keep) instead of holding only bytes: `{"ok":true,"paths":["..."]}`.
    pub async fn pick_files() -> String {
        let picked = rfd::FileDialog::new()
            .set_title("打开图片")
            .add_filter("图片", &["png", "jpg", "jpeg", "webp", "bmp", "gif"])
            .pick_files();
        match picked {
            Some(paths) => {
                let items: Vec<String> = paths
                    .iter()
                    .map(|path| format!("\"{}\"", json_escape(&path.to_string_lossy())))
                    .collect();
                format!("{{\"ok\":true,\"paths\":[{}]}}", items.join(","))
            }
            None => "{\"ok\":true,\"paths\":[]}".to_owned(),
        }
    }
}

fn scan_folder_inner(dir_path: &str) -> Result<String, String> {
    const MAX_FILES: usize = 200;
    let dir = Path::new(dir_path);
    if !dir.is_dir() {
        return Err("文件夹不存在或不可访问".to_owned());
    }

    let folder_name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or(dir_path);

    let entries = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
    let mut paths: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && mime_for_path(&path).is_some() {
            paths.push(path);
        }
    }
    paths.sort_by(|a, b| {
        let an = a.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let bn = b.file_name().and_then(|s| s.to_str()).unwrap_or("");
        an.to_lowercase().cmp(&bn.to_lowercase())
    });

    let mut items: Vec<String> = Vec::new();
    for path in paths.into_iter().take(MAX_FILES) {
        let Ok((width, height)) = image::image_dimensions(&path) else {
            continue;
        };
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        items.push(format!(
            "{{\"path\":\"{}\",\"name\":\"{}\",\"width\":{},\"height\":{}}}",
            json_escape(&path.to_string_lossy()),
            json_escape(name),
            width,
            height
        ));
    }

    Ok(format!(
        "{{\"ok\":true,\"name\":\"{}\",\"path\":\"{}\",\"files\":[{}]}}",
        json_escape(folder_name),
        json_escape(dir_path),
        items.join(",")
    ))
}

fn read_image_inner(file_path: &str) -> Result<String, String> {
    let path = Path::new(file_path);
    let mime = mime_for_path(path).ok_or_else(|| "不支持的图片格式".to_owned())?;
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let encoded = BASE64.encode(bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The models and the dictionary are compiled in: the engine must build and
    /// run one inference with neither the network nor a model file on disk.
    #[test]
    fn embedded_models_run_offline() {
        let blank = DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            320,
            96,
            image::Rgb([255, 255, 255]),
        ));
        let mut png = Cursor::new(Vec::new());
        blank.write_to(&mut png, ImageFormat::Png).unwrap();
        let url = format!("data:image/png;base64,{}", BASE64.encode(png.into_inner()));
        let lines = recognize_inner(&url).expect("embedded PP-OCRv6 runs");
        assert!(!lines.contains("\"text\":\"\""), "{lines}");
    }
}
