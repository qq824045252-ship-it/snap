//! Unified GPU canvas rendering helpers for both CaptureOverlay and MainStage.
//!
//! All backdrop textures, scrim quads, selection handles, vector annotations, and
//! mosaic patches are painted directly on the GPU via GPUI primitives (zero full-screen
//! CPU rasterization or Cairo tile churn).

use crate::model::{Annotation, Preset, Pt, Rect, Tool};
use gpui_kit::*;
use image::RgbaImage;
use std::sync::Arc;

/// Convert an `RgbaImage` into a GPU-resident `gpui_kit::RenderImage` (BGRA byte order).
pub fn rgba_to_render_image(rgba: &RgbaImage) -> Arc<RenderImage> {
    let mut bgra = rgba.clone();
    for pixel in bgra.pixels_mut() {
        pixel.0.swap(0, 2);
    }
    Arc::new(RenderImage::new(vec![image::Frame::new(bgra)]))
}

/// Parse `#RRGGBB` hex string into `Hsla` with an explicit alpha override.
pub fn parse_hex_color(hex: &str, alpha: f32) -> Hsla {
    let cleaned = hex.trim().trim_start_matches('#');
    let rgb_val = u32::from_str_radix(cleaned, 16).unwrap_or(0xff3b30);
    let mut c: Hsla = rgb(rgb_val).into();
    c.a = alpha.clamp(0.0, 1.0);
    c
}

/// Paint 4 GPU quads forming a dimmed scrim around `hole` (or full-screen scrim if `None`),
/// plus selection border and 8 resize handles.
pub fn paint_scrim_and_selection(
    bounds: Bounds<Pixels>,
    hole: Option<Rect>,
    is_selection: bool,
    sx: f32,
    sy: f32,
    window: &mut Window,
) {
    let scrim_color = hsla(0.0, 0.0, 0.0, 0.45);
    let ox = bounds.origin.x;
    let oy = bounds.origin.y;
    let bw = bounds.size.width;
    let bh = bounds.size.height;

    let Some(rect) = hole else {
        window.paint_quad(fill(bounds, scrim_color));
        return;
    };

    let rx = (rect.x * sx).clamp(0.0, f32::from(bw));
    let ry = (rect.y * sy).clamp(0.0, f32::from(bh));
    let rw = (rect.width * sx).clamp(0.0, f32::from(bw) - rx);
    let rh = (rect.height * sy).clamp(0.0, f32::from(bh) - ry);

    // Top scrim
    if ry > 0.0 {
        window.paint_quad(fill(
            Bounds::new(point(ox, oy), size(bw, px(ry))),
            scrim_color,
        ));
    }
    // Bottom scrim
    let bottom_y = ry + rh;
    if bottom_y < f32::from(bh) {
        window.paint_quad(fill(
            Bounds::new(point(ox, oy + px(bottom_y)), size(bw, bh - px(bottom_y))),
            scrim_color,
        ));
    }
    // Left scrim
    if rx > 0.0 && rh > 0.0 {
        window.paint_quad(fill(
            Bounds::new(point(ox, oy + px(ry)), size(px(rx), px(rh))),
            scrim_color,
        ));
    }
    // Right scrim
    let right_x = rx + rw;
    if right_x < f32::from(bw) && rh > 0.0 {
        window.paint_quad(fill(
            Bounds::new(point(ox + px(right_x), oy + px(ry)), size(bw - px(right_x), px(rh))),
            scrim_color,
        ));
    }

    // Selection / hover border
    let sel_bounds = Bounds::new(point(ox + px(rx), oy + px(ry)), size(px(rw), px(rh)));
    let border_color = if is_selection {
        rgb(0x3b82f6)
    } else {
        rgb(0x60a5fa)
    };
    window.paint_quad(outline(sel_bounds, border_color, BorderStyle::Solid));

    // 8 resize handles on active selection
    if is_selection && rw >= 8.0 && rh >= 8.0 {
        let hs = 8.0f32;
        let half = hs * 0.5;
        let handles = [
            (rx, ry),
            (rx + rw * 0.5, ry),
            (rx + rw, ry),
            (rx + rw, ry + rh * 0.5),
            (rx + rw, ry + rh),
            (rx + rw * 0.5, ry + rh),
            (rx, ry + rh),
            (rx, ry + rh * 0.5),
        ];
        for (hx, hy) in handles {
            let hb = Bounds::new(
                point(ox + px(hx - half), oy + px(hy - half)),
                size(px(hs), px(hs)),
            );
            window.paint_quad(fill(hb, rgb(0xffffff)));
            window.paint_quad(outline(hb, border_color, BorderStyle::Solid));
        }
    }
}

/// Paint one vector annotation directly via GPUI `PathBuilder` in window coordinates.
pub fn paint_annotation(
    ann: &Annotation,
    origin: Point<Pixels>,
    sx: f32,
    sy: f32,
    window: &mut Window,
) {
    if ann.points.is_empty() {
        return;
    }
    let to_win = |p: Pt| point(origin.x + px(p.x * sx), origin.y + px(p.y * sy));
    let lw = (ann.width * sx.min(sy)).max(1.5);

    match ann.tool {
        Tool::Pen => {
            if ann.points.len() < 2 {
                return;
            }
            let alpha = if ann.preset == Some(Preset::Soft) { 0.5 } else { 1.0 };
            let color = parse_hex_color(&ann.color, alpha);
            let mut pb = PathBuilder::stroke(px(lw));
            pb.move_to(to_win(ann.points[0]));
            for &pt in &ann.points[1..] {
                pb.line_to(to_win(pt));
            }
            if let Ok(path) = pb.build() {
                window.paint_path(path, color);
            }
        }
        Tool::Highlight => {
            if ann.points.len() < 2 {
                return;
            }
            if ann.preset == Some(Preset::Block) {
                let p0 = ann.points[0];
                let p1 = *ann.points.last().unwrap_or(&p0);
                let x = p0.x.min(p1.x) * sx;
                let y = p0.y.min(p1.y) * sy;
                let w = (p1.x - p0.x).abs() * sx;
                let h = (p1.y - p0.y).abs() * sy;
                window.paint_quad(fill(
                    Bounds::new(point(origin.x + px(x), origin.y + px(y)), size(px(w), px(h))),
                    parse_hex_color(&ann.color, 0.28),
                ));
            } else {
                let color = parse_hex_color(&ann.color, 0.32);
                let mut pb = PathBuilder::stroke(px(lw * 4.0));
                pb.move_to(to_win(ann.points[0]));
                for &pt in &ann.points[1..] {
                    pb.line_to(to_win(pt));
                }
                if let Ok(path) = pb.build() {
                    window.paint_path(path, color);
                }
            }
        }
        Tool::Rect => {
            if ann.points.len() < 2 {
                return;
            }
            let p0 = ann.points[0];
            let p1 = ann.points[1];
            let x = p0.x.min(p1.x) * sx;
            let y = p0.y.min(p1.y) * sy;
            let w = (p1.x - p0.x).abs() * sx;
            let h = (p1.y - p0.y).abs() * sy;
            if w < 1.0 || h < 1.0 {
                return;
            }
            if ann.preset == Some(Preset::Filled) {
                window.paint_quad(fill(
                    Bounds::new(point(origin.x + px(x), origin.y + px(y)), size(px(w), px(h))),
                    parse_hex_color(&ann.color, 0.25),
                ));
            }
            let mut pb = if ann.preset == Some(Preset::DashedRect) {
                PathBuilder::stroke(px(lw)).dash_array(&[px(8.0), px(5.0)])
            } else {
                PathBuilder::stroke(px(lw))
            };
            pb.move_to(point(origin.x + px(x), origin.y + px(y)));
            pb.line_to(point(origin.x + px(x + w), origin.y + px(y)));
            pb.line_to(point(origin.x + px(x + w), origin.y + px(y + h)));
            pb.line_to(point(origin.x + px(x), origin.y + px(y + h)));
            pb.close();
            if let Ok(path) = pb.build() {
                window.paint_path(path, parse_hex_color(&ann.color, 1.0));
            }
        }
        Tool::Ellipse => {
            if ann.points.len() < 2 {
                return;
            }
            let p0 = ann.points[0];
            let p1 = ann.points[1];
            let cx = (p0.x + p1.x) * 0.5 * sx;
            let cy = (p0.y + p1.y) * 0.5 * sy;
            let rx = ((p1.x - p0.x).abs() * 0.5 * sx).max(1.0);
            let ry = ((p1.y - p0.y).abs() * 0.5 * sy).max(1.0);
            let segments = 36;
            let mut pb = PathBuilder::stroke(px(lw));
            for i in 0..=segments {
                let theta = (i as f32 / segments as f32) * std::f32::consts::TAU;
                let p = point(
                    origin.x + px(cx + rx * theta.cos()),
                    origin.y + px(cy + ry * theta.sin()),
                );
                if i == 0 {
                    pb.move_to(p);
                } else {
                    pb.line_to(p);
                }
            }
            pb.close();
            if let Ok(path) = pb.build() {
                window.paint_path(path, parse_hex_color(&ann.color, 1.0));
            }
        }
        Tool::Arrow => {
            if ann.points.len() < 2 {
                return;
            }
            let p0 = to_win(ann.points[0]);
            let p1 = to_win(ann.points[1]);
            let color = parse_hex_color(&ann.color, 1.0);
            let dashed = matches!(ann.preset, Some(Preset::Dashed | Preset::DashedArrow));
            let mut pb = if dashed {
                PathBuilder::stroke(px(lw)).dash_array(&[px(8.0), px(5.0)])
            } else {
                PathBuilder::stroke(px(lw))
            };
            pb.move_to(p0);
            pb.line_to(p1);
            if let Ok(path) = pb.build() {
                window.paint_path(path, color);
            }
            // Arrowhead at p1 unless preset is plain line/dashed; Double adds one at p0.
            let draw_head = |tip: Point<Pixels>, from: Point<Pixels>, window: &mut Window| {
                let dx = f32::from(tip.x - from.x);
                let dy = f32::from(tip.y - from.y);
                let angle = dy.atan2(dx);
                let head = (lw * 4.0).clamp(10.0, 22.0);
                let spread = 0.45f32;
                let left = point(
                    tip.x - px(head * (angle - spread).cos()),
                    tip.y - px(head * (angle - spread).sin()),
                );
                let right = point(
                    tip.x - px(head * (angle + spread).cos()),
                    tip.y - px(head * (angle + spread).sin()),
                );
                let mut hb = PathBuilder::fill();
                hb.move_to(tip);
                hb.line_to(left);
                hb.line_to(right);
                hb.close();
                if let Ok(path) = hb.build() {
                    window.paint_path(path, color);
                }
            };
            if !matches!(ann.preset, Some(Preset::Line | Preset::Dashed)) {
                draw_head(p1, p0, window);
            }
            if ann.preset == Some(Preset::Double) {
                draw_head(p0, p1, window);
            }
        }
        Tool::Step => {
            // Drawn as a GPUI badge div in capture_overlay (circle + number),
            // matching the exported 5x7 bitmap badge.
        }
        Tool::Dot => {
            let center = to_win(ann.points[0]);
            let r = (lw * 2.0).clamp(5.0, 14.0);
            let mut pb = PathBuilder::fill();
            let segments = 20;
            for i in 0..=segments {
                let theta = (i as f32 / segments as f32) * std::f32::consts::TAU;
                let p = point(center.x + px(r * theta.cos()), center.y + px(r * theta.sin()));
                if i == 0 {
                    pb.move_to(p);
                } else {
                    pb.line_to(p);
                }
            }
            pb.close();
            if let Ok(path) = pb.build() {
                window.paint_path(path, parse_hex_color(&ann.color, 1.0));
            }
        }
        Tool::Mosaic => {
            // Live mosaic patches are rendered as GPU `img(RenderImage)` layers;
            // paint a lightweight dashed placeholder while dragging draft.
            if ann.points.len() >= 2 {
                let p0 = ann.points[0];
                let p1 = ann.points[1];
                let x = p0.x.min(p1.x) * sx;
                let y = p0.y.min(p1.y) * sy;
                let w = (p1.x - p0.x).abs() * sx;
                let h = (p1.y - p0.y).abs() * sy;
                if w >= 2.0 && h >= 2.0 {
                    let mut pb = PathBuilder::stroke(px(1.5)).dash_array(&[px(5.0), px(4.0)]);
                    pb.move_to(point(origin.x + px(x), origin.y + px(y)));
                    pb.line_to(point(origin.x + px(x + w), origin.y + px(y)));
                    pb.line_to(point(origin.x + px(x + w), origin.y + px(y + h)));
                    pb.line_to(point(origin.x + px(x), origin.y + px(y + h)));
                    pb.close();
                    if let Ok(path) = pb.build() {
                        window.paint_path(path, hsla(0.0, 0.0, 1.0, 0.85));
                    }
                }
            }
        }
        Tool::Text => {
            // Text annotation editing is wired in Phase 3 via GPUI TextSystem / Input.
        }
    }
}
