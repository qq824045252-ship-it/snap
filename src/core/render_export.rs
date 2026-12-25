//! Pure-Rust annotation rasterizer that burns mosaics and vector annotations
//! directly into cropped RGBA screenshots before clipboard copy or PNG save.

use crate::core::geometry::{mosaic_regions, normalize_rect};
use crate::core::image_fx;
use crate::model::{Annotation, Preset, Pt, Rect, Tool};
use image::{Rgba, RgbaImage};
use std::f32::consts::TAU;

/// Composite all annotations (mosaics/blur first, highlights next, crisp vector
/// annotations on top) onto `cropped` whose top-left corresponds to `(area.x, area.y)`.
pub fn composite_annotations(
    cropped: &mut RgbaImage,
    area: Rect,
    annotations: &[Annotation],
    ui_scale: f32,
) {
    // 1. Pixel-level mosaic/blur regions in crop-local coordinates
    let mut regions = mosaic_regions(annotations);
    for r in &mut regions {
        r.rect.x -= area.x;
        r.rect.y -= area.y;
    }
    image_fx::apply_regions(cropped, &regions);

    // 2. Translucent highlights under solid strokes
    for ann in annotations {
        if ann.tool == Tool::Highlight {
            rasterize_annotation(cropped, area, ann, ui_scale);
        }
    }

    // 3. Solid vector annotations & step badges on top
    for ann in annotations {
        if !matches!(ann.tool, Tool::Mosaic | Tool::Highlight) {
            rasterize_annotation(cropped, area, ann, ui_scale);
        }
    }
}

fn rasterize_annotation(img: &mut RgbaImage, area: Rect, ann: &Annotation, ui_scale: f32) {
    if ann.points.is_empty() {
        return;
    }
    let to_local = |p: Pt| Pt::new(p.x - area.x, p.y - area.y);
    // Alpha matches the preview in canvas.rs: highlight 0.32, soft pen 0.5.
    let alpha = match ann.tool {
        Tool::Highlight => 82,
        Tool::Pen if ann.preset == Some(Preset::Soft) => 128,
        _ => 255,
    };
    let color = parse_hex_color(&ann.color, alpha);
    let radius = (ann.width.max(1.0) * 0.5).max(0.75);

    match ann.tool {
        Tool::Arrow => {
            if ann.points.len() >= 2 {
                let p0 = to_local(ann.points[0]);
                let p1 = to_local(*ann.points.last().unwrap());
                let dashed = matches!(ann.preset, Some(Preset::Dashed | Preset::DashedArrow));
                let head_at_end = !matches!(ann.preset, Some(Preset::Line | Preset::Dashed));
                let head_at_start = ann.preset == Some(Preset::Double);
                draw_arrow_with(
                    img,
                    p0,
                    p1,
                    radius,
                    color,
                    dashed,
                    head_at_end,
                    head_at_start,
                );
            }
        }
        Tool::Rect => {
            if ann.points.len() >= 2 {
                let r = normalize_rect(to_local(ann.points[0]), to_local(*ann.points.last().unwrap()));
                let tl = Pt::new(r.x, r.y);
                let tr = Pt::new(r.right(), r.y);
                let br = Pt::new(r.right(), r.bottom());
                let bl = Pt::new(r.x, r.bottom());
                draw_segment(img, tl, tr, radius, color);
                draw_segment(img, tr, br, radius, color);
                draw_segment(img, br, bl, radius, color);
                draw_segment(img, bl, tl, radius, color);
            }
        }
        Tool::Ellipse => {
            if ann.points.len() >= 2 {
                let r = normalize_rect(to_local(ann.points[0]), to_local(*ann.points.last().unwrap()));
                draw_ellipse_outline(img, r, radius, color);
            }
        }
        Tool::Pen | Tool::Highlight => {
            let stroke_r = if ann.tool == Tool::Highlight {
                (ann.width * 2.0).max(6.0)
            } else {
                radius
            };
            if ann.points.len() == 1 {
                draw_disc(img, to_local(ann.points[0]), stroke_r, color);
            } else {
                for pair in ann.points.windows(2) {
                    draw_segment(img, to_local(pair[0]), to_local(pair[1]), stroke_r, color);
                }
            }
        }
        Tool::Dot => {
            let p = to_local(ann.points[0]);
            draw_disc(img, p, (ann.width * 2.0).clamp(5.0, 14.0), color);
        }
        Tool::Step => {
            let p = to_local(ann.points[0]);
            let num = ann.step.unwrap_or(1);
            draw_step_badge(img, p, num, color, ui_scale);
        }
        Tool::Mosaic | Tool::Text => {}
    }
}

pub fn parse_hex_color(hex: &str, alpha: u8) -> Rgba<u8> {
    let s = hex.trim().trim_start_matches('#');
    if s.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&s[0..2], 16),
            u8::from_str_radix(&s[2..4], 16),
            u8::from_str_radix(&s[4..6], 16),
        ) {
            return Rgba([r, g, b, alpha]);
        }
    }
    Rgba([255, 59, 48, alpha])
}

#[inline]
fn blend_pixel(img: &mut RgbaImage, x: i32, y: i32, src: Rgba<u8>) {
    if x < 0 || y < 0 {
        return;
    }
    let (ux, uy) = (x as u32, y as u32);
    if ux >= img.width() || uy >= img.height() {
        return;
    }
    let sa = src[3] as u32;
    if sa == 0 {
        return;
    }
    if sa == 255 {
        img.put_pixel(ux, uy, src);
        return;
    }
    let dst = img.get_pixel(ux, uy);
    let inv = 255 - sa;
    let out_r = ((src[0] as u32 * sa + dst[0] as u32 * inv + 127) / 255) as u8;
    let out_g = ((src[1] as u32 * sa + dst[1] as u32 * inv + 127) / 255) as u8;
    let out_b = ((src[2] as u32 * sa + dst[2] as u32 * inv + 127) / 255) as u8;
    let out_a = (sa + (dst[3] as u32 * inv + 127) / 255).min(255) as u8;
    img.put_pixel(ux, uy, Rgba([out_r, out_g, out_b, out_a]));
}

fn draw_disc(img: &mut RgbaImage, center: Pt, radius: f32, color: Rgba<u8>) {
    let r_ceil = radius.ceil() as i32;
    let cx = center.x.round() as i32;
    let cy = center.y.round() as i32;
    let r2 = radius * radius;
    for dy in -r_ceil..=r_ceil {
        for dx in -r_ceil..=r_ceil {
            let d2 = (dx * dx + dy * dy) as f32;
            if d2 <= r2 {
                blend_pixel(img, cx + dx, cy + dy, color);
            }
        }
    }
}

fn draw_segment(img: &mut RgbaImage, a: Pt, b: Pt, radius: f32, color: Rgba<u8>) {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let dist = dx.hypot(dy);
    let steps = (dist / (radius * 0.45).max(0.75)).ceil().max(1.0) as usize;
    for i in 0..=steps {
        let t = i as f32 / steps as f32;
        draw_disc(img, Pt::new(a.x + dx * t, a.y + dy * t), radius, color);
    }
}

fn draw_arrow_with(
    img: &mut RgbaImage,
    start: Pt,
    tip: Pt,
    radius: f32,
    color: Rgba<u8>,
    dashed: bool,
    head_at_end: bool,
    head_at_start: bool,
) {
    let dx = tip.x - start.x;
    let dy = tip.y - start.y;
    let len = dx.hypot(dy);
    if len < 1.0 {
        draw_disc(img, start, radius, color);
        return;
    }
    let ux = dx / len;
    let uy = dy / len;
    let head_len = (radius * 7.5).clamp(14.0, (len * 0.45).max(14.0));
    let head_half_w = head_len * 0.48;

    // The shaft stops at the base of each head that is drawn.
    let shaft_start = if head_at_start {
        Pt::new(start.x + ux * head_len, start.y + uy * head_len)
    } else {
        start
    };
    let shaft_end = if head_at_end {
        Pt::new(tip.x - ux * head_len, tip.y - uy * head_len)
    } else {
        tip
    };

    if dashed {
        // Same 8/5 on-off cadence the preview uses (canvas.rs dash_array).
        let dash = 8.0f32;
        let gap = 5.0f32;
        let period = dash + gap;
        let shaft_len = (shaft_end.x - shaft_start.x).hypot(shaft_end.y - shaft_start.y);
        let mut offset = 0.0f32;
        while offset < shaft_len {
            let seg_end = (offset + dash).min(shaft_len);
            let a = Pt::new(
                shaft_start.x + ux * offset,
                shaft_start.y + uy * offset,
            );
            let b = Pt::new(
                shaft_start.x + ux * seg_end,
                shaft_start.y + uy * seg_end,
            );
            draw_segment(img, a, b, radius, color);
            offset += period;
        }
    } else {
        draw_segment(img, shaft_start, shaft_end, radius, color);
    }

    if head_at_end {
        let base = Pt::new(tip.x - ux * head_len, tip.y - uy * head_len);
        let left = Pt::new(base.x - uy * head_half_w, base.y + ux * head_half_w);
        let right = Pt::new(base.x + uy * head_half_w, base.y - ux * head_half_w);
        fill_triangle(img, tip, left, right, color);
    }
    if head_at_start {
        let base = Pt::new(start.x + ux * head_len, start.y + uy * head_len);
        let left = Pt::new(base.x + uy * head_half_w, base.y - ux * head_half_w);
        let right = Pt::new(base.x - uy * head_half_w, base.y + ux * head_half_w);
        fill_triangle(img, start, left, right, color);
    }
}

fn fill_triangle(img: &mut RgbaImage, a: Pt, b: Pt, c: Pt, color: Rgba<u8>) {
    let min_x = a.x.min(b.x).min(c.x).floor() as i32;
    let max_x = a.x.max(b.x).max(c.x).ceil() as i32;
    let min_y = a.y.min(b.y).min(c.y).floor() as i32;
    let max_y = a.y.max(b.y).max(c.y).ceil() as i32;
    let edge = |p: Pt, q: Pt, r: Pt| (r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x);
    let area = edge(a, b, c);
    if area.abs() < 1e-4 {
        return;
    }
    for y in min_y..=max_y {
        for x in min_x..=max_x {
            let p = Pt::new(x as f32 + 0.5, y as f32 + 0.5);
            let w0 = edge(b, c, p);
            let w1 = edge(c, a, p);
            let w2 = edge(a, b, p);
            if (w0 >= 0.0 && w1 >= 0.0 && w2 >= 0.0) || (w0 <= 0.0 && w1 <= 0.0 && w2 <= 0.0) {
                blend_pixel(img, x, y, color);
            }
        }
    }
}

fn draw_ellipse_outline(img: &mut RgbaImage, rect: Rect, radius: f32, color: Rgba<u8>) {
    let rx = rect.width * 0.5;
    let ry = rect.height * 0.5;
    if rx < 1.0 || ry < 1.0 {
        return;
    }
    let cx = rect.x + rx;
    let cy = rect.y + ry;
    let segments = ((rx + ry) * 0.8).clamp(24.0, 180.0) as usize;
    let mut prev = Pt::new(cx + rx, cy);
    for i in 1..=segments {
        let theta = TAU * (i as f32 / segments as f32);
        let next = Pt::new(cx + rx * theta.cos(), cy + ry * theta.sin());
        draw_segment(img, prev, next, radius, color);
        prev = next;
    }
}

fn draw_step_badge(img: &mut RgbaImage, center: Pt, step: u32, color: Rgba<u8>, ui_scale: f32) {
    let white = Rgba([255, 255, 255, 255]);
    // The preview badge is a 26x26 logical-pixel div with a 2px white border:
    // outer radius 13, inner 11. Scale to physical pixels so a 2x screen gets
    // the same 52x52 badge the overlay showed.
    let ui_scale = ui_scale.clamp(1.0, 4.0);
    draw_disc(img, center, 13.0 * ui_scale, white);
    draw_disc(img, center, 11.0 * ui_scale, color);

    let text = step.to_string();
    // Two-digit numbers need a smaller glyph so they stay inside the disc:
    // at 2x, scale 4 gives 44px wide text in a 44px inner disc; 1.4 -> 3
    // gives 33px, leaving a clean margin.
    let factor = if text.len() > 1 { 1.4 } else { 2.0 };
    let scale = (factor * ui_scale).round().max(1.0) as i32;
    let glyph_w = 5 * scale;
    let gap = scale;
    let total_w = (text.len() as i32) * glyph_w + (text.len().saturating_sub(1) as i32) * gap;
    let start_x = center.x.round() as i32 - total_w / 2;
    let start_y = center.y.round() as i32 - (7 * scale) / 2;

    for (idx, ch) in text.chars().enumerate() {
        let gx = start_x + (idx as i32) * (glyph_w + gap);
        draw_digit_5x7(img, gx, start_y, scale, ch, white);
    }
}

fn draw_digit_5x7(img: &mut RgbaImage, x0: i32, y0: i32, scale: i32, ch: char, color: Rgba<u8>) {
    let rows: [u8; 7] = match ch {
        '0' => [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
        '1' => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        '2' => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        '3' => [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
        '4' => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        '5' => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        '6' => [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
        '7' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        '8' => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        '9' => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
        _ => [0; 7],
    };
    for (r, bits) in rows.iter().enumerate() {
        for c in 0..5 {
            if (bits >> (4 - c)) & 1 == 1 {
                for sy in 0..scale {
                    for sx in 0..scale {
                        blend_pixel(img, x0 + c * scale + sx, y0 + (r as i32) * scale + sy, color);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_burns_arrow_and_rect_into_cropped_rgba() {
        let mut img = RgbaImage::from_pixel(120, 120, Rgba([20, 20, 20, 255]));
        let anns = vec![
            Annotation {
                id: "a1".into(),
                tool: Tool::Arrow,
                color: "#ff3b30".into(),
                width: 4.0,
                points: vec![Pt::new(20.0, 30.0), Pt::new(90.0, 30.0)],
                text: None,
                step: None,
                preset: None,
            },
            Annotation {
                id: "r1".into(),
                tool: Tool::Rect,
                color: "#007aff".into(),
                width: 4.0,
                points: vec![Pt::new(20.0, 60.0), Pt::new(80.0, 100.0)],
                text: None,
                step: None,
                preset: None,
            },
        ];
        composite_annotations(&mut img, Rect::new(10.0, 10.0, 120.0, 120.0), &anns, 1.0);

        // Arrow midpoint in crop-local coords: (45, 20)
        assert_eq!(*img.get_pixel(45, 20), Rgba([255, 59, 48, 255]));
        // Rect top edge in crop-local coords: (40, 50)
        assert_eq!(*img.get_pixel(40, 50), Rgba([0, 122, 255, 255]));
    }

    #[test]
    fn export_step_badge_renders_visible_circle_and_digit() {
        let mut img = RgbaImage::from_pixel(80, 80, Rgba([0, 0, 0, 255]));
        let anns = vec![Annotation {
            id: "s1".into(),
            tool: Tool::Step,
            color: "#34c759".into(),
            width: 3.0,
            points: vec![Pt::new(40.0, 40.0)],
            text: None,
            step: Some(1),
            preset: None,
        }];
        composite_annotations(&mut img, Rect::new(0.0, 0.0, 80.0, 80.0), &anns, 1.0);

        // Center pixel of digit '1' should be white, outer badge ring green
        assert_eq!(*img.get_pixel(40, 40), Rgba([255, 255, 255, 255]));
        assert_eq!(*img.get_pixel(50, 40), Rgba([52, 199, 89, 255]));
    }

    #[test]
    fn export_step_badge_scales_with_ui_scale() {
        let mut img = RgbaImage::from_pixel(120, 120, Rgba([0, 0, 0, 255]));
        let anns = vec![Annotation {
            id: "s2".into(),
            tool: Tool::Step,
            color: "#34c759".into(),
            width: 3.0,
            points: vec![Pt::new(60.0, 60.0)],
            text: None,
            step: Some(1),
            preset: None,
        }];
        // 2x screen: outer white ring radius 26, inner green disc radius 22.
        composite_annotations(&mut img, Rect::new(0.0, 0.0, 120.0, 120.0), &anns, 2.0);
        // 20px from center: inside the green disc.
        assert_eq!(*img.get_pixel(80, 60), Rgba([52, 199, 89, 255]));
        // 24px from center: in the white border ring.
        assert_eq!(*img.get_pixel(84, 60), Rgba([255, 255, 255, 255]));
        // 28px from center: outside the badge, still black.
        assert_eq!(*img.get_pixel(88, 60), Rgba([0, 0, 0, 255]));
    }

    #[test]
    fn export_two_digit_step_fits_inside_disc() {
        let mut img = RgbaImage::from_pixel(120, 120, Rgba([0, 0, 0, 255]));
        let anns = vec![Annotation {
            id: "s10".into(),
            tool: Tool::Step,
            color: "#34c759".into(),
            width: 3.0,
            points: vec![Pt::new(60.0, 60.0)],
            text: None,
            step: Some(10),
            preset: None,
        }];
        composite_annotations(&mut img, Rect::new(0.0, 0.0, 120.0, 120.0), &anns, 2.0);
        // Two digits at 2x: scale 3 -> 33px wide, inside the 44px green disc.
        // Text spans x 44..77; the left edge (44, 60) is inside the disc and
        // outside the glyphs' leftmost column, so it stays green, while the
        // glyph area has white pixels and the far edge (80, 60) is green.
        assert_eq!(*img.get_pixel(44, 60), Rgba([52, 199, 89, 255]));
        assert_eq!(*img.get_pixel(80, 60), Rgba([52, 199, 89, 255]));
        let white_pixels = (44..77)
            .filter(|&x| *img.get_pixel(x, 60) == Rgba([255, 255, 255, 255]))
            .count();
        assert!(white_pixels > 0, "two-digit badge should draw white glyph pixels");
    }

    #[test]
    fn export_two_digit_step_fits_at_one_x_too() {
        let mut img = RgbaImage::from_pixel(80, 80, Rgba([0, 0, 0, 255]));
        let anns = vec![Annotation {
            id: "s10-1x".into(),
            tool: Tool::Step,
            color: "#34c759".into(),
            width: 3.0,
            points: vec![Pt::new(40.0, 40.0)],
            text: None,
            step: Some(10),
            preset: None,
        }];
        composite_annotations(&mut img, Rect::new(0.0, 0.0, 80.0, 80.0), &anns, 1.0);
        // 1x: inner disc radius 11, two digits at scale 1 -> 11px wide (35..46).
        // The disc edge at (40+9, 40) is green, and glyph pixels are white.
        assert_eq!(*img.get_pixel(49, 40), Rgba([52, 199, 89, 255]));
        let white_pixels = (35..46)
            .filter(|&x| *img.get_pixel(x, 40) == Rgba([255, 255, 255, 255]))
            .count();
        assert!(white_pixels > 0, "1x two-digit badge should draw white glyph pixels");
    }

    #[test]
    fn export_dashed_arrow_leaves_gaps_and_draws_head() {
        let mut img = RgbaImage::from_pixel(160, 60, Rgba([0, 0, 0, 255]));
        let anns = vec![Annotation {
            id: "d1".into(),
            tool: Tool::Arrow,
            color: "#ff3b30".into(),
            width: 2.0,
            points: vec![Pt::new(10.0, 30.0), Pt::new(150.0, 30.0)],
            text: None,
            step: None,
            preset: Some(Preset::DashedArrow),
        }];
        composite_annotations(&mut img, Rect::new(0.0, 0.0, 160.0, 60.0), &anns, 1.0);

        // First dash covers x 10..18 (radius 1 -> 9..19) -> painted; the gap
        // 19..22 stays black.
        assert_eq!(*img.get_pixel(14, 30), Rgba([255, 59, 48, 255]));
        assert_eq!(*img.get_pixel(20, 30), Rgba([0, 0, 0, 255]));
        // Second dash starts at 23.
        assert_eq!(*img.get_pixel(26, 30), Rgba([255, 59, 48, 255]));
        // Arrowhead near the tip (150, 30) is filled.
        assert_eq!(*img.get_pixel(146, 30), Rgba([255, 59, 48, 255]));
    }
}
