//! Clipboard images another app can actually paste.
//!
//! The platform's own `Clipboard.writeImage` puts one registered format on the
//! Windows clipboard ("PNG"). Browsers, the Snipping Tool and this app read that
//! format back, but WeChat, QQ, Office and Paint read `CF_DIB` only, so an
//! image copied from nshsnap pasted as nothing there. This module writes the
//! same picture in every format those apps look for, in one clipboard pass:
//! `CF_DIBV5` and `CF_DIB` (32-bit bitmaps) and the registered "PNG", so
//! whichever format the target asks for first, it finds one.
//!
//! `CF_BITMAP` is deliberately left out, even though Windows derives one from
//! the DIB on demand. An explicit `HBITMAP` belongs to the writing process, so
//! it goes dead as soon as the app exits while the clipboard keeps advertising
//! it, and a consumer that asks for "Bitmap" first (every .NET
//! `Clipboard.GetImage` caller does) then got nothing at all instead of the DIB
//! it could have converted — measured with that format set and without it.

use crate::json_escape;
use nsh_core::prelude::*;

#[cfg(windows)]
use base64::engine::general_purpose::STANDARD as BASE64;
#[cfg(windows)]
use base64::Engine as _;

/// Clipboard image writing through the formats Windows apps paste from.
#[module]
pub struct ClipboardImage;

#[module]
impl ClipboardImage {
    /// Puts the PNG of `png_data_url` (a `data:image/png;base64,...` URL) on
    /// the system clipboard as `CF_DIBV5`, `CF_DIB` and PNG, in one write,
    /// replacing what the clipboard held. Resolves with JSON `{"ok":true}` or
    /// `{"ok":false,"error":"..."}`.
    pub async fn write(png_data_url: String) -> String {
        match write_inner(&png_data_url) {
            Ok(()) => "{\"ok\":true}".to_owned(),
            Err(message) => format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message)),
        }
    }

    /// Whether the clipboard holds an image a Windows app would paste (a
    /// bitmap or a PNG), without reading its pixels.
    pub async fn has_image() -> bool {
        has_image_inner()
    }
}

/// The base64 payload of a `data:` URL, or the bare base64 when there is none.
#[cfg(windows)]
fn base64_payload(png_data_url: &str) -> Result<Vec<u8>, String> {
    let payload = png_data_url
        .split_once("base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(png_data_url);
    BASE64.decode(payload.trim()).map_err(|e| e.to_string())
}

#[cfg(windows)]
mod platform {
    use super::base64_payload;

    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, IsClipboardFormatAvailable, OpenClipboard,
        RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock,
    };
    use windows::Win32::System::Ole::{CF_BITMAP, CF_DIB, CF_DIBV5};
    use windows::core::w;

    /// The clipboard format Windows apps and browsers put PNG images in.
    pub(super) fn png_format() -> u32 {
        // SAFETY: a plain registration of a constant name.
        unsafe { RegisterClipboardFormatW(w!("PNG")) }
    }

    /// True when the clipboard holds an image in any format apps paste from.
    pub(super) fn has_image() -> bool {
        // SAFETY: plain queries.
        unsafe {
            IsClipboardFormatAvailable(png_format()).is_ok()
                || IsClipboardFormatAvailable(u32::from(CF_DIB.0)).is_ok()
                || IsClipboardFormatAvailable(u32::from(CF_BITMAP.0)).is_ok()
        }
    }

    /// Puts the PNG of `png_data_url` on the clipboard as its bitmap and PNG
    /// formats, at once. The clipboard can be held by another app for a
    /// moment, so a busy one is retried briefly.
    pub(super) fn write(png_data_url: &str) -> Result<(), String> {
        let png = base64_payload(png_data_url)?;
        let image = image::load_from_memory(&png).map_err(|e| e.to_string())?;
        let rgba = image.to_rgba8();
        let (width, height) = rgba.dimensions();
        if width == 0 || height == 0 {
            return Err("图像尺寸为空".to_owned());
        }
        write_formats(width, height, &bgra_top_down(&rgba), &png)
    }

    /// Puts an already decoded RGB picture on the clipboard, reusing the PNG
    /// bytes encoded from those same pixels: a long screenshot does not decode
    /// its own PNG again to become a bitmap.
    pub(super) fn write_rgb(image: &image::RgbImage, png: &[u8]) -> Result<(), String> {
        let (width, height) = image.dimensions();
        if width == 0 || height == 0 {
            return Err("图像尺寸为空".to_owned());
        }
        write_formats(width, height, &bgra_top_down_rgb(image), png)
    }

    /// Hands `top_down`'s straight BGRA rows to the clipboard in every format
    /// Windows apps paste from, retrying while another app holds it.
    fn write_formats(width: u32, height: u32, top_down: &[u8], png: &[u8]) -> Result<(), String> {
        let v5 = dib_v5(width, height, top_down);
        let rgb = dib_rgb(width, height, top_down);
        let formats: [(u32, &[u8]); 3] = [
            (u32::from(CF_DIBV5.0), &v5),
            (u32::from(CF_DIB.0), &rgb),
            (png_format(), png),
        ];
        for attempt in 0..20u64 {
            // SAFETY: the clipboard is opened and closed here; each format's
            // memory is the clipboard's once `SetClipboardData` succeeds and is
            // freed here otherwise.
            unsafe {
                if OpenClipboard(None).is_err() {
                    std::thread::sleep(std::time::Duration::from_millis(10 + attempt));
                    continue;
                }
                let mut ok = EmptyClipboard().is_ok();
                for &(format, bytes) in &formats {
                    if !ok {
                        break;
                    }
                    ok = set_bytes(format, bytes);
                }
                let _ = CloseClipboard();
                if ok {
                    return Ok(());
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(10 + attempt));
        }
        Err("剪贴板被其他程序占用，写入失败".to_owned())
    }

    /// Puts `bytes` on the open clipboard as `format`.
    fn set_bytes(format: u32, bytes: &[u8]) -> bool {
        // SAFETY: the memory is allocated here, written once while locked and
        // handed to the clipboard, which frees it; a refused format is freed.
        unsafe {
            match GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)) {
                Ok(memory) => {
                    let ptr = GlobalLock(memory) as *mut u8;
                    if ptr.is_null() {
                        let _ = GlobalFree(Some(memory));
                        return false;
                    }
                    std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
                    let _ = GlobalUnlock(memory);
                    if SetClipboardData(format, Some(HANDLE(memory.0))).is_ok() {
                        return true;
                    }
                    let _ = GlobalFree(Some(memory));
                    false
                }
                Err(_) => false,
            }
        }
    }

    /// Straight top-down BGRA rows from straight RGBA pixels.
    fn bgra_top_down(rgba: &image::RgbaImage) -> Vec<u8> {
        let mut pixels = Vec::with_capacity(rgba.as_raw().len());
        for p in rgba.pixels() {
            pixels.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
        pixels
    }

    /// Straight top-down BGRA rows from opaque RGB pixels.
    pub(super) fn bgra_top_down_rgb(image: &image::RgbImage) -> Vec<u8> {
        let mut pixels = Vec::with_capacity(image.as_raw().len() / 3 * 4);
        for p in image.pixels() {
            pixels.extend_from_slice(&[p[2], p[1], p[0], 0xFF]);
        }
        pixels
    }

    /// Pushes `value` as a little-endian `u32`.
    fn put_u32(out: &mut Vec<u8>, value: u32) {
        out.extend_from_slice(&value.to_le_bytes());
    }

    /// Pushes `value` as a little-endian `u16`.
    fn put_u16(out: &mut Vec<u8>, value: u16) {
        out.extend_from_slice(&value.to_le_bytes());
    }

    /// The pixel rows of a DIB, turned back to bottom-up as a DIB stores them.
    fn bottom_up(top_down: &[u8], width: u32) -> Vec<u8> {
        let stride = (width as usize) * 4;
        let mut out = Vec::with_capacity(top_down.len());
        for row in top_down.chunks_exact(stride).rev() {
            out.extend_from_slice(row);
        }
        out
    }

    /// A `BITMAPV5HEADER` DIB (what the Snipping Tool and browsers write):
    /// 32-bit BGRA with its alpha mask, so a translucent pixel survives.
    fn dib_v5(width: u32, height: u32, top_down: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(124 + top_down.len());
        put_u32(&mut out, 124); // bV5Size
        put_u32(&mut out, width);
        put_u32(&mut out, height);
        put_u16(&mut out, 1); // bV5Planes
        put_u16(&mut out, 32); // bV5BitCount
        put_u32(&mut out, 3); // bV5Compression: BI_BITFIELDS
        put_u32(&mut out, width * height * 4); // bV5SizeImage
        put_u32(&mut out, 2835); // bV5XPelsPerMeter
        put_u32(&mut out, 2835); // bV5YPelsPerMeter
        put_u32(&mut out, 0); // bV5ClrUsed
        put_u32(&mut out, 0); // bV5ClrImportant
        put_u32(&mut out, 0x00FF_0000); // bV5RedMask
        put_u32(&mut out, 0x0000_FF00); // bV5GreenMask
        put_u32(&mut out, 0x0000_00FF); // bV5BlueMask
        put_u32(&mut out, 0xFF00_0000); // bV5AlphaMask
        put_u32(&mut out, 0x7352_4742); // bV5CSType: LCS_sRGB
        for _ in 0..9 {
            put_u32(&mut out, 0); // bV5Endpoints: CIEXYZTRIPLE
        }
        for _ in 0..3 {
            put_u32(&mut out, 0); // bV5GammaRed / Green / Blue
        }
        put_u32(&mut out, 0); // bV5Intent
        put_u32(&mut out, 0); // bV5ProfileData
        put_u32(&mut out, 0); // bV5ProfileSize
        put_u32(&mut out, 0); // bV5Reserved
        out.extend_from_slice(&bottom_up(top_down, width));
        out
    }

    /// A `BITMAPINFOHEADER` DIB with `BI_RGB` pixels: the format every Windows
    /// app can paste. `BI_RGB` has no alpha, so the byte that would read as
    /// alpha is forced opaque.
    fn dib_rgb(width: u32, height: u32, top_down: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(40 + top_down.len());
        put_u32(&mut out, 40); // biSize
        put_u32(&mut out, width);
        put_u32(&mut out, height);
        put_u16(&mut out, 1); // biPlanes
        put_u16(&mut out, 32); // biBitCount
        put_u32(&mut out, 0); // biCompression: BI_RGB
        put_u32(&mut out, width * height * 4); // biSizeImage
        put_u32(&mut out, 2835); // biXPelsPerMeter
        put_u32(&mut out, 2835); // biYPelsPerMeter
        put_u32(&mut out, 0); // biClrUsed
        put_u32(&mut out, 0); // biClrImportant
        let mut pixels = bottom_up(top_down, width);
        for pixel in pixels.chunks_exact_mut(4) {
            pixel[3] = 0xFF;
        }
        out.extend_from_slice(&pixels);
        out
    }
}

#[cfg(windows)]
fn write_inner(png_data_url: &str) -> Result<(), String> {
    platform::write(png_data_url)
}

/// Puts an already decoded RGB picture on the clipboard, with `png` as its
/// registered PNG format: for a caller that holds both, so the clipboard does
/// not decode the PNG it just encoded.
#[cfg(windows)]
pub(crate) fn write_rgb(image: &image::RgbImage, png: &[u8]) -> Result<(), String> {
    platform::write_rgb(image, png)
}

#[cfg(windows)]
fn has_image_inner() -> bool {
    platform::has_image()
}

#[cfg(target_os = "linux")]
fn write_png_bytes_linux(png: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let on_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
    let (program, args): (&str, &[&str]) = if on_wayland {
        ("wl-copy", &["--type", "image/png"])
    } else {
        ("xclip", &["-selection", "clipboard", "-t", "image/png", "-i"])
    };

    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        // wl-copy / xclip fork a background owner that inherits the pipes; a
        // piped stderr would keep `wait` blocked until the clipboard is taken.
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法启动 {program}（请确认已安装 wl-clipboard / xclip）：{e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(png)
            .map_err(|e| format!("写入 {program} 剪贴板数据失败：{e}"))?;
        // Close stdin explicitly so wl-copy finishes reading and forks cleanly.
    }

    let status = child
        .wait()
        .map_err(|e| format!("等待 {program} 退出失败：{e}"))?;
    if !status.success() {
        return Err(format!("{program} 退出异常：{status}"));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn write_inner(png_data_url: &str) -> Result<(), String> {
    use base64::Engine as _;
    let payload = png_data_url
        .split_once("base64,")
        .map(|(_, r)| r)
        .unwrap_or(png_data_url)
        .trim();
    let bytes = crate::BASE64
        .decode(payload)
        .map_err(|e| format!("PNG Base64 解码失败：{e}"))?;
    write_png_bytes_linux(&bytes)
}

#[cfg(target_os = "linux")]
pub(crate) fn write_rgb(_image: &image::RgbImage, png: &[u8]) -> Result<(), String> {
    write_png_bytes_linux(png)
}

#[cfg(target_os = "linux")]
fn has_image_inner() -> bool {
    use std::process::Command;
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        Command::new("wl-paste")
            .arg("--list-types")
            .output()
            .map(|o| {
                o.status.success() && String::from_utf8_lossy(&o.stdout).contains("image/")
            })
            .unwrap_or(false)
    } else {
        Command::new("xclip")
            .args(["-selection", "clipboard", "-t", "TARGETS", "-o"])
            .output()
            .map(|o| {
                o.status.success() && String::from_utf8_lossy(&o.stdout).contains("image/")
            })
            .unwrap_or(false)
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn write_inner(_png_data_url: &str) -> Result<(), String> {
    Err("剪贴板图像写入只实现了 Windows / Linux".to_owned())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(crate) fn write_rgb(_image: &image::RgbImage, _png: &[u8]) -> Result<(), String> {
    Err("剪贴板图像写入只实现了 Windows / Linux".to_owned())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn has_image_inner() -> bool {
    false
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows::Win32::System::Ole::{CF_DIB, CF_DIBV5};

    /// A 4×3 picture whose pixel `(x, y)` is `Rgba([x * 60, y * 60, 30, 255])`.
    fn sample_png_data_url() -> String {
        use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
        use std::io::Cursor;

        let rgba = RgbaImage::from_fn(4, 3, |x, y| Rgba([x as u8 * 60, y as u8 * 60, 30, 255]));
        let mut buffer = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(rgba)
            .write_to(&mut buffer, ImageFormat::Png)
            .expect("encode");
        format!(
            "data:image/png;base64,{}",
            BASE64.encode(buffer.into_inner())
        )
    }

    /// The bytes of clipboard `format` while the clipboard is unlocked.
    fn clipboard_bytes(format: u32) -> Option<Vec<u8>> {
        // SAFETY: the clipboard is opened and closed here; the bytes are copied
        // out while the handle is locked.
        unsafe {
            IsClipboardFormatAvailable(format).ok()?;
            OpenClipboard(None).ok()?;
            let bytes = GetClipboardData(format).ok().and_then(|handle| {
                let memory = HGLOBAL(handle.0);
                let ptr = GlobalLock(memory) as *const u8;
                if ptr.is_null() {
                    return None;
                }
                let bytes =
                    std::slice::from_raw_parts(ptr, GlobalSize(memory)).to_vec();
                let _ = GlobalUnlock(memory);
                Some(bytes)
            });
            let _ = CloseClipboard();
            bytes
        }
    }

    fn u32_at(bytes: &[u8], offset: usize) -> u32 {
        u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
    }

    #[test]
    fn rgb_pixels_become_opaque_bgra() {
        use image::{Rgb, RgbImage};

        let image = RgbImage::from_fn(2, 1, |x, _| Rgb([x as u8 * 50, 40, 30]));
        assert_eq!(
            platform::bgra_top_down_rgb(&image),
            vec![30, 40, 0, 255, 30, 40, 50, 255]
        );
    }

    #[test]
    #[ignore = "replaces the system clipboard; run with --ignored to check it"]
    fn writes_the_formats_windows_apps_paste_from() {
        let url = sample_png_data_url();
        write_inner(&url).expect("the clipboard took the image");
        assert!(has_image_inner());

        let png = clipboard_bytes(platform::png_format()).expect("PNG format");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");

        let dib = clipboard_bytes(u32::from(CF_DIB.0)).expect("CF_DIB");
        assert_eq!(u32_at(&dib, 0), 40, "BITMAPINFOHEADER size");
        assert_eq!(u32_at(&dib, 4), 4, "width");
        assert_eq!(u32_at(&dib, 8), 3, "height");
        assert_eq!(u32_at(&dib, 16), 0, "BI_RGB");
        assert_eq!(dib.len(), 40 + 4 * 3 * 4);
        // Bottom row first: pixel (0, 2) is Rgba([0, 120, 30, 255]) → BGRA.
        assert_eq!(&dib[40..44], &[30, 120, 0, 255]);

        let v5 = clipboard_bytes(u32::from(CF_DIBV5.0)).expect("CF_DIBV5");
        assert_eq!(u32_at(&v5, 0), 124, "BITMAPV5HEADER size");
        assert_eq!(u32_at(&v5, 40), 0x00FF_0000, "red mask");
        assert_eq!(u32_at(&v5, 52), 0xFF00_0000, "alpha mask");
        assert_eq!(v5.len(), 124 + 4 * 3 * 4);

        // CF_BITMAP is not written: the system derives one from the DIB above
        // on demand, while an explicit HBITMAP dies with the writing process
        // and then breaks every consumer that asks for a "Bitmap" first
        // (Clipboard.GetImage returned null with one, the DIB with it removed).
        // IsClipboardFormatAvailable(CF_BITMAP) is true either way, so this is
        // checked by hand rather than here.
    }
}
