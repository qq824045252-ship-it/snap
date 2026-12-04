import { Screen, ScrollShot } from "nshsnap-native";
import { clampRect, finishScrollCapture, savePngDataUrl } from "./io";
import {
  captureSession,
  notify,
  scrollShotActive,
  scrollShotSession,
  scrollShotStatus,
  setScrollShotActions,
} from "./state";
import type { CaptureSession, Rect } from "./types";

/** Wait for the static full-screen capture overlay to leave the desktop before sampling. */
const HIDE_MS = 220;
/** Fast region-only polling interval while the user scrolls by hand. */
const POLL_MS = 65;
/** Consecutive unmatched frames before showing the "scrolled too fast" hint. */
const WARN_MISSES = 3;

export const SCROLL_PANEL_WIDTH = 236;
export const SCROLL_PANEL_MIN_HEIGHT = 280;
export const SCROLL_PANEL_MAX_HEIGHT = 540;

interface ShotReply {
  ok: boolean;
  error?: string;
}

interface BeginReply extends ShotReply {
  width: number;
  height: number;
  preview?: string;
}

interface StepReply extends ShotReply {
  state: "same" | "advanced" | "nomatch" | "limit";
  shift: number;
  height: number;
  width: number;
  frames: number;
  err: number;
  evidence: number;
  preview?: string;
}

interface FinishReply extends ShotReply {
  dataUrl: string;
  width: number;
  height: number;
  frames: number;
  direction: "down" | "up";
}

function parse<T extends ShotReply>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return { ok: false, error: "原生返回的内容无法解析" } as T;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface PanelPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Manual long screenshot with a WeChat-style live preview side panel parked
 * outside the selected region so mouse wheel and clicks go straight to the
 * underlying window.
 */
export async function runScrollShot(
  session: CaptureSession,
  rect: Rect,
  panel?: PanelPlacement,
): Promise<void> {
  const area = clampRect(rect, session.width, session.height);
  const barX = Math.max(8, Math.round(panel?.x ?? area.x + area.width + 12));
  const barY = Math.max(8, Math.round(panel?.y ?? area.y));
  const panelWidth = Math.round(panel?.width ?? SCROLL_PANEL_WIDTH);
  const panelHeight = Math.round(panel?.height ?? 420);
  let mode: "running" | "finish" | "cancel" = "running";

  const stopAndFinish = () => {
    if (mode === "running") mode = "finish";
  };
  const stopAndCancel = () => {
    if (mode === "running") mode = "cancel";
  };

  setScrollShotActions(stopAndFinish, stopAndCancel);
  scrollShotActive.set(true);
  scrollShotStatus.set("长截图：请滚动内容 · 点「完成」结束");
  void ScrollShot.note(`enter ${area.x},${area.y} ${area.width}x${area.height} panel=${barX},${barY} ${panelWidth}x${panelHeight}`);

  // Close the frozen screenshot overlay completely before grabbing live desktop frames.
  captureSession.set(null);
  // The overlay is gone: the full-screen frame in Rust's slot goes with it.
  void Screen.release();
  await sleep(HIDE_MS);

  try {
    const begun = parse<BeginReply>(
      await ScrollShot.begin(area.x, area.y, area.width, area.height),
    );
    if (!begun.ok) throw new Error(begun.error ?? "无法开始长截图");
    void ScrollShot.note(`began ${begun.width}x${begun.height}`);

    let segments = 0;
    let height = begun.height;
    let preview = begun.preview ?? "";
    let consecutiveMisses = 0;

    // Show the side live preview panel outside the capture area.
    scrollShotSession.set({
      area,
      screenWidth: session.width,
      screenHeight: session.height,
      barX,
      barY,
      panelWidth,
      panelHeight,
      preview,
      segments: 0,
      height,
      warning: null,
      limitReached: false,
    });

    while (mode === "running") {
      const step = parse<StepReply>(await ScrollShot.step());
      if (!step.ok) throw new Error(step.error ?? "长截图取帧失败");
      height = step.height;

      if (step.state === "advanced") {
        segments += 1;
        consecutiveMisses = 0;
        if (step.preview) preview = step.preview;
        const msg = `长截图 · 已拼接 ${segments} 段 · ${height}px`;
        scrollShotStatus.set(msg);
        scrollShotSession.set({
          area,
          screenWidth: session.width,
          screenHeight: session.height,
          barX,
          barY,
          panelWidth,
          panelHeight,
          preview,
          segments,
          height,
          warning: null,
          limitReached: false,
        });
      } else if (step.state === "nomatch") {
        consecutiveMisses += 1;
        if (consecutiveMisses <= 6) {
          void ScrollShot.note(
            `nomatch seg=${segments} err=${step.err} evidence=${step.evidence}`,
          );
        }
        if (consecutiveMisses >= WARN_MISSES) {
          scrollShotSession.set({
            area,
            screenWidth: session.width,
            screenHeight: session.height,
            barX,
            barY,
            panelWidth,
            panelHeight,
            preview,
            segments,
            height,
            warning: "滚太快了，请稍回滚一点",
            limitReached: false,
          });
        }
      } else if (step.state === "limit") {
        scrollShotStatus.set(`长截图 · 已达最大高度 (${height}px) · 请点「完成」`);
        scrollShotSession.set({
          area,
          screenWidth: session.width,
          screenHeight: session.height,
          barX,
          barY,
          panelWidth,
          panelHeight,
          preview,
          segments,
          height,
          warning: null,
          limitReached: true,
        });
        while (mode === "running") {
          await sleep(POLL_MS);
        }
        break;
      }

      await sleep(POLL_MS);
    }

    scrollShotSession.set(null);

    if (mode === "cancel") {
      void ScrollShot.note(`cancelled segments=${segments} height=${height}`);
      await ScrollShot.abort();
      notify("已取消长截图", "info");
      return;
    }

    void ScrollShot.note(`finish segments=${segments} height=${height}`);
    const shot = parse<FinishReply>(await ScrollShot.finish());
    if (!shot.ok || !shot.dataUrl) throw new Error(shot.error ?? "长截图合成失败");

    const path = await savePngDataUrl(shot.dataUrl, "longshot");
    finishScrollCapture(
      {
        dataUrl: shot.dataUrl,
        width: shot.width,
        height: shot.height,
        frames: shot.frames,
      },
      path,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void ScrollShot.note(`error ${message}`);
    scrollShotSession.set(null);
    try {
      await ScrollShot.abort();
    } catch {
      // Ignore cleanup failure.
    }
    notify(`长截图失败：${message}`, "error");
    throw error;
  } finally {
    setScrollShotActions(null, null);
    scrollShotActive.set(false);
    scrollShotStatus.set(null);
    scrollShotSession.set(null);
  }
}
