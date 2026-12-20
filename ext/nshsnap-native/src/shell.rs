//! Windows file-type registration: what makes nshsnap a real image viewer
//! outside the app. The release runner (the exe `nsh package` writes) registers
//! itself for the `fileTypes` in nsh.json; this module adds the pieces that make
//! it listable under Settings > Default apps (a `RegisteredApplications` entry
//! with `Capabilities\FileAssociations`), reports which image types already
//! default to it, and opens the two system surfaces where the user makes it the
//! default.
//!
//! The development host (`nsh-app-…-windows-host.exe`) registers nothing: it
//! lives in `target\debug`, so leaving associations pointing there would break
//! double-click as soon as that build is replaced.

use nsh_core::prelude::*;

/// The system surfaces a file association lives in, exposed to TSX as `Shell`.
#[module]
pub struct Shell;

#[module]
impl Shell {
    /// Registers nshsnap for images under `HKEY_CURRENT_USER\Software\Classes`
    /// (Open With) and under Settings > Default apps, returning JSON
    /// `{"ok":true,"packaged":true,"exe":"…"}`. The development host answers
    /// `{"ok":false,"packaged":false,…}` and changes nothing.
    pub async fn register_image_app() -> String {
        imp::register()
    }

    /// Which image types currently open with nshsnap: JSON
    /// `{"ok":true,"packaged":…,"allDefault":…,"defaultFor":["png",…],"extensions":{…}}`.
    /// Reads the system's `UserChoice` for each type, so it follows whatever the
    /// user picked in Settings or in an Open With dialog.
    pub async fn image_defaults() -> String {
        imp::defaults()
    }

    /// Opens Settings' Default apps page for nshsnap, falling back to the page
    /// itself. Resolves with whether the system took the request.
    pub async fn open_default_apps() -> bool {
        imp::open_default_apps()
    }

    /// Opens the system's "Open with" picker for `file_path` (its "always use
    /// this app" choice sets the default for that one extension).
    pub async fn open_with(file_path: String) -> bool {
        imp::open_with(&file_path)
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use crate::json_escape;
    use std::ffi::c_void;
    use std::os::windows::process::CommandExt;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegEnumValueW, RegGetValueW,
        RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE,
        REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_SZ,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    /// What the Open With list and Settings show as the app's name.
    const APP_NAME: &str = "nshsnap";
    /// The app's own ProgID: one handler shared by every image type.
    const PROG_ID: &str = "nshsnap.image";
    const CAPABILITIES: &str = "Software\\nshsnap\\Capabilities";
    const REGISTERED_APPS: &str = "Software\\RegisteredApplications";
    /// The image types the app opens, without the dot.
    const EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "webp", "bmp", "gif"];
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn exe_path() -> Option<String> {
        std::env::current_exe()
            .ok()
            .map(|path| path.to_string_lossy().into_owned())
    }

    /// `nsh package` runs the app in its own exe; `nsh run` and `run.cmd`
    /// run a host under `target\debug`, which must not own associations.
    fn packaged() -> bool {
        exe_path()
            .map(|path| {
                let name = path
                    .split(|c| c == '\\' || c == '/')
                    .next_back()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                !name.contains("windows-host")
            })
            .unwrap_or(false)
    }

    fn set_value(subkey: &str, name: Option<&str>, text: &str) -> Result<(), String> {
        let subkey_wide = wide(subkey);
        let name_wide = name.map(wide);
        // REG_SZ is UTF-16 with a terminating NUL.
        let data: Vec<u8> = text
            .encode_utf16()
            .chain(std::iter::once(0))
            .flat_map(u16::to_le_bytes)
            .collect();
        unsafe {
            let mut key = HKEY::default();
            let status = RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                None,
                &mut key,
                None,
            );
            if status != ERROR_SUCCESS {
                return Err(format!("创建 {subkey} 失败（{}）", status.0));
            }
            let status = RegSetValueExW(
                key,
                name_wide
                    .as_ref()
                    .map(|value| PCWSTR(value.as_ptr()))
                    .unwrap_or(PCWSTR::null()),
                None,
                REG_SZ,
                Some(&data),
            );
            let _ = RegCloseKey(key);
            if status != ERROR_SUCCESS {
                return Err(format!("写入 {subkey} 失败（{}）", status.0));
            }
        }
        Ok(())
    }

    fn get_value(subkey: &str, name: Option<&str>) -> Option<String> {
        let subkey_wide = wide(subkey);
        let name_wide = name.map(wide);
        unsafe {
            let mut size = 0u32;
            let status = RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                name_wide
                    .as_ref()
                    .map(|value| PCWSTR(value.as_ptr()))
                    .unwrap_or(PCWSTR::null()),
                RRF_RT_REG_SZ,
                None,
                None,
                Some(&mut size),
            );
            if status != ERROR_SUCCESS || size == 0 {
                return None;
            }
            let mut buffer = vec![0u8; size as usize];
            let status = RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                name_wide
                    .as_ref()
                    .map(|value| PCWSTR(value.as_ptr()))
                    .unwrap_or(PCWSTR::null()),
                RRF_RT_REG_SZ,
                None,
                Some(buffer.as_mut_ptr() as *mut c_void),
                Some(&mut size),
            );
            if status != ERROR_SUCCESS {
                return None;
            }
            let units: Vec<u16> = buffer
                .chunks_exact(2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .take_while(|unit| *unit != 0)
                .collect();
            String::from_utf16(&units).ok()
        }
    }

    /// The command a ProgID's `shell\open` runs, so a ProgID counts as ours when
    /// it points at this exe (nsh's own runner registers one per type too).
    fn command_for(prog_id: &str) -> Option<String> {
        get_value(&format!("Software\\Classes\\{prog_id}\\shell\\open\\command"), None)
    }

    fn is_ours(prog_id: &str) -> bool {
        let Some(exe) = exe_path() else {
            return false;
        };
        command_for(prog_id)
            .map(|command| command.to_ascii_lowercase().contains(&exe.to_ascii_lowercase()))
            .unwrap_or(false)
    }

    /// The value names of one registry key, empty when it does not exist.
    fn value_names(subkey: &str) -> Vec<String> {
        let subkey_wide = wide(subkey);
        let mut names: Vec<String> = Vec::new();
        unsafe {
            let mut key = HKEY::default();
            if RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                None,
                KEY_READ,
                &mut key,
            ) != ERROR_SUCCESS
            {
                return names;
            }
            let mut index = 0u32;
            loop {
                let mut buffer = vec![0u16; 512];
                let mut length = buffer.len() as u32;
                let status = RegEnumValueW(
                    key,
                    index,
                    Some(PWSTR(buffer.as_mut_ptr())),
                    &mut length,
                    None,
                    None,
                    None,
                    None,
                );
                if status != ERROR_SUCCESS {
                    break;
                }
                names.push(String::from_utf16_lossy(&buffer[..length as usize]));
                index += 1;
            }
            let _ = RegCloseKey(key);
        }
        names
    }

    fn delete_value(subkey: &str, name: &str) {
        let subkey_wide = wide(subkey);
        let name_wide = wide(name);
        unsafe {
            let mut key = HKEY::default();
            if RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                None,
                KEY_WRITE,
                &mut key,
            ) == ERROR_SUCCESS
            {
                let _ = RegDeleteValueW(key, PCWSTR(name_wide.as_ptr()));
                let _ = RegCloseKey(key);
            }
        }
    }

    /// The ProgID the release runner registered for `ext` (its own fileTypes
    /// registration), found by the command it points at. Reusing it keeps the
    /// Open With list from showing nshsnap twice.
    fn runner_prog_id(ext: &str) -> Option<String> {
        value_names(&format!("Software\\Classes\\.{ext}\\OpenWithProgids"))
            .into_iter()
            .find(|prog_id| is_ours(prog_id))
    }

    /// The ProgID Windows currently opens `ext` with: the user's choice first,
    /// else the extension's own default.
    fn prog_id_for(ext: &str) -> Option<String> {
        get_value(
            &format!(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.{ext}\\UserChoice"
            ),
            Some("ProgId"),
        )
        .filter(|prog_id| !prog_id.is_empty())
        .or_else(|| {
            get_value(&format!("Software\\Classes\\.{ext}"), None).filter(|prog_id| !prog_id.is_empty())
        })
    }

    fn json_error(message: &str) -> String {
        format!(
            "{{\"ok\":false,\"packaged\":{},\"error\":\"{}\"}}",
            packaged(),
            json_escape(message)
        )
    }

    pub(super) fn register() -> String {
        if !packaged() {
            return "{\"ok\":false,\"packaged\":false,\"error\":\"开发宿主（target\\\\debug）不注册系统文件关联\"}"
                .to_owned();
        }
        let Some(exe) = exe_path() else {
            return json_error("找不到程序自身的路径");
        };

        let mut errors: Vec<String> = Vec::new();
        let mut write = |subkey: &str, name: Option<&str>, text: &str| {
            if let Err(error) = set_value(subkey, name, text) {
                errors.push(error);
            }
        };

        // A fallback ProgID of our own, used only where the release runner did
        // not register one (it does for the nsh.json fileTypes).
        write(&format!("Software\\Classes\\{PROG_ID}"), None, APP_NAME);
        write(
            &format!("Software\\Classes\\{PROG_ID}\\DefaultIcon"),
            None,
            &format!("\"{exe}\",0"),
        );
        write(
            &format!("Software\\Classes\\{PROG_ID}\\shell\\open\\command"),
            None,
            &format!("\"{exe}\" \"%1\""),
        );

        // One handler per type: the runner's when it is there, ours otherwise.
        // Ours is never added to OpenWithProgids: the runner already lists the
        // app for every declared type, and a second value would show nshsnap
        // twice in the Open With menu.
        let mut handlers: Vec<(&str, String)> = Vec::new();
        for ext in EXTENSIONS {
            // Drop the duplicate a previous build of this module added.
            delete_value(
                &format!("Software\\Classes\\.{ext}\\OpenWithProgids"),
                PROG_ID,
            );
            match runner_prog_id(ext) {
                Some(prog_id) => handlers.push((ext, prog_id)),
                None => handlers.push((ext, PROG_ID.to_owned())),
            }
        }
        // Right-clicking an image offers the app even before it is the default.
        let verb = "Software\\Classes\\SystemFileAssociations\\image\\shell\\nshsnap";
        write(verb, None, "用 nshsnap 打开");
        write(verb, Some("Icon"), &format!("\"{exe}\",0"));
        write(&format!("{verb}\\command"), None, &format!("\"{exe}\" \"%1\""));

        // Settings > Default apps lists apps registered here, with the types
        // they open, so the user can make nshsnap the image viewer once.
        write(CAPABILITIES, Some("ApplicationName"), APP_NAME);
        write(
            CAPABILITIES,
            Some("ApplicationDescription"),
            "本地看图、标注、OCR 与截图",
        );
        write(
            CAPABILITIES,
            Some("ApplicationIcon"),
            &format!("\"{exe}\",0"),
        );
        for (ext, prog_id) in &handlers {
            write(
                &format!("{CAPABILITIES}\\FileAssociations"),
                Some(&format!(".{ext}")),
                prog_id,
            );
        }
        write(REGISTERED_APPS, Some(APP_NAME), CAPABILITIES);

        if errors.is_empty() {
            format!("{{\"ok\":true,\"packaged\":true,\"exe\":\"{}\"}}", json_escape(&exe))
        } else {
            json_error(&errors.join("；"))
        }
    }

    pub(super) fn defaults() -> String {
        let exe = exe_path().unwrap_or_default();
        let mut ours: Vec<&str> = Vec::new();
        let mut details: Vec<String> = Vec::new();
        for ext in EXTENSIONS {
            let prog_id = prog_id_for(ext);
            let mine = prog_id.as_deref().map(is_ours).unwrap_or(false);
            if mine {
                ours.push(ext);
            }
            details.push(format!(
                "\"{ext}\":{{\"progId\":\"{}\",\"ours\":{mine}}}",
                prog_id.as_deref().map(json_escape).unwrap_or_default()
            ));
        }
        format!(
            "{{\"ok\":true,\"packaged\":{},\"exe\":\"{}\",\"allDefault\":{},\"defaultFor\":[{}],\"extensions\":{{{}}}}}",
            packaged(),
            json_escape(&exe),
            ours.len() == EXTENSIONS.len(),
            ours.iter()
                .map(|ext| format!("\"{ext}\""))
                .collect::<Vec<_>>()
                .join(","),
            details.join(",")
        )
    }

    fn shell_open(target: &str) -> bool {
        let operation = wide("open");
        let file = wide(target);
        unsafe {
            let result = ShellExecuteW(
                None,
                PCWSTR(operation.as_ptr()),
                PCWSTR(file.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            );
            result.0 as isize > 32
        }
    }

    pub(super) fn open_default_apps() -> bool {
        if shell_open("ms-settings:defaultapps?registeredAppUser=nshsnap") {
            return true;
        }
        shell_open("ms-settings:defaultapps")
    }

    pub(super) fn open_with(path: &str) -> bool {
        // The shell's own "Open with" dialog (the one that offers "always use
        // this app"), owned by an independent process so it comes to the front
        // instead of behind the image viewer.
        std::process::Command::new("rundll32.exe")
            .arg("shell32.dll,OpenAs_RunDLL")
            .arg(path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .is_ok()
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use crate::json_escape;
    use std::path::PathBuf;
    use std::process::Command;

    const DESKTOP_ID: &str = "dev.nshsnap.desktop";
    const IMAGE_MIMES: [&str; 5] = [
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/bmp",
        "image/gif",
    ];

    fn exe_path() -> Option<PathBuf> {
        std::env::current_exe().ok()
    }

    fn applications_dir() -> Option<PathBuf> {
        let home = std::env::var_os("HOME")?;
        Some(PathBuf::from(home).join(".local/share/applications"))
    }

    fn desktop_file() -> Option<PathBuf> {
        Some(applications_dir()?.join(DESKTOP_ID))
    }

    pub(super) fn register() -> String {
        let Some(exe) = exe_path() else {
            return json_error("找不到当前可执行文件路径");
        };
        let Some(dir) = applications_dir() else {
            return json_error("无法确定 HOME 目录");
        };
        if let Err(error) = std::fs::create_dir_all(&dir) {
            return json_error(&format!("创建应用目录失败：{error}"));
        }
        let Some(path) = desktop_file() else {
            return json_error("无法确定 .desktop 路径");
        };
        let exe_str = exe.to_string_lossy().replace('"', "\\\"");
        // Quote only when needed: xdg-mime's Exec check takes an unquoted
        // absolute path; a quoted one makes `xdg-mime query default` ignore
        // the entry even when the file exists.
        let exec_path = if exe_str.chars().any(char::is_whitespace) {
            format!("\"{exe_str}\"")
        } else {
            exe_str
        };
        let mimes = IMAGE_MIMES.join(";");
        let contents = format!(
            "[Desktop Entry]\nType=Application\nName=nshsnap\nComment=本地看图、标注、OCR 与截图\nExec={exec_path} %F\nIcon=image-x-generic\nTerminal=false\nCategories=Graphics;Viewer;\nMimeType={mimes};\nNoDisplay=false\nStartupNotify=true\n"
        );
        if let Err(error) = std::fs::write(&path, contents) {
            return json_error(&format!("写入 {} 失败：{error}", path.display()));
        }
        let _ = Command::new("update-desktop-database")
            .arg(&dir)
            .output();
        format!(
            "{{\"ok\":true,\"packaged\":true,\"exe\":\"{}\"}}",
            json_escape(&exe.to_string_lossy())
        )
    }

    pub(super) fn defaults() -> String {
        let mut ours: Vec<&str> = Vec::new();
        let mut details: Vec<String> = Vec::new();
        for mime in IMAGE_MIMES {
            let mine = Command::new("xdg-mime")
                .args(["query", "default", mime])
                .output()
                .map(|output| {
                    output.status.success()
                        && String::from_utf8_lossy(&output.stdout).trim() == DESKTOP_ID
                })
                .unwrap_or(false);
            if mine {
                ours.push(mime);
            }
            details.push(format!(
                "\"{}\":{{\"desktop\":\"{}\",\"ours\":{mine}}}",
                mime, DESKTOP_ID
            ));
        }
        let packaged = exe_path().is_some();
        format!(
            "{{\"ok\":true,\"packaged\":{packaged},\"allDefault\":{},\"defaultFor\":[{}],\"extensions\":{{{}}}}}",
            ours.len() == IMAGE_MIMES.len(),
            ours.iter()
                .map(|mime| format!("\"{mime}\""))
                .collect::<Vec<_>>()
                .join(","),
            details.join(",")
        )
    }

    fn make_default() -> bool {
        let mut command = Command::new("xdg-mime");
        command.arg("default").arg(DESKTOP_ID);
        for mime in IMAGE_MIMES {
            command.arg(mime);
        }
        command
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    pub(super) fn open_default_apps() -> bool {
        make_default()
    }

    pub(super) fn open_with(_path: &str) -> bool {
        make_default()
    }

    fn json_error(message: &str) -> String {
        format!(
            "{{\"ok\":false,\"packaged\":false,\"error\":\"{}\"}}",
            json_escape(message)
        )
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
mod imp {
    pub(super) fn register() -> String {
        "{\"ok\":false,\"packaged\":false,\"error\":\"文件关联目前只在 Windows / Linux 上注册\"}".to_owned()
    }

    pub(super) fn defaults() -> String {
        "{\"ok\":true,\"packaged\":false,\"allDefault\":false,\"defaultFor\":[],\"extensions\":{}}"
            .to_owned()
    }

    pub(super) fn open_default_apps() -> bool {
        false
    }

    pub(super) fn open_with(_path: &str) -> bool {
        false
    }
}
