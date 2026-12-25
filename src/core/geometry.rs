use crate::model::{Annotation, DetectedWindow, MosaicKind, MosaicRegion, Preset, Pt, Rect, Tool};

/// Minimum squared distance (in logical/image pixels) between consecutive freehand points.
/// 2.5px squared = 6.25, preventing redundant vertices and quadratic copies during fast strokes.
pub const DEFAULT_FREEHAND_MIN_DIST_SQ: f32 = 6.25;

/// Keep `rect` inside a `width` x `height` picture (1:1 port of `src/region.ts::clampRect`).
pub fn clamp_rect(rect: Rect, width: u32, height: u32) -> Rect {
    let max_x = width.saturating_sub(1) as f32;
    let max_y = height.saturating_sub(1) as f32;
    let x = rect.x.round().clamp(0.0, max_x);
    let y = rect.y.round().clamp(0.0, max_y);
    let max_w = (width as f32 - x).max(1.0);
    let max_h = (height as f32 - y).max(1.0);
    let w = rect.width.round().clamp(1.0, max_w);
    let h = rect.height.round().clamp(1.0, max_h);
    Rect::new(x, y, w, h)
}

/// Build a non-negative `Rect` from any two drag endpoints.
pub fn normalize_rect(start: Pt, end: Pt) -> Rect {
    let x = start.x.min(end.x);
    let y = start.y.min(end.y);
    let width = (end.x - start.x).abs();
    let height = (end.y - start.y).abs();
    Rect::new(x, y, width, height)
}

/// Top-most window index under `pt` (Z-ordered top-most first).
/// Returning `Option<usize>` lets callers compare indices in O(1) to skip redundant redraws.
pub fn find_window_at(windows: &[DetectedWindow], pt: Pt) -> Option<usize> {
    windows.iter().position(|w| w.rect().contains(pt))
}

/// Append `pt` to a freehand stroke in place only if it moved at least `sqrt(min_dist_sq)`.
/// Returns `true` if a new point was pushed.
pub fn push_freehand_point(points: &mut Vec<Pt>, pt: Pt, min_dist_sq: f32) -> bool {
    if let Some(last) = points.last() {
        let dx = pt.x - last.x;
        let dy = pt.y - last.y;
        if dx * dx + dy * dy < min_dist_sq {
            return false;
        }
    }
    points.push(pt);
    true
}

/// Bounding box of an annotation in image pixel space (padded by stroke width).
pub fn annotation_bounds(annotation: &Annotation) -> Option<Rect> {
    let first = annotation.points.first()?;
    let mut min_x = first.x;
    let mut min_y = first.y;
    let mut max_x = first.x;
    let mut max_y = first.y;

    for pt in &annotation.points[1..] {
        min_x = min_x.min(pt.x);
        min_y = min_y.min(pt.y);
        max_x = max_x.max(pt.x);
        max_y = max_y.max(pt.y);
    }

    let pad = annotation.width.max(1.0);
    Some(Rect::new(
        min_x - pad,
        min_y - pad,
        (max_x - min_x) + pad * 2.0,
        (max_y - min_y) + pad * 2.0,
    ))
}

/// Extract pixel-FX regions (`mosaic` / `blur`) for Rust-side `image_fx`.
pub fn mosaic_regions(annotations: &[Annotation]) -> Vec<MosaicRegion> {
    annotations
        .iter()
        .filter(|a| a.tool == Tool::Mosaic && a.points.len() >= 2)
        .map(|a| {
            let rect = normalize_rect(a.points[0], a.points[1]);
            let kind = match a.preset {
                Some(Preset::Blur) => MosaicKind::Blur,
                _ => MosaicKind::Pixel,
            };
            MosaicRegion {
                id: a.id.clone(),
                rect,
                kind,
                strength: a.width.round().max(1.0) as u32,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_rect_keeps_bounds_inside_frame() {
        let r = clamp_rect(Rect::new(-10.0, 990.0, 200.0, 50.0), 1600, 1000);
        assert_eq!(r, Rect::new(0.0, 990.0, 200.0, 10.0));
    }

    #[test]
    fn freehand_decimation_skips_sub_threshold_moves() {
        let mut pts = Vec::new();
        assert!(push_freehand_point(&mut pts, Pt::new(10.0, 10.0), DEFAULT_FREEHAND_MIN_DIST_SQ));
        assert!(!push_freehand_point(&mut pts, Pt::new(11.0, 11.0), DEFAULT_FREEHAND_MIN_DIST_SQ));
        assert!(push_freehand_point(&mut pts, Pt::new(13.0, 10.0), DEFAULT_FREEHAND_MIN_DIST_SQ));
        assert_eq!(pts.len(), 2);
    }

    #[test]
    fn find_window_at_returns_top_most_index() {
        let windows = vec![
            DetectedWindow {
                x: 100.0,
                y: 100.0,
                width: 300.0,
                height: 200.0,
                title: "Top".into(),
                app_name: "app1".into(),
            },
            DetectedWindow {
                x: 0.0,
                y: 0.0,
                width: 1600.0,
                height: 1000.0,
                title: "Bottom".into(),
                app_name: "app2".into(),
            },
        ];
        assert_eq!(find_window_at(&windows, Pt::new(150.0, 150.0)), Some(0));
        assert_eq!(find_window_at(&windows, Pt::new(10.0, 10.0)), Some(1));
    }
}
