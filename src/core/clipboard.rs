//! Cross-platform clipboard PNG writer (Linux wl-copy/xclip, Windows CF_DIBV5 + CF_DIB + PNG).

#[cfg(target_os = "linux")]
pub fn write_png_bytes(png: &[u8]) -> Result<(), String> {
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
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法启动 {program}：{e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(png)
            .map_err(|e| format!("写入 {program} 失败：{e}"))?;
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
pub fn has_image() -> bool {
    use std::process::Command;
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        Command::new("wl-paste")
            .arg("--list-types")
            .output()
            .map(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).contains("image/"))
            .unwrap_or(false)
    } else {
        Command::new("xclip")
            .args(["-selection", "clipboard", "-t", "TARGETS", "-o"])
            .output()
            .map(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).contains("image/"))
            .unwrap_or(false)
    }
}

#[cfg(windows)]
pub fn write_png_bytes(png: &[u8]) -> Result<(), String> {
    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
    use windows::Win32::System::Ole::{CF_DIB, CF_DIBV5};
    use windows::core::w;

    let image = image::load_from_memory(png).map_err(|e| e.to_string())?;
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    if width == 0 || height == 0 {
        return Err("图像尺寸为空".to_owned());
    }

    let mut top_down = Vec::with_capacity(rgba.as_raw().len());
    for p in rgba.pixels() {
        top_down.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
    }
    let stride = (width as usize) * 4;
    let mut bottom_up = Vec::with_capacity(top_down.len());
    for row in top_down.chunks_exact(stride).rev() {
        bottom_up.extend_from_slice(row);
    }

    let mut v5 = Vec::with_capacity(124 + bottom_up.len());
    for v in [124u32, width, height] {
        v5.extend_from_slice(&v.to_le_bytes());
    }
    for v in [1u16, 32u16] {
        v5.extend_from_slice(&v.to_le_bytes());
    }
    for v in [
        3u32,
        width * height * 4,
        2835,
        2835,
        0,
        0,
        0x00FF_0000,
        0x0000_FF00,
        0x0000_00FF,
        0xFF00_0000,
        0x7352_4742,
    ] {
        v5.extend_from_slice(&v.to_le_bytes());
    }
    for _ in 0..16 {
        v5.extend_from_slice(&0u32.to_le_bytes());
    }
    v5.extend_from_slice(&bottom_up);

    let mut dib = Vec::with_capacity(40 + bottom_up.len());
    for v in [40u32, width, height] {
        dib.extend_from_slice(&v.to_le_bytes());
    }
    for v in [1u16, 32u16] {
        dib.extend_from_slice(&v.to_le_bytes());
    }
    for v in [0u32, width * height * 4, 2835, 2835, 0, 0] {
        dib.extend_from_slice(&v.to_le_bytes());
    }
    let mut opaque = bottom_up;
    for px in opaque.chunks_exact_mut(4) {
        px[3] = 0xFF;
    }
    dib.extend_from_slice(&opaque);

    let png_fmt = unsafe { RegisterClipboardFormatW(w!("PNG")) };
    let formats: [(u32, &[u8]); 3] = [
        (u32::from(CF_DIBV5.0), &v5),
        (u32::from(CF_DIB.0), &dib),
        (png_fmt, png),
    ];

    for attempt in 0..20u64 {
        unsafe {
            if OpenClipboard(None).is_err() {
                std::thread::sleep(std::time::Duration::from_millis(10 + attempt));
                continue;
            }
            let mut ok = EmptyClipboard().is_ok();
            for &(fmt, bytes) in &formats {
                if !ok {
                    break;
                }
                ok = match GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)) {
                    Ok(mem) => {
                        let ptr = GlobalLock(mem) as *mut u8;
                        if ptr.is_null() {
                            let _ = GlobalFree(Some(mem));
                            false
                        } else {
                            std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
                            let _ = GlobalUnlock(mem);
                            if SetClipboardData(fmt, Some(HANDLE(mem.0))).is_ok() {
                                true
                            } else {
                                let _ = GlobalFree(Some(mem));
                                false
                            }
                        }
                    }
                    Err(_) => false,
                };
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

#[cfg(windows)]
pub fn has_image() -> bool {
    use windows::Win32::System::DataExchange::{IsClipboardFormatAvailable, RegisterClipboardFormatW};
    use windows::Win32::System::Ole::{CF_BITMAP, CF_DIB};
    use windows::core::w;
    unsafe {
        let png_fmt = RegisterClipboardFormatW(w!("PNG"));
        IsClipboardFormatAvailable(png_fmt).is_ok()
            || IsClipboardFormatAvailable(u32::from(CF_DIB.0)).is_ok()
            || IsClipboardFormatAvailable(u32::from(CF_BITMAP.0)).is_ok()
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn write_png_bytes(_png: &[u8]) -> Result<(), String> {
    Err("剪贴板图像写入仅支持 Linux / Windows".to_owned())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn has_image() -> bool {
    false
}

#[cfg(target_os = "linux")]
pub fn write_text(text: &str) -> Result<(), String> {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let on_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
    let (program, args): (&str, &[&str]) = if on_wayland {
        ("wl-copy", &[])
    } else {
        ("xclip", &["-selection", "clipboard", "-i"])
    };

    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法启动 {program}：{e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .map_err(|e| format!("写入 {program} 失败：{e}"))?;
    }

    let status = child
        .wait()
        .map_err(|e| format!("等待 {program} 退出失败：{e}"))?;
    if !status.success() {
        return Err(format!("{program} 退出异常：{status}"));
    }
    Ok(())
}

#[cfg(windows)]
pub fn write_text(text: &str) -> Result<(), String> {
    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
    use windows::Win32::System::Ole::CF_UNICODETEXT;

    let mut utf16: Vec<u16> = text.encode_utf16().collect();
    utf16.push(0);
    let byte_len = utf16.len() * 2;

    for attempt in 0..20u64 {
        unsafe {
            if OpenClipboard(None).is_err() {
                std::thread::sleep(std::time::Duration::from_millis(10 + attempt));
                continue;
            }
            let ok = if EmptyClipboard().is_ok() {
                match GlobalAlloc(GMEM_MOVEABLE, byte_len) {
                    Ok(mem) => {
                        let ptr = GlobalLock(mem) as *mut u16;
                        if ptr.is_null() {
                            let _ = GlobalFree(Some(mem));
                            false
                        } else {
                            std::ptr::copy_nonoverlapping(utf16.as_ptr(), ptr, utf16.len());
                            let _ = GlobalUnlock(mem);
                            if SetClipboardData(u32::from(CF_UNICODETEXT.0), Some(HANDLE(mem.0))).is_ok() {
                                true
                            } else {
                                let _ = GlobalFree(Some(mem));
                                false
                            }
                        }
                    }
                    Err(_) => false,
                }
            } else {
                false
            };
            let _ = CloseClipboard();
            if ok {
                return Ok(());
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(10 + attempt));
    }
    Err("剪贴板被其他程序占用，写入文本失败".to_owned())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn write_text(_text: &str) -> Result<(), String> {
    Err("剪贴板文本写入仅支持 Linux / Windows".to_owned())
}
