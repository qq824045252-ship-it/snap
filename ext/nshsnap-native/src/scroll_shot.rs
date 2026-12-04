//! Rolling capture: one long picture out of a region the user scrolls by hand.
//!
//! The overlay steps off the screen, the content is scrolled with the real wheel
//! by the user, and this module takes the region again every few frames and
//! joins what moved. Nothing is scrolled for the user: a client may ignore
//! synthetic input, and a page may open at either end, so the only scroll that
//! is always right is the one the user does.
//!
//! The direction is worked out from the first frame that really moved: a page
//! opened at its first line grows downwards, a chat opened at its newest line
//! grows upwards, and the picture is joined at the matching end.
//!
//! Frames are aligned by the average level of sixteen blocks across each row.
//! Levels, not exact pixels: a client whose smooth scroll stops between two
//! pixels re-renders every row at that offset (WeChat does), so no two rows are
//! pixel-identical, while their blocks still line up. Rows that carry nothing
//! (flat space) do not vote, and a banner held still at the edge the content
//! leaves is kept once instead of being pasted with every frame.

use crate::{json_escape, primary_monitor_frame};
use base64::Engine as _;
use image::{DynamicImage, RgbImage};
use nsh_core::prelude::*;
use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard};

/// The tallest shot this joins, in pixels: past this the PNG (and the memory it
/// takes) costs more than the picture is worth.
const MAX_SHOT_HEIGHT: u32 = 16_000;
/// A region shorter than this cannot be aligned at all.
const MIN_USABLE: u32 = 64;
/// The fewest rows a shift must be judged by.
const MIN_EVIDENCE: u32 = 12;
/// The share of informative rows a shift must match to be believed.
const MATCH_RATIO: f32 = 0.55;
/// Two shifts this close in ratio are a tie; the one nearer the last scroll wins.
const TIE_RATIO: f32 = 0.02;
/// A static band (header or footer) never takes more than this share of a frame.
const BAND_LIMIT_DIV: u32 = 3;
/// A band this flat is not a banner: dropping it would drop real content.
const BAND_MIN_INFORMATIVE: u32 = 8;
/// Blocks a row's signature is taken from, spread across its width.
const ROW_BLOCKS: usize = 16;
/// Samples per block, each the average of two neighbouring rows: that vertical
/// pair is what makes a signature survive a scroll that stops between pixels.
const ROW_BLOCK_SAMPLES: usize = 4;
/// How far apart two rows' blocks may add up to (sum of the differences over the
/// blocks) and still count as the same content: a row re-rendered at a
/// fractional scroll offset moves every block a little, while unrelated content
/// moves each one a lot.
const ROW_MATCH_SAD: u32 = 96;
/// A row whose blocks differ by less than this is flat and must not vote.
const ROW_CONTRAST: u8 = 2;
/// Rows that may differ between two captures for the content to count as still.
const STILL_ROWS: u32 = 2;

/// Which end of the picture the capture grows from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Direction {
    /// The content moves up and new rows arrive at the bottom (a page scrolled
    /// toward its end, a document from its first line).
    Down,
    /// The content moves down and new rows arrive at the top (a chat opened at
    /// its newest message, a log viewer).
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

/// The selected pixels, in the captured screen image's own coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Region {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

/// What one captured frame did to the shot joined so far.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// The frame lines up with the last one as it is: nothing moved.
    Same,
    /// `shift` rows of new content were joined at the leading end.
    Advanced { shift: u32 },
    /// The frame does not line up with the last one (it moved too far, or it is
    /// not the same content): one frame is kept and the capture waits.
    NoMatch,
    /// Joining this frame would pass the height limit.
    Limit,
}

/// How convincing the last alignment was: the best share of rows that lined up
/// and how many rows voted. Reported with each frame so a capture that does not
/// join can be told apart from one whose rows do not line up.
#[derive(Clone, Copy, Debug, Default)]
struct MatchStats {
    best_ratio: f32,
    evidence: u32,
}

/// One row's fingerprint: the average level of sixteen blocks across it.
#[derive(Clone, Copy, PartialEq, Eq)]
struct RowSig {
    /// Levels of this row mixed with the next one: what survives a scroll that
    /// stops between two pixels, so it is what aligns the content.
    blocks: [u8; ROW_BLOCKS],
    /// Levels of this row alone. A banner does not move at all, so telling it
    /// from the content needs rows that do not straddle two of them.
    sharp: [u8; ROW_BLOCKS],
    /// Whether the row says anything: a flat row matches anywhere, so it must
    /// not vote on the alignment.
    informative: bool,
}

/// The long picture being built, plus the last frame it was built from.
pub(crate) struct Stitcher {
    width: u32,
    height: u32,
    max_height: u32,
    direction: Direction,
    /// Whether the direction is settled: from the first frame that moved, or
    /// given by the caller.
    direction_fixed: bool,
    /// Joined rows, RGB, top to bottom, in the blocks they arrived in: a capture
    /// that grows upwards adds blocks at the front, which must not copy the
    /// whole picture each time.
    blocks: VecDeque<Vec<u8>>,
    last: RgbImage,
    last_sig: Vec<RowSig>,
    /// A banner held at the top of the frame, left out of the match (and of the
    /// copy when the capture grows upwards).
    top: u32,
    /// A banner held at the bottom of the frame, left out of the match (and of
    /// the copy when the capture grows downwards).
    bottom: u32,
    bands_known: bool,
    last_shift: u32,
    /// How convincing the last alignment was, reported with each frame.
    last_stats: MatchStats,
    frames: u32,
    /// How many frames were joined: the first frame is the shot itself.
    appends: u32,
}

impl Stitcher {
    /// Starts the shot with the region as it is now, joining in `direction`.
    pub(crate) fn new(first: RgbImage, direction: Direction, max_height: u32) -> Self {
        let mut stitcher = Self::start(first, max_height);
        stitcher.direction = direction;
        stitcher.direction_fixed = true;
        stitcher
    }

    /// Starts the shot with the region as it is now, letting the first frame
    /// that moves decide which end it grows from.
    pub(crate) fn auto(first: RgbImage, max_height: u32) -> Self {
        Self::start(first, max_height)
    }

    fn start(first: RgbImage, max_height: u32) -> Self {
        let last_sig = (0..first.height()).map(|y| row_signature(&first, y)).collect();
        let width = first.width();
        let height = first.height();
        let mut blocks = VecDeque::new();
        // The frame is kept whole until the banners are known; `push` takes the
        // banner off it once it shows up.
        blocks.push_back(first.as_raw().clone());
        Self {
            width,
            height,
            max_height,
            direction: Direction::Down,
            direction_fixed: false,
            blocks,
            last: first,
            last_sig,
            top: 0,
            bottom: 0,
            bands_known: false,
            last_shift: 0,
            last_stats: MatchStats::default(),
            frames: 1,
            appends: 0,
        }
    }

    /// The height of the shot joined so far.
    pub(crate) fn height(&self) -> u32 {
        self.height
    }

    /// How many frames the capture has taken (joined or not).
    pub(crate) fn frames(&self) -> u32 {
        self.frames
    }

    /// The direction the shot grows in, once it is known.
    pub(crate) fn direction(&self) -> Direction {
        self.direction
    }

    /// The best share of rows that lined up last time, and how many voted.
    pub(crate) fn last_match(&self) -> (f32, u32) {
        (self.last_stats.best_ratio, self.last_stats.evidence)
    }

    /// The rows the content may move through: the frame without its banners.
    fn usable_height(&self) -> u32 {
        self.last.height().saturating_sub(self.top + self.bottom)
    }

    /// Takes the region as it is now into the shot.
    pub(crate) fn push(&mut self, frame: RgbImage) -> Outcome {
        if frame.width() != self.width || frame.height() != self.last.height() {
            return Outcome::NoMatch;
        }
        let current_sig: Vec<RowSig> = (0..frame.height()).map(|y| row_signature(&frame, y)).collect();
        let moved = !rows_equal(&self.last_sig, &current_sig);
        if !moved {
            self.accept(frame, current_sig);
            return Outcome::Same;
        }

        // The banners can only be told apart once something moved: a blinking
        // caret makes a frame differ without any banner being there.
        if !self.bands_known {
            self.bottom = static_band(&self.last_sig, &current_sig, true);
            self.top = static_band(&self.last_sig, &current_sig, false);
            self.bands_known = true;
            if self.direction_fixed {
                self.drop_band();
            }
        }

        let mut found = None;
        if !self.direction_fixed {
            // The first frame that moved says which way the user scrolls: the
            // one direction whose rows line up is the one the picture grows in.
            let usable = self.usable_height();
            let (down, down_stats) =
                self.find_with(Direction::Down, &current_sig, self.top, usable);
            let (up, up_stats) = self.find_with(Direction::Up, &current_sig, self.top, usable);
            self.last_stats = if down_stats.best_ratio >= up_stats.best_ratio {
                down_stats
            } else {
                up_stats
            };
            match (down.is_some(), up.is_some()) {
                (true, _) => self.direction = Direction::Down,
                (false, true) => self.direction = Direction::Up,
                (false, false) => {
                    self.accept(frame, current_sig);
                    return Outcome::NoMatch;
                }
            }
            self.direction_fixed = true;
            self.drop_band();
            found = down.or(up);
        }

        let fallback = if found.is_some() {
            (None, self.last_stats)
        } else {
            self.find_with(self.direction, &current_sig, self.top, self.usable_height())
        };
        self.last_stats = fallback.1;
        let shift = match found.or(fallback.0) {
            Some(shift) => shift,
            None => {
                self.accept(frame, current_sig);
                return Outcome::NoMatch;
            }
        };
        if shift == 0 {
            self.accept(frame, current_sig);
            return Outcome::Same;
        }
        if self.height + shift > self.max_height {
            self.accept(frame, current_sig);
            return Outcome::Limit;
        }

        let usable = self.usable_height();
        let row_bytes = self.width as usize * 3;
        let (start, end) = match self.direction {
            // New content at the bottom of the band.
            Direction::Down => (self.top + usable - shift, self.top + usable),
            // New content at the top of the band.
            Direction::Up => (self.top, self.top + shift),
        };
        let block = frame.as_raw()[start as usize * row_bytes..end as usize * row_bytes].to_vec();
        match self.direction {
            Direction::Down => self.blocks.push_back(block),
            Direction::Up => self.blocks.push_front(block),
        }
        self.height += shift;
        self.last_shift = shift;
        self.appends += 1;
        self.accept(frame, current_sig);
        Outcome::Advanced { shift }
    }

    /// The shot as an image, ready to encode.
    pub(crate) fn into_image(self) -> Option<RgbImage> {
        let row_bytes = self.width as usize * 3;
        let mut rows = Vec::with_capacity(self.height as usize * row_bytes);
        for block in self.blocks {
            rows.extend_from_slice(&block);
        }
        RgbImage::from_raw(self.width, self.height, rows)
    }

    /// Takes the frame as the one the next capture is compared with.
    fn accept(&mut self, frame: RgbImage, signature: Vec<RowSig>) {
        self.frames += 1;
        self.last = frame;
        self.last_sig = signature;
    }

    /// The shift `current` has moved by, read as if the capture joined `direction`.
    /// `Down`: the new frame's row t is the old frame's row t + shift. `Up`: it is
    /// the other way round, so the two frames swap places.
    fn find_with(
        &self,
        direction: Direction,
        current: &[RowSig],
        top: u32,
        usable: u32,
    ) -> (Option<u32>, MatchStats) {
        if usable < MIN_USABLE || current.len() != self.last_sig.len() {
            return (None, MatchStats::default());
        }
        match direction {
            Direction::Down => find_shift(&self.last_sig, current, top, usable, self.last_shift),
            Direction::Up => find_shift(current, &self.last_sig, top, usable, self.last_shift),
        }
    }

    /// Drops the banner the capture grows away from off the first frame, so the
    /// rows joined next continue right where it starts.
    fn drop_band(&mut self) {
        if self.appends > 0 {
            return;
        }
        match self.direction {
            Direction::Down => self.drop_trailing(self.bottom),
            Direction::Up => self.drop_leading(self.top),
        }
    }

    /// Drops `rows` from the bottom of the shot (the first frame's footer).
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

    /// Drops `rows` from the top of the shot (the first frame's header).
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

/// One row's signature: the average level of sixteen blocks across it, each the
/// mean of a few pixels in this row and the same pixels in the next one.
fn row_signature(image: &RgbImage, y: u32) -> RowSig {
    let width = image.width() as usize;
    let row_bytes = width * 3;
    let raw = image.as_raw();
    let lower = (y + 1).min(image.height().saturating_sub(1)) as usize;
    let mut blocks = [0_u8; ROW_BLOCKS];
    let mut sharp = [0_u8; ROW_BLOCKS];
    for (index, block) in blocks.iter_mut().enumerate() {
        let start = index * width / ROW_BLOCKS;
        let end = ((index + 1) * width / ROW_BLOCKS).max(start + 1).min(width);
        let step = ((end - start) / ROW_BLOCK_SAMPLES).max(1);
        let mut sum = 0_u64;
        let mut own = 0_u64;
        let mut samples = 0_u64;
        let mut x = start;
        while x < end {
            for row in [y as usize, lower] {
                let at = row * row_bytes + x * 3;
                let level = (raw[at] as u64 + raw[at + 1] as u64 + raw[at + 2] as u64) / 3;
                sum += level;
                if row == y as usize {
                    own += level;
                }
                samples += 1;
            }
            x += step;
        }
        *block = if samples == 0 { 0 } else { (sum / samples) as u8 };
        sharp[index] = if samples == 0 { 0 } else { (own / (samples / 2).max(1)) as u8 };
    }
    let brightest = blocks.iter().copied().max().unwrap_or(0);
    let darkest = blocks.iter().copied().min().unwrap_or(0);
    RowSig {
        blocks,
        sharp,
        informative: brightest.saturating_sub(darkest) >= ROW_CONTRAST,
    }
}

/// Whether two rows show the same thing, within what re-rendering at a fraction
/// of a pixel changes.
fn rows_match(left: &RowSig, right: &RowSig) -> bool {
    blocks_match(&left.blocks, &right.blocks)
}

/// Whether two block rows are within what re-rendering changes.
fn blocks_match(left: &[u8; ROW_BLOCKS], right: &[u8; ROW_BLOCKS]) -> bool {
    let mut sad = 0_u32;
    for index in 0..ROW_BLOCKS {
        sad += left[index].abs_diff(right[index]) as u32;
        if sad > ROW_MATCH_SAD {
            return false;
        }
    }
    true
}

/// Whether two frames show the same thing, row by row.
fn rows_equal(left: &[RowSig], right: &[RowSig]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter().zip(right).all(|(a, b)| rows_match(a, b))
}

/// How many rows at one end are held still (a banner) rather than flat space.
fn static_band(previous: &[RowSig], current: &[RowSig], from_bottom: bool) -> u32 {
    let height = current.len() as u32;
    let limit = (height / BAND_LIMIT_DIV).max(1);
    let mut rows = 0;
    let mut informative = 0;
    while rows < limit {
        let y = if from_bottom { height - 1 - rows } else { rows } as usize;
        // The banner holds still, so its rows compare row for row; the first
        // content row does not, and that is where the banner ends.
        if !blocks_match(&previous[y].sharp, &current[y].sharp) {
            break;
        }
        if current[y].informative {
            informative += 1;
        }
        rows += 1;
    }
    if informative >= BAND_MIN_INFORMATIVE {
        rows
    } else {
        0
    }
}

/// The rows `current` has moved relative to `previous`, judged inside the content
/// band `[top, top + usable)`; `None` when no shift lines up convincingly. The
/// second value says how convincing it was, for the capture's own log.
fn find_shift(
    previous: &[RowSig],
    current: &[RowSig],
    top: u32,
    usable: u32,
    expected: u32,
) -> (Option<u32>, MatchStats) {
    if usable < MIN_USABLE || previous.len() != current.len() {
        return (None, MatchStats::default());
    }
    // Every frame shares at least this much with the one before it; a scroll
    // that skipped further showed content that cannot be joined.
    let min_overlap = (usable * 3 / 10).max(48).min(usable.saturating_sub(8));
    let max_shift = usable - min_overlap;
    let mut scored: Vec<(u32, f32, u32)> = Vec::with_capacity(max_shift as usize + 1);

    for shift in 0..=max_shift {
        let compared_rows = usable - shift;
        let mut total = 0_u32;
        let mut matched = 0_u32;
        for offset in 0..compared_rows {
            let y = (top + offset) as usize;
            if !current[y].informative {
                continue;
            }
            total += 1;
            // One row of slack: a scroll that stopped between two pixels lands
            // a row either side of the whole-pixel shift.
            let base = y + shift as usize;
            let hit = rows_match(&previous[base], &current[y])
                || (base > 0 && rows_match(&previous[base - 1], &current[y]))
                || (base + 1 < previous.len() && rows_match(&previous[base + 1], &current[y]));
            if hit {
                matched += 1;
            }
        }
        if total < MIN_EVIDENCE {
            continue;
        }
        scored.push((shift, matched as f32 / total as f32, matched));
    }

    let best_ratio = scored.iter().map(|(_, ratio, _)| *ratio).fold(0.0_f32, f32::max);
    let evidence = scored.iter().map(|(_, _, matched)| *matched).max().unwrap_or(0);
    let stats = MatchStats {
        best_ratio,
        evidence,
    };
    if best_ratio < MATCH_RATIO {
        return (None, stats);
    }
    // Content that repeats itself (a table of equal rows) lines up at several
    // shifts. Between near-equal ones, the shift nearest the last scroll is the
    // one that actually happened; on the first scroll, take the smallest.
    let candidates: Vec<u32> = scored
        .iter()
        .filter(|(_, ratio, matched)| *ratio >= best_ratio - TIE_RATIO && *ratio >= MATCH_RATIO && *matched >= 12)
        .map(|(shift, _, _)| *shift)
        .collect();
    if candidates.is_empty() {
        return (None, stats);
    }
    // The slack above lets neighbours tie; between them, the one that lines up
    // row for row is the shift that actually happened, and any slack left in the
    // seam would show up as a doubled or missing line.
    let exact = |shift: u32| -> f32 {
        let compared_rows = usable - shift;
        let mut total = 0_u32;
        let mut matched = 0_u32;
        for offset in 0..compared_rows {
            let y = (top + offset) as usize;
            if !current[y].informative {
                continue;
            }
            total += 1;
            if rows_match(&previous[y + shift as usize], &current[y]) {
                matched += 1;
            }
        }
        if total == 0 {
            0.0
        } else {
            matched as f32 / total as f32
        }
    };
    let scored_exact: Vec<(u32, f32)> = candidates.iter().map(|shift| (*shift, exact(*shift))).collect();
    let best_exact = scored_exact.iter().map(|(_, ratio)| *ratio).fold(0.0_f32, f32::max);
    let finest: Vec<u32> = scored_exact
        .iter()
        .filter(|(_, ratio)| *ratio >= best_exact - TIE_RATIO)
        .map(|(shift, _)| *shift)
        .collect();
    (Some(resolve_tie(&finest, expected)), stats)
}

/// The tie between near-equal shifts: the one nearest the previous scroll, or
/// the smallest when nothing has scrolled yet.
fn resolve_tie(candidates: &[u32], expected: u32) -> u32 {
    if expected == 0 {
        return candidates.iter().copied().min().unwrap_or(1);
    }
    let mut chosen = candidates[0];
    let mut distance = chosen.abs_diff(expected);
    for candidate in candidates.iter().copied() {
        let next = candidate.abs_diff(expected);
        if next < distance || (next == distance && candidate > chosen) {
            chosen = candidate;
            distance = next;
        }
    }
    chosen
}

/// One rolling capture in progress.
struct Session {
    region: Region,
    stitch: Stitcher,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

fn lock() -> MutexGuard<'static, Option<Session>> {
    SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Rolling capture: the view hides its overlay, the user scrolls the content by
/// hand, and every frame taken of the selected region is joined into one
/// picture. The view calls `step` while the scrolling goes on and `finish` when
/// the user stops, so `finish` answers with the whole picture as a PNG data URL.
///
/// The first frame that moves decides which end the picture grows from, so a
/// page scrolled down and a chat scrolled up are both joined in reading order.
#[module]
pub struct ScrollShot;

#[module]
impl ScrollShot {
    /// Starts the capture on the region `x, y, width, height`, in the pixels of
    /// the screen image (`Screen.capture`'s), and takes its first frame.
    /// Resolves with JSON `{"ok":true,"width":…,"height":…}` or
    /// `{"ok":false,"error":"…"}`.
    pub async fn begin(x: f64, y: f64, width: f64, height: f64) -> String {
        match begin_inner(x, y, width, height) {
            Ok(json) => json,
            Err(message) => error(&message),
        }
    }

    /// Captures the region as it is now and joins what moved since the last
    /// frame. Resolves with JSON
    /// `{"ok":true,"state":"same"|"advanced"|"nomatch"|"limit","shift":…,"height":…,"width":…,"frames":…}`.
    pub async fn step() -> String {
        match step_inner() {
            Ok(json) => json,
            Err(message) => error(&message),
        }
    }

    /// Stops scrolling and answers with the joined picture:
    /// `{"ok":true,"dataUrl":"data:image/png;base64,…","width":…,"height":…,"frames":…,"direction":"down"|"up"}`.
    pub async fn finish() -> String {
        let session = lock().take();
        let Some(session) = session else {
            return error("还没有开始长截图");
        };
        let frames = session.stitch.frames();
        let direction = session.stitch.direction().label();
        let width = session.region.width;
        let Some(image) = session.stitch.into_image() else {
            return error("长截图内容为空");
        };
        let height = image.height();
        match encode_png(&image) {
            Ok(bytes) => format!(
                "{{\"ok\":true,\"dataUrl\":\"data:image/png;base64,{}\",\"width\":{width},\"height\":{height},\"frames\":{frames},\"direction\":\"{direction}\"}}",
                crate::BASE64.encode(bytes)
            ),
            Err(message) => error(&message),
        }
    }

    /// Drops the capture in progress without encoding anything.
    pub async fn abort() -> String {
        lock().take();
        "{\"ok\":true}".to_owned()
    }

    /// Appends one line to `%TEMP%\nshsnap-scroll.log`, so a run that ends early
    /// can be told apart from one that never started.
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
    let (frame, _, _, _, _) = primary_monitor_frame()?;
    let region = clamp_region(x, y, width, height, frame.width(), frame.height())?;
    let first = crop(&frame, region);
    let stitcher = Stitcher::auto(first, MAX_SHOT_HEIGHT);
    let width = region.width;
    let height = region.height;
    *guard = Some(Session {
        region,
        stitch: stitcher,
    });
    Ok(format!("{{\"ok\":true,\"width\":{width},\"height\":{height}}}"))
}

fn step_inner() -> Result<String, String> {
    let mut guard = lock();
    let session = guard.as_mut().ok_or_else(|| "还没有开始长截图".to_owned())?;
    let (frame, _, _, _, _) = primary_monitor_frame()?;
    let frame = crop(&frame, session.region);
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
    let frames = session.stitch.frames();
    let (ratio, evidence) = session.stitch.last_match();
    Ok(format!(
        "{{\"ok\":true,\"state\":\"{state}\",\"shift\":{shift},\"height\":{height},\"width\":{width},\"frames\":{frames},\"ratio\":{ratio:.2},\"evidence\":{evidence}}}"
    ))
}

fn clamp_region(x: f64, y: f64, width: f64, height: f64, image_width: u32, image_height: u32) -> Result<Region, String> {
    let left = x.max(0.0).min((image_width.saturating_sub(1)) as f64) as u32;
    let top = y.max(0.0).min((image_height.saturating_sub(1)) as f64) as u32;
    let right = (x + width).max(0.0).min(image_width as f64) as u32;
    let bottom = (y + height).max(0.0).min(image_height as f64) as u32;
    if right <= left + 8 || bottom <= top + 8 {
        return Err("选区太小，长截图至少要 8 × 8".to_owned());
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

/// A PNG of the joined picture, compressed for speed rather than size: a long
/// shot is tens of megapixels and the view waits for it.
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A page of pixels that differ from row to row, so a shift of one row is
    /// visible everywhere (no repeated texture to align by accident).
    fn page(width: u32, height: u32) -> RgbImage {
        RgbImage::from_fn(width, height, |x, y| {
            image::Rgb([
                (x.wrapping_mul(7).wrapping_add(y.wrapping_mul(13))) as u8,
                (x.wrapping_mul(3).wrapping_add(y.wrapping_mul(29))) as u8,
                (x.wrapping_mul(5).wrapping_add(y.wrapping_mul(17))) as u8,
            ])
        })
    }

    /// A banner that is the same on every frame and not flat.
    fn banner(width: u32) -> RgbImage {
        RgbImage::from_fn(width, 1, |x, _| {
            image::Rgb([
                x.wrapping_mul(11) as u8,
                (255_u32).wrapping_sub(x.wrapping_mul(9)) as u8,
                x.wrapping_mul(3) as u8,
            ])
        })
    }

    /// One frame: `header` banner rows, `content` page rows from `offset`, and
    /// `footer` banner rows.
    fn frame(page: &RgbImage, offset: u32, header: u32, footer: u32, height: u32) -> RgbImage {
        let width = page.width();
        let content = height - header - footer;
        let mut out = RgbImage::new(width, height);
        for y in 0..header {
            let row = banner(width);
            for x in 0..width {
                out.put_pixel(x, y, *row.get_pixel(x, 0));
            }
        }
        for y in 0..content {
            for x in 0..width {
                out.put_pixel(x, header + y, *page.get_pixel(x, offset + y));
            }
        }
        for y in 0..footer {
            let row = banner(width);
            for x in 0..width {
                out.put_pixel(x, height - footer + y, *row.get_pixel(x, 0));
            }
        }
        out
    }

    fn stitch_of(first: RgbImage, direction: Direction) -> Stitcher {
        Stitcher::new(first, direction, MAX_SHOT_HEIGHT)
    }

    /// A frame rendered at a fractional scroll offset: each row carries an eighth
    /// of the row below it, as a client that stops between two pixels produces
    /// (enough to break every row hash, little enough to keep the pixels close).
    fn soft_frame(page: &RgbImage, offset: u32, height: u32) -> RgbImage {
        let width = page.width();
        RgbImage::from_fn(width, height, |x, y| {
            let upper = page.get_pixel(x, offset + y);
            let lower = page.get_pixel(x, offset + y + 1);
            image::Rgb([
                ((upper[0] as u16 * 7 + lower[0] as u16) / 8) as u8,
                ((upper[1] as u16 * 7 + lower[1] as u16) / 8) as u8,
                ((upper[2] as u16 * 7 + lower[2] as u16) / 8) as u8,
            ])
        })
    }

    #[test]
    fn joins_frames_going_down() {
        let page = page(120, 800);
        let mut stitch = stitch_of(frame(&page, 0, 0, 0, 200), Direction::Down);
        for offset in [70, 140, 210, 280] {
            assert_eq!(
                stitch.push(frame(&page, offset, 0, 0, 200)),
                Outcome::Advanced { shift: 70 }
            );
        }
        assert_eq!(stitch.height(), 480);
        let joined = stitch.into_image().unwrap();
        for y in 0..480 {
            assert_eq!(joined.get_pixel(60, y), page.get_pixel(60, y), "row {y}");
        }
    }

    #[test]
    fn joins_frames_going_up() {
        // A chat opened at its newest line: each new frame shows content above.
        let page = page(120, 800);
        let mut stitch = stitch_of(frame(&page, 280, 0, 0, 200), Direction::Up);
        for offset in [210, 140, 70] {
            assert_eq!(
                stitch.push(frame(&page, offset, 0, 0, 200)),
                Outcome::Advanced { shift: 70 }
            );
        }
        assert_eq!(stitch.height(), 200 + 210);
        let joined = stitch.into_image().unwrap();
        // The picture reads oldest at the top: rows 70..480 of the page.
        for y in 0..410 {
            assert_eq!(joined.get_pixel(60, y), page.get_pixel(60, 70 + y), "row {y}");
        }
    }

    #[test]
    fn keeps_a_static_footer_once_going_down() {
        let page = page(120, 800);
        // 200 - 30 footer rows leave 170 content rows a frame.
        let mut stitch = stitch_of(frame(&page, 0, 0, 30, 200), Direction::Down);
        for offset in [70, 140, 210] {
            assert_eq!(
                stitch.push(frame(&page, offset, 0, 30, 200)),
                Outcome::Advanced { shift: 70 }
            );
        }
        // 170 content rows, then 3 × 70 content rows; no repeated banner.
        assert_eq!(stitch.height(), 170 + 210);
        let joined = stitch.into_image().unwrap();
        for y in 0..170 {
            assert_eq!(joined.get_pixel(10, y), page.get_pixel(10, y), "row {y}");
        }
        for y in 170..380 {
            assert_eq!(joined.get_pixel(10, y), page.get_pixel(10, y), "row {y}");
        }
    }

    #[test]
    fn keeps_a_static_header_out_of_an_upward_join() {
        // A chat window selected with its title bar: the header is held still at
        // the top, the messages move down as earlier ones arrive.
        let page = page(120, 800);
        let mut stitch = stitch_of(frame(&page, 280, 40, 0, 200), Direction::Up);
        for offset in [210, 140] {
            assert_eq!(
                stitch.push(frame(&page, offset, 40, 0, 200)),
                Outcome::Advanced { shift: 70 }
            );
        }
        // The header is dropped from the first frame and never repeated (a
        // signature straddles two rows, so the last banner row may survive).
        let height = stitch.height();
        assert!((299..=301).contains(&height), "height {height}");
        let joined = stitch.into_image().unwrap();
        let skip = height - 300;
        for y in 0..300 {
            assert_eq!(joined.get_pixel(10, skip + y), page.get_pixel(10, 140 + y), "row {y}");
        }
    }

    #[test]
    fn identical_frames_add_nothing() {
        let page = page(120, 800);
        let mut stitch = stitch_of(frame(&page, 0, 0, 30, 200), Direction::Down);
        assert_eq!(stitch.push(frame(&page, 0, 0, 30, 200)), Outcome::Same);
        assert_eq!(stitch.height(), 200);
    }

    #[test]
    fn a_caret_blink_does_not_count_as_a_move() {
        let page = page(120, 800);
        let mut stitch = stitch_of(frame(&page, 0, 0, 0, 200), Direction::Down);
        let mut blinked = frame(&page, 0, 0, 0, 200);
        // A small caret appears in one corner of one row.
        for x in 40..48 {
            blinked.put_pixel(x, 80, image::Rgb([0, 0, 0]));
        }
        assert_eq!(stitch.push(blinked), Outcome::Same);
        assert_eq!(stitch.height(), 200);
    }

    #[test]
    fn a_scrollbar_thumb_does_not_break_the_join() {
        let page = page(120, 800);
        let mut stitch = stitch_of(frame(&page, 0, 0, 0, 200), Direction::Down);
        let mut next = frame(&page, 70, 0, 0, 200);
        // The thumb sits at the far right of both frames, at a new place.
        for y in 90..110 {
            for x in 113..120 {
                next.put_pixel(x, y, image::Rgb([200, 200, 200]));
            }
        }
        assert_eq!(stitch.push(next), Outcome::Advanced { shift: 70 });
    }

    #[test]
    fn a_subpixel_scroll_still_joins() {
        // The old frame is sharp; the new one was rendered half a pixel lower,
        // so no row is pixel-identical — only their brightness lines up.
        let page = page(120, 800);
        let mut stitch = stitch_of(frame(&page, 0, 0, 0, 200), Direction::Down);
        let soft = soft_frame(&page, 70, 200);
        match stitch.push(soft) {
            Outcome::Advanced { shift } => assert!(shift == 70 || shift == 71, "shift {shift}"),
            other => panic!("expected a join, got {other:?}"),
        }
    }

    #[test]
    fn flat_frames_are_not_aligned() {
        let blank = RgbImage::from_pixel(120, 200, image::Rgb([255, 255, 255]));
        let mut stitch = stitch_of(blank.clone(), Direction::Down);
        assert_eq!(stitch.push(blank), Outcome::Same);
        // A striped line is visible, but a single informative row is no evidence
        // of a shift either.
        let mut moved = RgbImage::from_pixel(120, 200, image::Rgb([255, 255, 255]));
        for x in (0..120).step_by(4) {
            moved.put_pixel(x, 100, image::Rgb([0, 0, 0]));
        }
        assert_eq!(stitch.push(moved), Outcome::NoMatch);
    }

    #[test]
    fn a_jump_past_the_overlap_is_refused() {
        let page = page(120, 900);
        let mut stitch = stitch_of(frame(&page, 0, 0, 0, 200), Direction::Down);
        // 190 rows of a 200-row frame leaves less overlap than the match needs.
        assert_eq!(stitch.push(frame(&page, 190, 0, 0, 200)), Outcome::NoMatch);
        assert_eq!(stitch.height(), 200);
    }

    #[test]
    fn stops_at_the_height_limit() {
        let page = page(120, 900);
        let mut stitch = Stitcher::new(frame(&page, 0, 0, 0, 200), Direction::Down, 280);
        assert_eq!(
            stitch.push(frame(&page, 70, 0, 0, 200)),
            Outcome::Advanced { shift: 70 }
        );
        assert_eq!(stitch.push(frame(&page, 140, 0, 0, 200)), Outcome::Limit);
        assert_eq!(stitch.height(), 270);
    }

    #[test]
    fn a_flat_row_does_not_vote() {
        let blank = RgbImage::from_pixel(40, 1, image::Rgb([20, 20, 20]));
        assert!(!row_signature(&blank, 0).informative);
        let text = page(40, 1);
        assert!(row_signature(&text, 0).informative);
    }
}
