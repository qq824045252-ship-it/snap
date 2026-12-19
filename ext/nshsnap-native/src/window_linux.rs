//! Window geometry detection on Linux desktops.
//!
//! `xcap::Window::all()` only understands X11's `_NET_CLIENT_LIST_STACKING`.
//! Under a Wayland compositor that list holds at best the XWayland clients, so
//! native Wayland windows are invisible to it and the capture overlay has
//! nothing to snap to. Hyprland exposes its clients (native and XWayland) with
//! positions, workspaces and focus order over `hyprctl`; read that instead.
//! X11 sessions (and Wayland compositors without an IPC we speak) keep using
//! the cross-platform xcap path in `lib.rs`.

use serde_json::Value;
use std::process::Command;

/// Visible windows of the primary monitor, in capture pixel coordinates, or
/// `None` when this isn't a Hyprland session (caller falls back to xcap).
pub(crate) fn collect_windows(
    mon_x: i32,
    mon_y: i32,
    mon_w: u32,
    mon_h: u32,
    img_w: u32,
    img_h: u32,
) -> Option<String> {
    if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_none() {
        return None;
    }
    let monitors = hyprctl_json("monitors")?;
    let clients = hyprctl_json("clients")?;
    Some(render_windows(
        &monitors,
        &clients,
        std::process::id(),
        mon_x,
        mon_y,
        mon_w,
        mon_h,
        img_w,
        img_h,
    ))
}

fn hyprctl_json(what: &str) -> Option<Value> {
    let output = Command::new("hyprctl").args(["-j", what]).output().ok()?;
    if !output.status.success() {
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

/// The id of the active workspace on the monitor being captured. The passed
/// rectangle comes from xcap in the same logical layout coordinates Hyprland
/// reports, so the closest monitor is the one on screen.
fn active_workspace_id(
    monitors: &Value,
    mon_x: i32,
    mon_y: i32,
    mon_w: u32,
    mon_h: u32,
) -> Option<i64> {
    let list = monitors.as_array()?;
    let monitor = list.iter().min_by_key(|monitor| {
        let x = number(&monitor["x"]).unwrap_or(0.0) as i64;
        let y = number(&monitor["y"]).unwrap_or(0.0) as i64;
        let w = number(&monitor["width"]).unwrap_or(0.0) as i64;
        let h = number(&monitor["height"]).unwrap_or(0.0) as i64;
        (x - i64::from(mon_x)).abs()
            + (y - i64::from(mon_y)).abs()
            + (w - i64::from(mon_w)).abs()
            + (h - i64::from(mon_h)).abs()
    })?;
    monitor["activeWorkspace"]["id"].as_i64()
}

fn number(value: &Value) -> Option<f64> {
    value.as_f64().or_else(|| value.as_i64().map(|n| n as f64))
}

fn pair(value: &Value) -> Option<(f64, f64)> {
    let values = value.as_array()?;
    Some((number(values.first()?)?, number(values.get(1)?)?))
}

fn render_windows(
    monitors: &Value,
    clients: &Value,
    my_pid: u32,
    mon_x: i32,
    mon_y: i32,
    mon_w: u32,
    mon_h: u32,
    img_w: u32,
    img_h: u32,
) -> String {
    let active_workspace = active_workspace_id(monitors, mon_x, mon_y, mon_w, mon_h);
    let sx = if mon_w > 0 { img_w as f64 / mon_w as f64 } else { 1.0 };
    let sy = if mon_h > 0 { img_h as f64 / mon_h as f64 } else { 1.0 };
    let Some(clients) = clients.as_array() else {
        return String::new();
    };

    // Top-most first: in Hyprland the most recently focused window sits above
    // the rest, and focusHistoryID 0 is the focused window.
    let mut found: Vec<(i64, usize, String)> = Vec::new();
    for (index, client) in clients.iter().enumerate() {
        if client["mapped"].as_bool() == Some(false) || client["hidden"].as_bool() == Some(true) {
            continue;
        }
        if client["pid"].as_u64() == Some(u64::from(my_pid)) {
            continue;
        }
        let pinned = client["pinned"].as_bool().unwrap_or(false);
        if let Some(workspace) = active_workspace {
            if client["workspace"]["id"].as_i64() != Some(workspace) && !pinned {
                continue;
            }
        }
        let Some((wx, wy)) = pair(&client["at"]) else {
            continue;
        };
        let Some((ww, wh)) = pair(&client["size"]) else {
            continue;
        };
        if ww < 24.0 || wh < 24.0 {
            continue;
        }

        let title = client["title"].as_str().unwrap_or("").trim();
        let class = client["class"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                client["initialClass"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or("");
        if title.eq_ignore_ascii_case("Desktop")
            || title.eq_ignore_ascii_case("Program Manager")
        {
            continue;
        }

        let x1 = ((wx - f64::from(mon_x)) * sx).clamp(0.0, f64::from(img_w));
        let y1 = ((wy - f64::from(mon_y)) * sy).clamp(0.0, f64::from(img_h));
        let x2 = ((wx + ww - f64::from(mon_x)) * sx).clamp(0.0, f64::from(img_w));
        let y2 = ((wy + wh - f64::from(mon_y)) * sy).clamp(0.0, f64::from(img_h));
        let cw = x2 - x1;
        let ch = y2 - y1;
        if cw < 24.0 || ch < 24.0 {
            continue;
        }

        let label = if !title.is_empty() {
            title
        } else if !class.is_empty() {
            class
        } else {
            "窗口"
        };

        let focus = client["focusHistoryID"].as_i64().unwrap_or(i64::MAX);
        let order = if focus < 0 { i64::MAX } else { focus };
        found.push((
            order,
            index,
            format!(
                "{{\"x\":{:.0},\"y\":{:.0},\"width\":{:.0},\"height\":{:.0},\"title\":\"{}\",\"appName\":\"{}\"}}",
                x1,
                y1,
                cw,
                ch,
                crate::json_escape(label),
                crate::json_escape(class)
            ),
        ));
    }

    found.sort_by_key(|(focus, index, _)| (*focus, *index));
    found
        .into_iter()
        .map(|(_, _, json)| json)
        .collect::<Vec<_>>()
        .join(",")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn monitors() -> Value {
        json!([
            {
                "id": 2,
                "name": "HDMI-A-1",
                "x": 0,
                "y": 0,
                "width": 2560,
                "height": 1440,
                "scale": 1.0,
                "focused": true,
                "activeWorkspace": { "id": 11, "name": "11" }
            }
        ])
    }

    fn clients() -> Value {
        json!([
            {
                "mapped": true,
                "hidden": false,
                "at": [12, 38],
                "size": [1261, 1390],
                "workspace": { "id": 11 },
                "class": "google-chrome",
                "title": "Gemini",
                "pid": 2699,
                "pinned": false,
                "focusHistoryID": 0
            },
            {
                "mapped": true,
                "hidden": false,
                "at": [1287, 38],
                "size": [1261, 1390],
                "workspace": { "id": 11 },
                "class": "mybuddy",
                "title": "MyBuddy",
                "pid": 3036,
                "pinned": false,
                "focusHistoryID": 1
            },
            {
                "mapped": true,
                "hidden": false,
                "at": [0, 0],
                "size": [2560, 1440],
                "workspace": { "id": 15 },
                "class": "other-workspace",
                "title": "Not visible here",
                "pid": 4000,
                "pinned": false,
                "focusHistoryID": 2
            },
            {
                "mapped": true,
                "hidden": false,
                "at": [0, 0],
                "size": [2560, 1440],
                "workspace": { "id": 11 },
                "class": "nshsnap",
                "title": "Self",
                "pid": 777,
                "pinned": false,
                "focusHistoryID": 3
            }
        ])
    }

    #[test]
    fn hyprland_windows_map_to_capture_pixels_and_skip_other_workspaces() {
        let json = render_windows(&monitors(), &clients(), 777, 0, 0, 2560, 1440, 2560, 1440);
        assert_eq!(
            json,
            "{\"x\":12,\"y\":38,\"width\":1261,\"height\":1390,\"title\":\"Gemini\",\"appName\":\"google-chrome\"},\
             {\"x\":1287,\"y\":38,\"width\":1261,\"height\":1390,\"title\":\"MyBuddy\",\"appName\":\"mybuddy\"}"
        );
    }

    #[test]
    fn hyprland_windows_scale_with_hi_dpi_and_offset_primary_monitor() {
        let monitors = json!([
            { "x": 2560, "y": 0, "width": 1280, "height": 720, "activeWorkspace": { "id": 3 } },
            { "x": 0, "y": 0, "width": 2560, "height": 1440, "activeWorkspace": { "id": 11 } }
        ]);
        let clients = json!([{
            "mapped": true,
            "hidden": false,
            "at": [2560 + 128, 72],
            "size": [640, 360],
            "workspace": { "id": 3 },
            "class": "kitty",
            "title": "term",
            "pid": 1,
            "focusHistoryID": 0
        }]);
        let json = render_windows(&monitors, &clients, 2, 2560, 0, 1280, 720, 2560, 1440);
        assert_eq!(
            json,
            "{\"x\":256,\"y\":144,\"width\":1280,\"height\":720,\"title\":\"term\",\"appName\":\"kitty\"}"
        );
    }
}
