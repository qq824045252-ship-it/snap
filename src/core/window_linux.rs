//! Monitor and window geometry detection on Linux desktops (Hyprland IPC).

use crate::model::DetectedWindow;
use serde_json::Value;
use std::process::Command;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FocusedMonitor {
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub logical_w: u32,
    pub logical_h: u32,
}

/// Active/focused monitor on Hyprland (where the cursor/focus currently is),
/// with logical geometry matching `hyprctl -j clients` coordinates.
pub fn focused_monitor() -> Option<FocusedMonitor> {
    if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_none() {
        return None;
    }
    let monitors = hyprctl_json("monitors")?;
    parse_focused_monitor(&monitors)
}

pub fn parse_focused_monitor(monitors: &Value) -> Option<FocusedMonitor> {
    let list = monitors.as_array()?;
    let m = list
        .iter()
        .find(|m| m["focused"].as_bool() == Some(true))
        .or_else(|| list.first())?;
    let name = m["name"].as_str()?.trim().to_owned();
    if name.is_empty() {
        return None;
    }
    let x = number(&m["x"]).unwrap_or(0.0).round() as i32;
    let y = number(&m["y"]).unwrap_or(0.0).round() as i32;
    let (logical_w, logical_h) = monitor_logical_size(m);
    Some(FocusedMonitor {
        name,
        x,
        y,
        logical_w,
        logical_h,
    })
}

fn monitor_logical_size(m: &Value) -> (u32, u32) {
    let scale = number(&m["scale"]).filter(|s| *s > 0.0).unwrap_or(1.0);
    let raw_w = number(&m["width"]).unwrap_or(0.0);
    let raw_h = number(&m["height"]).unwrap_or(0.0);
    let transform = m["transform"].as_i64().unwrap_or(0);
    let (eff_w, eff_h) = if transform % 2 != 0 {
        (raw_h, raw_w)
    } else {
        (raw_w, raw_h)
    };
    let lw = (eff_w / scale).round().max(1.0) as u32;
    let lh = (eff_h / scale).round().max(1.0) as u32;
    (lw, lh)
}

/// Visible windows of the captured monitor in capture pixel coordinates,
/// or `None` when not running under Hyprland (caller falls back to `xcap`).
pub fn collect_windows(
    mon_x: i32,
    mon_y: i32,
    mon_w: u32,
    mon_h: u32,
    img_w: u32,
    img_h: u32,
) -> Option<Vec<DetectedWindow>> {
    if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_none() {
        return None;
    }
    let monitors = hyprctl_json("monitors")?;
    let clients = hyprctl_json("clients")?;
    Some(extract_windows(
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
        let (lw, lh) = monitor_logical_size(monitor);
        (x - i64::from(mon_x)).abs()
            + (y - i64::from(mon_y)).abs()
            + (i64::from(lw) - i64::from(mon_w)).abs()
            + (i64::from(lh) - i64::from(mon_h)).abs()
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

pub fn extract_windows(
    monitors: &Value,
    clients: &Value,
    my_pid: u32,
    mon_x: i32,
    mon_y: i32,
    mon_w: u32,
    mon_h: u32,
    img_w: u32,
    img_h: u32,
) -> Vec<DetectedWindow> {
    let active_workspace = active_workspace_id(monitors, mon_x, mon_y, mon_w, mon_h);
    let sx = if mon_w > 0 { img_w as f64 / mon_w as f64 } else { 1.0 };
    let sy = if mon_h > 0 { img_h as f64 / mon_h as f64 } else { 1.0 };
    let Some(clients) = clients.as_array() else {
        return Vec::new();
    };

    let mut found: Vec<(i64, usize, DetectedWindow)> = Vec::new();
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
            DetectedWindow {
                x: x1.round() as f32,
                y: y1.round() as f32,
                width: cw.round() as f32,
                height: ch.round() as f32,
                title: label.to_owned(),
                app_name: class.to_owned(),
            },
        ));
    }

    found.sort_by_key(|(focus, index, _)| (*focus, *index));
    found.into_iter().map(|(_, _, win)| win).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hyprland_windows_scale_with_hi_dpi_and_skip_self() {
        let monitors = json!([
            { "name": "eDP-1", "x": 0, "y": 0, "width": 3200, "height": 2000, "scale": 2.0, "focused": true, "activeWorkspace": { "id": 1 } }
        ]);
        let clients = json!([
            { "mapped": true, "hidden": false, "at": [100, 50], "size": [600, 400], "workspace": { "id": 1 }, "class": "kitty", "title": "term", "pid": 10, "focusHistoryID": 0 },
            { "mapped": true, "hidden": false, "at": [0, 0], "size": [1600, 1000], "workspace": { "id": 1 }, "class": "nshsnap", "title": "self", "pid": 99, "focusHistoryID": 1 }
        ]);
        let out = extract_windows(&monitors, &clients, 99, 0, 0, 1600, 1000, 3200, 2000);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].x, 200.0);
        assert_eq!(out[0].y, 100.0);
        assert_eq!(out[0].width, 1200.0);
        assert_eq!(out[0].height, 800.0);
        assert_eq!(out[0].app_name, "kitty");
    }

    #[test]
    fn parses_focused_monitor_with_scale_and_rotation() {
        let monitors = json!([
            { "name": "eDP-1", "x": 0, "y": 0, "width": 3200, "height": 2000, "scale": 2.0, "transform": 0, "focused": false },
            { "name": "DP-1", "x": 1600, "y": 0, "width": 3840, "height": 2160, "scale": 1.5, "transform": 1, "focused": true }
        ]);
        let mon = parse_focused_monitor(&monitors).expect("focused monitor");
        assert_eq!(mon.name, "DP-1");
        assert_eq!(mon.x, 1600);
        assert_eq!(mon.y, 0);
        assert_eq!(mon.logical_w, 1440);
        assert_eq!(mon.logical_h, 2560);
    }
}
