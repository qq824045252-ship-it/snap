//! Rolling capture (WeChat-style): one long picture stitched from a region
//! the user scrolls by hand while a click-through border frames the area.
//!
//! Key design choices:
//! 1. Captures only the selected region (`Monitor::capture_region`) for fast
//!    60ms polling without stalling on 4K full-screen copies.
//! 2. Masks out the right-hand scrollbar gutter (~24px) during matching so a
//!    moving scrollbar thumb never corrupts alignment.
//! 3. Uses a 2D downsampled RGB + horizontal-gradient feature map with coarse-
//!    to-fine 1px search — robust against WeChat/browser sub-pixel smooth
//!    scrolling and ClearType antialiasing. The 16-column coarse map ranks
//!    candidate shifts cheaply; only the top few are re-scored at 96 columns.
//! 4. Never overwrites the last stitched anchor frame on `NoMatch`: if the user
//!    scrolls too fast, the anchor stays intact so scrolling slightly back
//!    resumes cleanly with zero missing bands.
//! 5. Keeps static headers once at the top and appends the final static footer
//!    once on `finish()`, so the resulting image has a clean top and bottom.

use crate::{json_escape, primary_monitor_frame};
use base64::Engine as _;
use image::{DynamicImage, RgbImage};
use nsh_core::prelude::*;
use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard};

/// Maximum stitched image height in pixels.
const MAX_SHOT_HEIGHT: u32 = 24_000;
/// Minimum usable content height required for reliable alignment.
const MIN_USABLE: u32 = 48;
/// Horizontal downsampled columns per row (preserves RGB + horizontal gradient).
const FEAT_COLS: usize = 96;
/// Columns kept in the coarse feature map the shift search runs on first.
/// The full `FEAT_COLS` map is only used to refine the few best candidates.
const COARSE_COLS: usize = 16;
/// Minimum informative (textured) rows needed to accept a shift.
const MIN_INFORMATIVE_ROWS: u32 = 12;
/// Maximum average per-column feature error (0..255 scale) for a valid match.
const MAX_MATCH_ERR: f32 = 18.5;
/// Maximum per-row error for two rows to count as identical (static band / same frame).
const STILL_ROW_ERR: f32 = 4.5;
/// Maximum share of height a static header or footer may occupy (1 / 3).
const BAND_LIMIT_DIV: u32 = 3;
/// Minimum textured rows inside a static band before we treat it as a real banner.
const BAND_MIN_TEXTURE: u32 = 4;
/// Minimum horizontal gradient / color spread for a row to be considered textured.
const ROW_TEXTURE_MIN: u16 = 6;

/// Which end of the picture the capture grows from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Direction {
    /// Content moves up and new rows arrive at the bottom (normal downward scroll).
    Down,
    /// Content moves down and new rows arrive at the top (upward scroll, e.g. chat history).
    Up,
}

impl Direction {
    fn label(self) -> &'static str {
        match self {
            Direction::Down => "down",
            Direction::Up => "up",
        }
    }
}

/// Selected region in primary monitor pixel coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Region {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

/// What one captured frame did to the stitched picture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// Frame did not move relative to the anchor.
    Same,
    /// `shift` pixels of new content were stitched cleanly.
    Advanced { shift: u32 },
    /// Frame could not be aligned (scrolled too fast or unrelated content).
    /// The previous anchor frame is preserved so scrolling back resumes cleanly.
    NoMatch,
    /// Appending this frame would exceed `max_height`.
    Limit,
}

#[derive(Clone, Copy, Debug, Default)]
struct MatchStats {
    best_err: f32,
    evidence: u32,
}

/// Compact 2D feature map for one frame: downsampled RGB + horizontal edge gradient,
/// computed strictly inside the content horizontal range (scrollbar excluded).
struct FrameFeatures {
    cols: usize,
    height: usize,
    /// `height * cols * 4`: `[r, g, b, grad_x]` per downsampled sample.
    data: Vec<u8>,
    /// `height * coarse_cols * 4`: the same samples averaged into fewer columns.
    coarse: Vec<u8>,
    coarse_cols: usize,
    /// True if the row has non-trivial visual texture (flat blank rows do not vote).
    textured: Vec<bool>,
}

impl FrameFeatures {
    fn from_image(img: &RgbImage) -> Self {
        let w = img.width() as usize;
        let h = img.height() as usize;
        // Trim left edge (4px) and right scrollbar gutter (up to 24px, capped at 12% of width).
        let trim_left = if w > 80 { 4 } else { 0 };
        let trim_right = if w > 120 { (w / 10).clamp(16, 26) } else { 0 };
        let x0 = trim_left;
        let x1 = w.saturating_sub(trim_right).max(x0 + 1);
        let span = x1 - x0;
        let cols = span.min(FEAT_COLS).max(1);

        let raw = img.as_raw();
        let row_bytes = w * 3;
        let coarse_cols = COARSE_COLS.min(cols);
        let mut data = vec![0u8; h * cols * 4];
        let mut coarse = vec![0u8; h * coarse_cols * 4];
        let mut textured = vec![false; h];

        for y in 0..h {
            let y_next = (y + 1).min(h - 1);
            let row0 = &raw[y * row_bytes..(y + 1) * row_bytes];
            let row1 = &raw[y_next * row_bytes..(y_next + 1) * row_bytes];
            let dst_row = &mut data[y * cols * 4..(y + 1) * cols * 4];

            let mut prev_luma: i32 = -1;
            let mut max_grad: u16 = 0;
            let mut min_l: u8 = 255;
            let mut max_l: u8 = 0;

            for c in 0..cols {
                let bx0 = x0 + c * span / cols;
                let bx1 = (x0 + (c + 1) * span / cols).max(bx0 + 1).min(x1);
                let step = ((bx1 - bx0) / 3).max(1);

                let mut sr = 0u32;
                let mut sg = 0u32;
                let mut sb = 0u32;
                let mut cnt = 0u32;
                let mut x = bx0;
                while x < bx1 {
                    let off = x * 3;
                    // Blend row y and y+1 slightly to survive 0.5px smooth scroll offsets.
                    sr += row0[off] as u32 + row1[off] as u32;
                    sg += row0[off + 1] as u32 + row1[off + 1] as u32;
                    sb += row0[off + 2] as u32 + row1[off + 2] as u32;
                    cnt += 2;
                    x += step;
                }
                let r = (sr / cnt.max(1)) as u8;
                let g = (sg / cnt.max(1)) as u8;
                let b = (sb / cnt.max(1)) as u8;
                let luma = ((r as u32 * 77 + g as u32 * 150 + b as u32 * 29) >> 8) as u8;
                min_l = min_l.min(luma);
                max_l = max_l.max(luma);

                let grad = if prev_luma < 0 {
                    0u8
                } else {
                    (luma as i32 - prev_luma).unsigned_abs().min(255) as u8
                };
                prev_luma = luma as i32;
                max_grad = max_grad.max(grad as u16);

                let d = c * 4;
                dst_row[d] = r;
                dst_row[d + 1] = g;
                dst_row[d + 2] = b;
                dst_row[d + 3] = grad;
            }
            textured[y] = max_grad >= ROW_TEXTURE_MIN || u16::from(max_l.saturating_sub(min_l)) >= ROW_TEXTURE_MIN;

            // Average the full row into the coarse map once per frame, so the
            // candidate search reads 16 columns instead of 96.
            let dst_coarse = &mut coarse[y * coarse_cols * 4..(y + 1) * coarse_cols * 4];
            for c in 0..coarse_cols {
                let from = c * cols / coarse_cols;
                let to = ((c + 1) * cols / coarse_cols).max(from + 1).min(cols);
                let mut sum = [0u32; 4];
                for src in from..to {
                    for (channel, value) in sum.iter_mut().enumerate() {
                        *value += u32::from(dst_row[src * 4 + channel]);
                    }
                }
                let count = (to - from) as u32;
                for (channel, value) in sum.iter().enumerate() {
                    dst_coarse[c * 4 + channel] = (value / count) as u8;
                }
            }
        }

        Self {
            cols,
            height: h,
            data,
            coarse,
            coarse_cols,
            textured,
        }
    }

    #[inline]
    fn row(&self, y: usize) -> &[u8] {
        let stride = self.cols * 4;
        &self.data[y * stride..(y + 1) * stride]
    }

    #[inline]
    fn coarse_row(&self, y: usize) -> &[u8] {
        let stride = self.coarse_cols * 4;
        &self.coarse[y * stride..(y + 1) * stride]
    }
}

/// Weighted mean absolute error between two downsampled feature rows (0..255 scale).
#[inline]
fn row_error(a: &[u8], b: &[u8]) -> f32 {
    let mut sum: u32 = 0;
    let cols = a.len() / 4;
    for i in 0..cols {
        let o = i * 4;
        let dr = a[o].abs_diff(b[o]) as u32;
        let dg = a[o + 1].abs_diff(b[o + 1]) as u32;
        let db = a[o + 2].abs_diff(b[o + 2]) as u32;
        let de = a[o + 3].abs_diff(b[o + 3]) as u32;
        // RGB average + 1.5x horizontal edge gradient weight.
        sum += (dr + dg + db) / 3 + de + (de >> 1);
    }
    sum as f32 / (cols.max(1) as f32 * 2.5)
}

/// Checks if two frames are effectively identical (ignoring blinking carets / tiny noise).
fn frames_still(a: &FrameFeatures, b: &FrameFeatures) -> bool {
    if a.height != b.height || a.cols != b.cols {
        return false;
    }
    let mut moved_rows = 0u32;
    let max_diff_rows = ((a.height as u32) / 60).clamp(2, 6);
    for y in 0..a.height {
        if row_error(a.row(y), b.row(y)) > STILL_ROW_ERR {
            moved_rows += 1;
            if moved_rows > max_diff_rows {
                return false;
            }
        }
    }
    true
}

/// Detects a static header (from top) or static footer (from bottom) shared by two frames.
fn detect_static_band(a: &FrameFeatures, b: &FrameFeatures, from_bottom: bool) -> u32 {
    let h = a.height as u32;
    let limit = (h / BAND_LIMIT_DIV).max(1);
    let mut rows = 0u32;
    let mut textured = 0u32;
    while rows < limit {
        let y = if from_bottom { h - 1 - rows } else { rows } as usize;
        if row_error(a.row(y), b.row(y)) > STILL_ROW_ERR {
            break;
        }
        if a.textured[y] || b.textured[y] {
            textured += 1;
        }
        rows += 1;
    }
    if textured >= BAND_MIN_TEXTURE {
        rows
    } else {
        0
    }
}

/// Computes the mean feature error over textured rows in `[top, top + usable - shift)`
/// when `curr[y]` is aligned against `prev[y + shift]`.
fn score_shift(
    prev: &FrameFeatures,
    curr: &FrameFeatures,
    top: u32,
    usable: u32,
    shift: u32,
    coarse: bool,
) -> (f32, u32) {
    let overlap = usable.saturating_sub(shift);
    let mut total_err = 0.0f32;
    let mut textured_cnt = 0u32;
    for off in 0..overlap {
        let yc = (top + off) as usize;
        let yp = yc + shift as usize;
        if !curr.textured[yc] && !prev.textured[yp] {
            continue;
        }
        let (a, b) = if coarse {
            (prev.coarse_row(yp), curr.coarse_row(yc))
        } else {
            (prev.row(yp), curr.row(yc))
        };
        total_err += row_error(a, b);
        textured_cnt += 1;
    }
    if textured_cnt < MIN_INFORMATIVE_ROWS {
        return (f32::MAX, textured_cnt);
    }
    (total_err / textured_cnt as f32, textured_cnt)
}

/// Coarse-to-fine search for the exact vertical pixel shift between `prev` and `curr`.
fn find_best_shift(
    prev: &FrameFeatures,
    curr: &FrameFeatures,
    top: u32,
    usable: u32,
) -> (Option<u32>, MatchStats) {
    if usable < MIN_USABLE || prev.height != curr.height {
        return (None, MatchStats::default());
    }
    let min_overlap = (usable * 22 / 100).max(40).min(usable.saturating_sub(4));
    let max_shift = usable.saturating_sub(min_overlap);
    if max_shift < 2 {
        return (None, MatchStats::default());
    }

    // Coarse pass (step = 2px) to keep CPU usage tiny even on tall windows.
    let mut coarse: Vec<(u32, f32, u32)> = Vec::with_capacity((max_shift / 2) as usize + 2);
    let mut s = 1u32;
    while s <= max_shift {
        let (err, cnt) = score_shift(prev, curr, top, usable, s, true);
        if err < f32::MAX {
            coarse.push((s, err, cnt));
        }
        s += 2;
    }
    if coarse.is_empty() {
        return (None, MatchStats::default());
    }
    coarse.sort_by(|a, b| a.1.total_cmp(&b.1));

    // Fine 1px pass around the top 4 coarse minima. The coarse pass already
    // tests every second shift, so ±1 covers each candidate's neighbourhood;
    // ±2 would only re-score the neighbours' centres.
    let mut best_shift = 0u32;
    let mut best_err = f32::MAX;
    let mut best_cnt = 0u32;
    for &(center, _, _) in coarse.iter().take(4) {
        let lo = center.saturating_sub(1).max(1);
        let hi = (center + 1).min(max_shift);
        for cand in lo..=hi {
            let (err, cnt) = score_shift(prev, curr, top, usable, cand, false);
            if err < best_err {
                best_err = err;
                best_shift = cand;
                best_cnt = cnt;
            }
        }
    }

    let stats = MatchStats {
        best_err,
        evidence: best_cnt,
    };
    if best_err <= MAX_MATCH_ERR && best_shift > 0 {
        (Some(best_shift), stats)
    } else {
        (None, stats)
    }
}

/// The long picture being stitched, plus the last successfully aligned anchor frame.
pub(crate) struct Stitcher {
    width: u32,
    height: u32,
    max_height: u32,
    direction: Direction,
    direction_fixed: bool,
    blocks: VecDeque<Vec<u8>>,
    anchor: RgbImage,
    anchor_feat: FrameFeatures,
    /// Trailing/leading static banner detected so it is kept once, not duplicated.
    top_band: u32,
    bottom_band: u32,
    bands_known: bool,
    last_stats: MatchStats,
    /// Number of successfully stitched segments (excluding stationary/unmatched frames).
    segments: u32,
}

impl Stitcher {
    #[cfg(test)]
    pub(crate) fn new(first: RgbImage, direction: Direction, max_height: u32) -> Self {
        let mut s = Self::start(first, max_height);
        s.direction = direction;
        s.direction_fixed = true;
        s
    }

    pub(crate) fn auto(first: RgbImage, max_height: u32) -> Self {
        Self::start(first, max_height)
    }

    fn start(first: RgbImage, max_height: u32) -> Self {
        let feat = FrameFeatures::from_image(&first);
        let width = first.width();
        let height = first.height();
        let mut blocks = VecDeque::new();
        blocks.push_back(first.as_raw().clone());
        Self {
            width,
            height,
            max_height,
            direction: Direction::Down,
            direction_fixed: false,
            blocks,
            anchor: first,
            anchor_feat: feat,
            top_band: 0,
            bottom_band: 0,
            bands_known: false,
            last_stats: MatchStats::default(),
            segments: 0,
        }
    }

    pub(crate) fn height(&self) -> u32 {
        self.height
    }

    pub(crate) fn segments(&self) -> u32 {
        self.segments
    }

    pub(crate) fn direction(&self) -> Direction {
        self.direction
    }

    pub(crate) fn last_match(&self) -> (f32, u32) {
        (self.last_stats.best_err, self.last_stats.evidence)
    }

    fn usable_height(&self) -> u32 {
        self.anchor
            .height()
            .saturating_sub(self.top_band + self.bottom_band)
    }

    pub(crate) fn push(&mut self, frame: RgbImage) -> Outcome {
        if frame.width() != self.width || frame.height() != self.anchor.height() {
            return Outcome::NoMatch;
        }
        let curr_feat = FrameFeatures::from_image(&frame);
        if frames_still(&self.anchor_feat, &curr_feat) {
            return Outcome::Same;
        }

        // Detect static header/footer on the first real scroll movement.
        if !self.bands_known {
            let detected_top = detect_static_band(&self.anchor_feat, &curr_feat, false);
            let detected_bottom = detect_static_band(&self.anchor_feat, &curr_feat, true);
            let usable = frame
                .height()
                .saturating_sub(detected_top + detected_bottom);
            if usable >= MIN_USABLE {
                self.top_band = detected_top;
                self.bottom_band = detected_bottom;
            }
        }

        // Also guard against newly appearing sticky headers/footers while matching.
        let match_top = self
            .top_band
            .max(detect_static_band(&self.anchor_feat, &curr_feat, false));
        let match_bottom = self
            .bottom_band
            .max(detect_static_band(&self.anchor_feat, &curr_feat, true));
        let match_usable = frame.height().saturating_sub(match_top + match_bottom);
        let (eff_top, eff_usable) = if match_usable >= MIN_USABLE {
            (match_top, match_usable)
        } else {
            (self.top_band, self.usable_height())
        };

        let shift = if !self.direction_fixed {
            let (down, down_stats) =
                find_best_shift(&self.anchor_feat, &curr_feat, eff_top, eff_usable);
            let (up, up_stats) =
                find_best_shift(&curr_feat, &self.anchor_feat, eff_top, eff_usable);
            match (down, up) {
                (Some(d), Some(u)) => {
                    if down_stats.best_err <= up_stats.best_err {
                        self.direction = Direction::Down;
                        self.last_stats = down_stats;
                        self.direction_fixed = true;
                        d
                    } else {
                        self.direction = Direction::Up;
                        self.last_stats = up_stats;
                        self.direction_fixed = true;
                        u
                    }
                }
                (Some(d), None) => {
                    self.direction = Direction::Down;
                    self.last_stats = down_stats;
                    self.direction_fixed = true;
                    d
                }
                (None, Some(u)) => {
                    self.direction = Direction::Up;
                    self.last_stats = up_stats;
                    self.direction_fixed = true;
                    u
                }
                (None, None) => {
                    self.last_stats = if down_stats.best_err <= up_stats.best_err {
                        down_stats
                    } else {
                        up_stats
                    };
                    // Preserve anchor on NoMatch!
                    return Outcome::NoMatch;
                }
            }
        } else {
            let (fwd, fwd_stats) = match self.direction {
                Direction::Down => {
                    find_best_shift(&self.anchor_feat, &curr_feat, eff_top, eff_usable)
                }
                Direction::Up => {
                    find_best_shift(&curr_feat, &self.anchor_feat, eff_top, eff_usable)
                }
            };
            // Also check the opposite direction: if the user scrolled backwards
            // into already-captured content, treat it as Same (never duplicate it
            // and never move the farthest anchor backwards).
            let (rev, rev_stats) = match self.direction {
                Direction::Down => {
                    find_best_shift(&curr_feat, &self.anchor_feat, eff_top, eff_usable)
                }
                Direction::Up => {
                    find_best_shift(&self.anchor_feat, &curr_feat, eff_top, eff_usable)
                }
            };
            if rev.is_some() && (fwd.is_none() || rev_stats.best_err <= fwd_stats.best_err + 2.0) {
                self.last_stats = rev_stats;
                return Outcome::Same;
            }
            self.last_stats = fwd_stats;
            match fwd {
                Some(s) => s,
                None => {
                    // Preserve anchor on NoMatch so user can scroll slightly back!
                    return Outcome::NoMatch;
                }
            }
        };

        // First successful stitch: lock bands and strip the trailing/leading banner
        // off the first frame (it will be restored once at the very end in `into_image`).
        if !self.bands_known {
            self.bands_known = true;
            match self.direction {
                Direction::Down => self.drop_trailing(self.bottom_band),
                Direction::Up => self.drop_leading(self.top_band),
            }
        }

        if self.height + shift > self.max_height {
            return Outcome::Limit;
        }

        let row_bytes = self.width as usize * 3;
        let content_end = self.anchor.height().saturating_sub(self.bottom_band);
        let (start, end) = match self.direction {
            Direction::Down => (content_end.saturating_sub(shift), content_end),
            Direction::Up => (self.top_band, (self.top_band + shift).min(content_end)),
        };
        if end <= start {
            return Outcome::Same;
        }
        let added = end - start;
        let slice = frame.as_raw()[start as usize * row_bytes..end as usize * row_bytes].to_vec();
        match self.direction {
            Direction::Down => self.blocks.push_back(slice),
            Direction::Up => self.blocks.push_front(slice),
        }
        self.height += added;
        self.segments += 1;
        self.anchor = frame;
        self.anchor_feat = curr_feat;
        Outcome::Advanced { shift: added }
    }

    /// Builds a fast, lightweight JPEG preview of the latest stitched tail/head
    /// (scaled to fit `max_w × max_h`), so the side panel updates live without
    /// stalling the 65ms scroll capture loop.
    pub(crate) fn preview_jpeg(&self, max_w: u32, max_h: u32) -> Option<String> {
        if self.width == 0 || self.height == 0 || max_w == 0 || max_h == 0 {
            return None;
        }
        let row_bytes = self.width as usize * 3;
        let target_w = max_w.min(self.width).max(1);
        let scale = target_w as f32 / self.width as f32;
        // Only slice enough source rows from the growing end to fill the preview window.
        let max_src_rows = ((max_h as f32 / scale).ceil() as u32).clamp(1, self.height);

        let mut rows = Vec::with_capacity(max_src_rows as usize * row_bytes);
        match self.direction {
            Direction::Down => {
                // Take the bottom-most `max_src_rows` rows in reading order.
                let mut need = max_src_rows as usize * row_bytes;
                let mut chunks: Vec<&[u8]> = Vec::new();
                for block in self.blocks.iter().rev() {
                    if need == 0 {
                        break;
                    }
                    if block.len() <= need {
                        chunks.push(block.as_slice());
                        need -= block.len();
                    } else {
                        let start = block.len() - need;
                        chunks.push(&block[start..]);
                        need = 0;
                    }
                }
                for chunk in chunks.into_iter().rev() {
                    rows.extend_from_slice(chunk);
                }
            }
            Direction::Up => {
                // Take the top-most `max_src_rows` rows in reading order.
                let mut need = max_src_rows as usize * row_bytes;
                for block in &self.blocks {
                    if need == 0 {
                        break;
                    }
                    let take = block.len().min(need);
                    rows.extend_from_slice(&block[..take]);
                    need -= take;
                }
            }
        }

        let actual_rows = (rows.len() / row_bytes) as u32;
        if actual_rows == 0 {
            return None;
        }
        let slice_img = RgbImage::from_raw(self.width, actual_rows, rows)?;
        let out_h = ((actual_rows as f32 * scale).round() as u32).clamp(1, max_h);
        // `thumbnail` is the crate's fast integer box filter: the panel shows
        // this at a couple of hundred pixels wide, so its lower quality is
        // invisible while it costs a fraction of a Triangle resize.
        let resized = image::imageops::thumbnail(&slice_img, target_w, out_h);
        let mut jpeg = Vec::with_capacity(16 * 1024);
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 72);
        enc.encode_image(&resized).ok()?;
        Some(format!("data:image/jpeg;base64,{}", crate::BASE64.encode(jpeg)))
    }

    /// Finalizes the stitched image, restoring the static footer/header once at the end.
    pub(crate) fn into_image(mut self) -> Option<RgbImage> {
        let row_bytes = self.width as usize * 3;
        if self.bands_known && self.segments > 0 {
            match self.direction {
                Direction::Down if self.bottom_band > 0 => {
                    let h = self.anchor.height();
                    let start = h.saturating_sub(self.bottom_band) as usize * row_bytes;
                    self.blocks.push_back(self.anchor.as_raw()[start..].to_vec());
                    self.height += self.bottom_band;
                }
                Direction::Up if self.top_band > 0 => {
                    let end = self.top_band as usize * row_bytes;
                    self.blocks.push_front(self.anchor.as_raw()[..end].to_vec());
                    self.height += self.top_band;
                }
                _ => {}
            }
        }
        let mut rows = Vec::with_capacity(self.height as usize * row_bytes);
        for block in self.blocks {
            rows.extend_from_slice(&block);
        }
        RgbImage::from_raw(self.width, self.height, rows)
    }

    fn drop_trailing(&mut self, rows: u32) {
        if rows == 0 {
            return;
        }
        let row_bytes = self.width as usize * 3;
        let mut left = rows as usize * row_bytes;
        while left > 0 {
            let Some(block) = self.blocks.back() else { break };
            if block.len() <= left {
                let take = block.len();
                self.blocks.pop_back();
                left -= take;
                self.height = self.height.saturating_sub((take / row_bytes) as u32);
            } else {
                let keep = block.len() - left;
                if let Some(block) = self.blocks.back_mut() {
                    block.truncate(keep);
                }
                self.height = self.height.saturating_sub((left / row_bytes) as u32);
                left = 0;
            }
        }
    }

    fn drop_leading(&mut self, rows: u32) {
        if rows == 0 {
            return;
        }
        let row_bytes = self.width as usize * 3;
        let mut left = rows as usize * row_bytes;
        while left > 0 {
            let Some(block) = self.blocks.front() else { break };
            if block.len() <= left {
                let take = block.len();
                self.blocks.pop_front();
                left -= take;
                self.height = self.height.saturating_sub((take / row_bytes) as u32);
            } else {
                if let Some(block) = self.blocks.front_mut() {
                    block.drain(..left);
                }
                self.height = self.height.saturating_sub((left / row_bytes) as u32);
                left = 0;
            }
        }
    }
}

/// Active rolling capture session.
struct Session {
    region: Region,
    stitch: Stitcher,
    _frame_border: Option<frame_overlay::FrameGuard>,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

fn lock() -> MutexGuard<'static, Option<Session>> {
    SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Captures only `region` from the primary display via `capture_region` (fast),
/// falling back to full-monitor capture + crop if the backend rejects region capture.
fn capture_region_rgb(region: Region) -> Result<RgbImage, String> {
    if let Ok(monitors) = xcap::Monitor::all() {
        let primary = monitors
            .into_iter()
            .find(|m| m.is_primary().unwrap_or(false))
            .or_else(|| xcap::Monitor::all().ok().and_then(|all| all.into_iter().next()));
        if let Some(mon) = primary {
            if let Ok(rgba) = mon.capture_region(region.x, region.y, region.width, region.height) {
                return Ok(DynamicImage::ImageRgba8(rgba).to_rgb8());
            }
        }
    }
    let (frame, _, _, _, _) = primary_monitor_frame()?;
    Ok(crop(&frame, region))
}

/// Rolling capture: a click-through border frames the selected region while the
/// user scrolls the underlying content; `step` stitches new rows and `finish`
/// returns the joined PNG data URL.
#[module]
pub struct ScrollShot;

#[module]
impl ScrollShot {
    /// Starts the capture on `x, y, width, height` (screen image pixel coordinates)
    /// and takes the initial anchor frame.
    pub async fn begin(x: f64, y: f64, width: f64, height: f64) -> String {
        match begin_inner(x, y, width, height) {
            Ok(json) => json,
            Err(message) => error(&message),
        }
    }

    /// Whether scrolling is injected or left to the user. Linux/Wayland has no
    /// portable synthetic wheel input, so the overlay asks the user to scroll by
    /// hand and keeps sampling frames (`step`).
    pub async fn scroll() -> String {
        "{\"ok\":true,\"state\":\"manual\"}".to_owned()
    }

    /// Captures the region as it is now and stitches any newly scrolled rows.
    pub async fn step() -> String {
        match step_inner() {
            Ok(json) => json,
            Err(message) => error(&message),
        }
    }

    /// Finalizes the capture, puts the joined picture on the clipboard from
    /// its pixels, and returns the PNG data URL.
    pub async fn finish() -> String {
        let session = lock().take();
        let Some(session) = session else {
            return error("还没有开始长截图");
        };
        let frames = session.stitch.segments() + 1;
        let direction = session.stitch.direction().label();
        let width = session.region.width;
        let Some(image) = session.stitch.into_image() else {
            return error("长截图内容为空");
        };
        let height = image.height();
        match encode_png(&image) {
            Ok(bytes) => {
                // The clipboard is written from the pixels still in hand, so a
                // long shot does not decode its own PNG back to a bitmap; the
                // same bytes become its registered PNG format.
                let clipboard = match crate::clipboard_image::write_rgb(&image, &bytes) {
                    Ok(()) => "{\"ok\":true}".to_owned(),
                    Err(message) => {
                        format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message))
                    }
                };
                format!(
                    "{{\"ok\":true,\"dataUrl\":\"data:image/png;base64,{}\",\"width\":{width},\"height\":{height},\"frames\":{frames},\"direction\":\"{direction}\",\"clipboard\":{clipboard}}}",
                    crate::BASE64.encode(bytes)
                )
            }
            Err(message) => error(&message),
        }
    }

    /// Drops the capture in progress without encoding anything.
    pub async fn abort() -> String {
        lock().take();
        "{\"ok\":true}".to_owned()
    }

    /// Appends one diagnostic line to `%TEMP%\nshsnap-scroll.log`.
    pub async fn note(text: String) -> String {
        use std::io::Write as _;
        let path = std::env::temp_dir().join("nshsnap-scroll.log");
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{text}");
        }
        "{\"ok\":true}".to_owned()
    }
}

fn error(message: &str) -> String {
    format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(message))
}

fn begin_inner(x: f64, y: f64, width: f64, height: f64) -> Result<String, String> {
    let mut guard = lock();
    guard.take();
    let (frame, mon_x, mon_y, _, _) = primary_monitor_frame()?;
    let region = clamp_region(x, y, width, height, frame.width(), frame.height())?;
    let first = crop(&frame, region);
    let stitcher = Stitcher::auto(first, MAX_SHOT_HEIGHT);
    let preview = stitcher.preview_jpeg(216, 440).unwrap_or_default();
    let width = region.width;
    let height = region.height;
    let frame_border = frame_overlay::spawn(
        mon_x + region.x as i32,
        mon_y + region.y as i32,
        region.width as i32,
        region.height as i32,
    );
    *guard = Some(Session {
        region,
        stitch: stitcher,
        _frame_border: frame_border,
    });
    Ok(format!("{{\"ok\":true,\"width\":{width},\"height\":{height},\"preview\":\"{preview}\"}}"))
}

fn step_inner() -> Result<String, String> {
    let mut guard = lock();
    let session = guard.as_mut().ok_or_else(|| "还没有开始长截图".to_owned())?;
    let frame = capture_region_rgb(session.region)?;
    let outcome = session.stitch.push(frame);
    let state = match outcome {
        Outcome::Same => "same",
        Outcome::Advanced { .. } => "advanced",
        Outcome::NoMatch => "nomatch",
        Outcome::Limit => "limit",
    };
    let shift = match outcome {
        Outcome::Advanced { shift } => shift,
        _ => 0,
    };
    let width = session.region.width;
    let height = session.stitch.height();
    let segments = session.stitch.segments();
    let (err, evidence) = session.stitch.last_match();
    let preview = if matches!(outcome, Outcome::Advanced { .. }) {
        session.stitch.preview_jpeg(216, 440).unwrap_or_default()
    } else {
        String::new()
    };
    Ok(format!(
        "{{\"ok\":true,\"state\":\"{state}\",\"shift\":{shift},\"height\":{height},\"width\":{width},\"frames\":{},\"err\":{err:.2},\"evidence\":{evidence},\"preview\":\"{preview}\"}}",
        segments + 1
    ))
}

fn clamp_region(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    image_width: u32,
    image_height: u32,
) -> Result<Region, String> {
    let left = x.max(0.0).min((image_width.saturating_sub(1)) as f64) as u32;
    let top = y.max(0.0).min((image_height.saturating_sub(1)) as f64) as u32;
    let right = (x + width).max(0.0).min(image_width as f64) as u32;
    let bottom = (y + height).max(0.0).min(image_height as f64) as u32;
    if right <= left + 16 || bottom <= top + 16 {
        return Err("选区太小，长截图至少要 16 × 16".to_owned());
    }
    Ok(Region {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    })
}

fn crop(frame: &image::RgbaImage, region: Region) -> RgbImage {
    DynamicImage::ImageRgba8(
        image::imageops::crop_imm(frame, region.x, region.y, region.width, region.height).to_image(),
    )
    .to_rgb8()
}

fn encode_png(image: &RgbImage) -> Result<Vec<u8>, String> {
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    use image::ImageEncoder;

    let mut bytes = Vec::new();
    let encoder = PngEncoder::new_with_quality(&mut bytes, CompressionType::Fast, FilterType::Up);
    encoder
        .write_image(
            image.as_raw(),
            image.width(),
            image.height(),
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}


/// Native click-through 2px bright-green border drawn strictly *outside* the
/// capture region so the user always sees the live scroll area while scrolling,
/// without blocking mouse/wheel input or leaking into captured pixels.
#[cfg(target_os = "windows")]
mod frame_overlay {
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::Arc;
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, FillRect, PAINTSTRUCT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect, GetMessageW,
        PostMessageW, PostQuitMessage, RegisterClassW, SetLayeredWindowAttributes, ShowWindow,
        TranslateMessage, LWA_COLORKEY, MSG, SW_SHOWNOACTIVATE, WM_CLOSE, WM_DESTROY,
        WM_ERASEBKGND, WM_PAINT, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };
    use windows::core::PCWSTR;

    const BORDER: i32 = 2;
    /// Transparent magenta chroma key (never appears inside the 2px green border).
    const KEY_COLOR: COLORREF = COLORREF(0x00FF00FF);
    /// Mint green `#81C995` in Win32 `0x00BBGGRR` layout.
    const BORDER_COLOR: COLORREF = COLORREF(0x0095C981);

    pub(super) struct FrameGuard {
        hwnd: Arc<AtomicIsize>,
    }

    impl Drop for FrameGuard {
        fn drop(&mut self) {
            let raw = self.hwnd.swap(0, Ordering::SeqCst);
            if raw != 0 {
                unsafe {
                    let _ = PostMessageW(Some(HWND(raw as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0));
                }
            }
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_ERASEBKGND => LRESULT(1),
            WM_PAINT => unsafe {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                let mut rc = RECT::default();
                let _ = GetClientRect(hwnd, &mut rc);

                let key_brush = CreateSolidBrush(KEY_COLOR);
                let _ = FillRect(hdc, &rc, key_brush);
                let _ = DeleteObject(key_brush.into());

                let border_brush = CreateSolidBrush(BORDER_COLOR);
                let top = RECT { left: rc.left, top: rc.top, right: rc.right, bottom: rc.top + BORDER };
                let bottom = RECT { left: rc.left, top: rc.bottom - BORDER, right: rc.right, bottom: rc.bottom };
                let left = RECT { left: rc.left, top: rc.top, right: rc.left + BORDER, bottom: rc.bottom };
                let right = RECT { left: rc.right - BORDER, top: rc.top, right: rc.right, bottom: rc.bottom };
                let _ = FillRect(hdc, &top, border_brush);
                let _ = FillRect(hdc, &bottom, border_brush);
                let _ = FillRect(hdc, &left, border_brush);
                let _ = FillRect(hdc, &right, border_brush);
                let _ = DeleteObject(border_brush.into());

                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            },
            WM_CLOSE => unsafe {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            },
            WM_DESTROY => unsafe {
                PostQuitMessage(0);
                LRESULT(0)
            },
            _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
        }
    }

    pub(super) fn spawn(x: i32, y: i32, width: i32, height: i32) -> Option<FrameGuard> {
        let hwnd_slot = Arc::new(AtomicIsize::new(0));
        let worker_slot = Arc::clone(&hwnd_slot);
        let ox = x - BORDER;
        let oy = y - BORDER;
        let ow = width + BORDER * 2;
        let oh = height + BORDER * 2;

        std::thread::Builder::new()
            .name("nshsnap-scroll-frame".into())
            .spawn(move || unsafe {
                let class_name: Vec<u16> = "NshSnapScrollFrame\0".encode_utf16().collect();
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(wnd_proc),
                    lpszClassName: PCWSTR(class_name.as_ptr()),
                    ..Default::default()
                };
                let _ = RegisterClassW(&wc);

                let ex_style = WS_EX_TOPMOST
                    | WS_EX_LAYERED
                    | WS_EX_TRANSPARENT
                    | WS_EX_TOOLWINDOW
                    | WS_EX_NOACTIVATE;
                let Ok(hwnd) = CreateWindowExW(
                    ex_style,
                    PCWSTR(class_name.as_ptr()),
                    PCWSTR::null(),
                    WS_POPUP,
                    ox,
                    oy,
                    ow,
                    oh,
                    None,
                    None,
                    None,
                    None,
                ) else {
                    return;
                };

                let _ = SetLayeredWindowAttributes(hwnd, KEY_COLOR, 0, LWA_COLORKEY);
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                worker_slot.store(hwnd.0 as isize, Ordering::SeqCst);

                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                worker_slot.store(0, Ordering::SeqCst);
            })
            .ok()?;

        Some(FrameGuard { hwnd: hwnd_slot })
    }
}

#[cfg(not(target_os = "windows"))]
mod frame_overlay {
    pub(super) struct FrameGuard;
    pub(super) fn spawn(_x: i32, _y: i32, _width: i32, _height: i32) -> Option<FrameGuard> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    fn synthetic_page(width: u32, height: u32) -> RgbImage {
        RgbImage::from_fn(width, height, |x, y| {
            let line = y / 18;
            let in_line = y % 18;
            // Dense text: a real page fills most of each line, and a sparse
            // fixture would let unrelated rows look alike (mostly white).
            if in_line >= 4 && in_line <= 15 {
                let seed = line.wrapping_mul(2654435761) ^ (x / 7).wrapping_mul(2246822519);
                if seed % 2 == 0 {
                    let r = ((seed >> 8) as u8).saturating_add(30);
                    let g = ((seed >> 16) as u8).saturating_add(30);
                    let b = ((seed >> 24) as u8).saturating_add(30);
                    return Rgb([r, g, b]);
                }
            }
            Rgb([246, 246, 248])
        })
    }

    fn slice_frame(page: &RgbImage, offset: u32, top_bar: u32, bottom_bar: u32, h: u32) -> RgbImage {
        let w = page.width();
        RgbImage::from_fn(w, h, |x, y| {
            if y < top_bar {
                return Rgb([28, 34, 48]);
            }
            if y >= h - bottom_bar {
                return Rgb([36, 40, 48]);
            }
            // Add textured stripe in banners so they look like real headers/footers.
            *page.get_pixel(x, offset + (y - top_bar))
        })
    }

    #[test]
    fn joins_downward_scroll_cleanly() {
        let page = synthetic_page(320, 700);
        let mut s = Stitcher::auto(slice_frame(&page, 0, 0, 0, 220), MAX_SHOT_HEIGHT);
        for offset in [70, 140, 210, 280] {
            assert_eq!(s.push(slice_frame(&page, offset, 0, 0, 220)), Outcome::Advanced { shift: 70 });
        }
        assert_eq!(s.direction(), Direction::Down);
        let joined = s.into_image().unwrap();
        assert_eq!(joined.height(), 500);
    }

    #[test]
    fn joins_upward_scroll_cleanly() {
        let page = synthetic_page(320, 700);
        let mut s = Stitcher::auto(slice_frame(&page, 300, 0, 0, 220), MAX_SHOT_HEIGHT);
        for offset in [230, 160, 90] {
            assert_eq!(s.push(slice_frame(&page, offset, 0, 0, 220)), Outcome::Advanced { shift: 70 });
        }
        assert_eq!(s.direction(), Direction::Up);
        let joined = s.into_image().unwrap();
        assert_eq!(joined.height(), 430);
    }

    #[test]
    fn nomatch_preserves_anchor_so_scroll_back_resumes() {
        let page = synthetic_page(320, 900);
        let mut s = Stitcher::new(slice_frame(&page, 0, 0, 0, 220), Direction::Down, MAX_SHOT_HEIGHT);
        assert_eq!(s.push(slice_frame(&page, 70, 0, 0, 220)), Outcome::Advanced { shift: 70 });
        // Jump too far (no overlap) -> NoMatch, anchor must stay at offset 70.
        assert_eq!(s.push(slice_frame(&page, 400, 0, 0, 220)), Outcome::NoMatch);
        // User scrolls back to offset 140 -> stitches cleanly onto 70 with shift 70!
        assert_eq!(s.push(slice_frame(&page, 140, 0, 0, 220)), Outcome::Advanced { shift: 70 });
        assert_eq!(s.height(), 360);
    }

    #[test]
    fn scrollbar_movement_does_not_break_alignment() {
        let page = synthetic_page(320, 700);
        let mut s = Stitcher::new(slice_frame(&page, 0, 0, 0, 220), Direction::Down, MAX_SHOT_HEIGHT);
        let mut next = slice_frame(&page, 70, 0, 0, 220);
        // Paint a moving scrollbar thumb on the rightmost 16 pixels.
        for y in 60..140 {
            for x in 304..320 {
                next.put_pixel(x, y, Rgb([110, 110, 120]));
            }
        }
        assert_eq!(s.push(next), Outcome::Advanced { shift: 70 });
    }

    #[test]
    fn subpixel_vertical_blend_still_aligns() {
        let page = synthetic_page(320, 700);
        let mut s = Stitcher::new(slice_frame(&page, 0, 0, 0, 220), Direction::Down, MAX_SHOT_HEIGHT);
        let a = slice_frame(&page, 70, 0, 0, 220);
        let b = slice_frame(&page, 71, 0, 0, 220);
        let blended = RgbImage::from_fn(320, 220, |x, y| {
            let pa = a.get_pixel(x, y).0;
            let pb = b.get_pixel(x, y).0;
            Rgb([
                ((pa[0] as u16 + pb[0] as u16) / 2) as u8,
                ((pa[1] as u16 + pb[1] as u16) / 2) as u8,
                ((pa[2] as u16 + pb[2] as u16) / 2) as u8,
            ])
        });
        match s.push(blended) {
            Outcome::Advanced { shift } => assert!((69..=71).contains(&shift)),
            other => panic!("expected Advanced, got {other:?}"),
        }
    }

    #[test]
    fn scrolling_backwards_does_not_duplicate_content() {
        let page = synthetic_page(320, 700);
        let mut s = Stitcher::auto(slice_frame(&page, 0, 0, 0, 220), MAX_SHOT_HEIGHT);
        assert_eq!(s.push(slice_frame(&page, 70, 0, 0, 220)), Outcome::Advanced { shift: 70 });
        assert_eq!(s.push(slice_frame(&page, 140, 0, 0, 220)), Outcome::Advanced { shift: 70 });
        let h_before = s.height();
        let segs_before = s.segments();

        // Scroll backwards into already-captured area -> must be ignored as Same.
        assert_eq!(s.push(slice_frame(&page, 100, 0, 0, 220)), Outcome::Same);
        assert_eq!(s.push(slice_frame(&page, 60, 0, 0, 220)), Outcome::Same);
        assert_eq!(s.height(), h_before);
        assert_eq!(s.segments(), segs_before);

        // Scroll forward again past the anchor -> resumes seamlessly without duplication.
        assert_eq!(s.push(slice_frame(&page, 140, 0, 0, 220)), Outcome::Same);
        assert_eq!(s.push(slice_frame(&page, 210, 0, 0, 220)), Outcome::Advanced { shift: 70 });
        assert_eq!(s.height(), h_before + 70);
    }
}
