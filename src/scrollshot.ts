import { GlobalShortcut, Window } from "nsh/desktop";
import { ScrollShot } from "nshsnap-native";
import { clampRect, finishScrollCapture, savePngDataUrl } from "./io";
import { scrollShotActive, scrollShotStatus, setScrollShotStop } from "./state";
import type { CaptureSession, Rect } from "./types";

/** How long the tool bar shows what is about to happen before it steps aside. */
const HINT_MS = 900;
/** The overlay needs this long to leave the screen before the first frame. */
const HIDE_MS = 350;
/** How often the region is looked at while the content is being scrolled. */
const POLL_MS = 90;
/** The most frames one shot takes. */
const FRAME_CAP = 400;
/** Frames that do not line up before anything joined: the base is not the screen. */
const REBASE_MISSES = 3;

interface ShotReply {
  ok: boolean;
  error?: string;
}

interface StepReply extends ShotReply {
  state: "same" | "advanced" | "nomatch" | "limit";
  shift: number;
  height: number;
  width: number;
  frames: number;
  ratio: number;
  evidence: number;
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

/**
 * Takes a long screenshot of `rect` while the user scrolls the content by hand.
 *
 * The tool bar says what is about to happen, then steps off the screen so the
 * content can be scrolled with the real wheel: nothing is scrolled for the user,
 * because a client may ignore synthetic input and a page may open at either end.
 * Frames of the region are taken as the scrolling goes on and the native side
 * joins the new rows into one picture.
 *
 * Nothing ends it on its own: no pause, no timeout, no limit closes the shot
 * behind the user's back. Escape — registered only for the run — or the capture
 * hotkey pressed again is what says "stop here", and the rows joined so far are
 * kept. A shot that never moved keeps its one frame and says so.
 */
export async function runScrollShot(session: CaptureSession, rect: Rect): Promise<void> {
  const overlay = Window.get("capture");
  const area = clampRect(rect, session.width, session.height);
  let stopped = false;
  let escapeRegistered = false;
  const stop = () => {
    stopped = true;
  };

  setScrollShotStop(stop);
  scrollShotActive.set(true);
  scrollShotStatus.set("长截图：滚动内容 · 按 Esc 结束");
  void ScrollShot.note(`enter ${area.x},${area.y} ${area.width}x${area.height}`);
  try {
    try {
      escapeRegistered = await GlobalShortcut.register("escape", stop);
    } catch {
      // A system without a free Escape: the shot still ends on its own.
      escapeRegistered = false;
    }

    // The overlay covers the desktop and the capture reads the desktop, so it has
    // to be off the screen rather than painted over; the hint above is shown for
    // a moment first, since the tool bar goes with it.
    await sleep(HINT_MS);
    overlay?.hide();
    void ScrollShot.note(`hidden overlay=${overlay ? "yes" : "no"}`);
    await sleep(HIDE_MS);

    const begun = parse<ShotReply & { width: number; height: number }>(
      await ScrollShot.begin(area.x, area.y, area.width, area.height),
    );
    if (!begun.ok) throw new Error(begun.error ?? "无法开始长截图");

    let frames = 1;
    let height = begun.height;
    let segments = 0;
    let misses = 0;
    void ScrollShot.note(`began ${begun.width}x${begun.height}`);

    // Only the user ends this. The overlay is off the screen and nothing here
    // decides that a pause means "done": a pause is just a pause. Escape, or the
    // capture hotkey pressed again, keeps the rows joined so far and ends it.
    while (!stopped) {
      const step = parse<StepReply>(await ScrollShot.step());
      if (!step.ok) throw new Error(step.error ?? "长截图取帧失败");
      frames = step.frames;
      height = step.height;

      if (step.state === "advanced") {
        segments += 1;
        misses = 0;
        scrollShotStatus.set(`长截图 · 已拼接 ${segments} 段 · ${height}px · 按 Esc 结束`);
      } else if (step.state === "nomatch") {
        if (frames < 40) {
          void ScrollShot.note(
            `nomatch frames=${frames} ratio=${step.ratio} evidence=${step.evidence}`,
          );
        }
        // Before anything joined, frames that do not line up mean the first one
        // caught the overlay on its way out: take the region as it is now as the
        // base, instead of comparing against a frame that is no longer there.
        if (segments === 0) {
          misses += 1;
          if (misses >= REBASE_MISSES) {
            misses = 0;
            frames = 1;
            const again = parse<ShotReply & { width: number; height: number }>(
              await ScrollShot.begin(area.x, area.y, area.width, area.height),
            );
            if (!again.ok) throw new Error(again.error ?? "无法开始长截图");
            void ScrollShot.note(`rebased ${again.width}x${again.height}`);
          }
        }
      }

      if (frames >= FRAME_CAP) {
        // Keep the picture, then wait for the key without taking more frames.
        scrollShotStatus.set(`长截图 · 已拼接 ${segments} 段 · 到上限了 · 按 Esc 结束`);
        while (!stopped) await sleep(POLL_MS);
        break;
      }
      await sleep(POLL_MS);
    }
    void ScrollShot.note(`end segments=${segments} frames=${frames} height=${height}`);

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
    void ScrollShot.note(`error ${error instanceof Error ? error.message : String(error)}`);
    // Whatever went wrong, the overlay comes back so the shot can be retried.
    if (overlay) overlay.show();
    try {
      await ScrollShot.abort();
    } catch {
      // Nothing left to drop.
    }
    throw error;
  } finally {
    if (escapeRegistered) {
      try {
        GlobalShortcut.unregister("escape");
      } catch {
        // Registered and already gone.
      }
    }
    setScrollShotStop(null);
    scrollShotActive.set(false);
    scrollShotStatus.set(null);
  }
}
