import { Canvas, Clipboard, Text, View, effect, keymap, nativeComponent, signal } from "nsh";
import type { Accessor, CanvasProps } from "nsh";
import type { MouseEvent } from "nsh/types";
import { Screen } from "nshsnap-native";
import { cancelCapture, finishCapture } from "../io";
import { copyCapture, fullScreenRect, ocrCapture, saveCapture } from "../capture";
import { SCROLL_PANEL_MAX_HEIGHT, SCROLL_PANEL_MIN_HEIGHT, SCROLL_PANEL_WIDTH, runScrollShot } from "../scrollshot";
import { dotRadiusFor, drawAnnotation, textSizeFor } from "../draw";
import { clearFxPatches, requestCaptureFx } from "../fx";
import {
  color,
  nextId,
  notify,
  presetFor,
  scrollShotActive,
  scrollShotStatus,
  stepCounter,
  strokeWidth,
  textDraft,
  tool,
} from "../state";
import type { Annotation, CaptureSession, DetectedWindow, Pt, Rect } from "../types";
import { CaptureToolbar } from "./CaptureToolbar";
import { Button } from "nsh-omarchy";

type Ctx2D = Parameters<CanvasProps["draw"]>[0];

/**
 * The captured screen, drawn by Rust under this overlay: a Direct2D bitmap made
 * from the frame in Rust's slot, so the pixels never become a PNG or a data URL.
 */
const Backdrop = nativeComponent<{ captureId: number }>("nshsnap/backdrop", {
  props: ["captureId"],
});

interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

function fitViewport(canvasW: number, canvasH: number, imgW: number, imgH: number): Viewport {
  if (canvasW <= 0 || canvasH <= 0 || imgW <= 0 || imgH <= 0) {
    return { x: 0, y: 0, width: canvasW, height: canvasH, scale: 1 };
  }
  const scale = Math.min(canvasW / imgW, canvasH / imgH);
  const width = imgW * scale;
  const height = imgH * scale;
  return {
    x: (canvasW - width) / 2,
    y: (canvasH - height) / 2,
    width,
    height,
    scale,
  };
}

function findWindowAt(windows: DetectedWindow[], pt: Pt): DetectedWindow | null {
  for (const win of windows) {
    if (
      pt.x >= win.x &&
      pt.x <= win.x + win.width &&
      pt.y >= win.y &&
      pt.y <= win.y + win.height
    ) {
      return win;
    }
  }
  return null;
}

function rectBetween(a: Pt, b: Pt): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/** The point brought inside `rect`, so a stroke never spills out of the shot. */
function clampToRect(pt: Pt, rect: Rect): Pt {
  return {
    x: Math.max(rect.x, Math.min(rect.x + rect.width, pt.x)),
    y: Math.max(rect.y, Math.min(rect.y + rect.height, pt.y)),
  };
}

const TOOLBAR_GAP = 10;
const SCREEN_MARGIN = 8;
/** Used until the toolbar has laid itself out once. */
const TOOLBAR_ESTIMATE = { width: 720, height: 76 };

/** The area one annotation actually paints, in overlay points. */
function annotationViewBounds(annotation: Annotation, vp: Viewport): Rect | null {
  const pts = annotation.points;
  if (pts.length === 0) return null;
  const toX = (x: number) => vp.x + x * vp.scale;
  const toY = (y: number) => vp.y + y * vp.scale;

  if (annotation.tool === "text") {
    const p = pts[0];
    const size = textSizeFor(annotation.preset) * vp.scale;
    const pad = 4;
    let width = 0;
    for (const ch of Array.from(annotation.text ?? "")) {
      width += (ch.codePointAt(0) ?? 0) > 0x2e7f ? size : size * 0.62;
    }
    return {
      x: toX(p.x) - pad,
      y: toY(p.y) - pad,
      width: Math.max(size * 0.6, width) + pad * 2,
      height: size * 1.25 + pad * 2,
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    const x = toX(p.x);
    const y = toY(p.y);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  let pad = annotation.width / 2 + 4;
  if (annotation.tool === "highlight") {
    pad = annotation.preset === "block" ? 6 : annotation.width * 2 + 4;
  } else if (annotation.tool === "step") {
    pad = Math.max(annotation.width * 3.4, 13) + 4;
  } else if (annotation.tool === "dot") {
    pad = dotRadiusFor(annotation.preset) + 4;
  } else if (annotation.tool === "arrow") {
    pad = Math.max(annotation.width * 3.2, 10) + 4;
  }
  return {
    x: minX - pad,
    y: minY - pad,
    width: Math.max(1, maxX - minX) + pad * 2,
    height: Math.max(1, maxY - minY) + pad * 2,
  };
}

function intersectRect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

function overlapArea(a: Rect, b: Rect): number {
  const overlap = intersectRect(a, b);
  return overlap ? overlap.width * overlap.height : 0;
}

/**
 * Where the toolbar goes for a selection: under it, as a screenshot tool does,
 * so it never covers the pixels being marked up; above it when the bottom of
 * the screen is in the way, and pinned to the screen edge only when neither
 * side has room (a selection as tall as the screen). A pinned toolbar can land
 * inside the selection, so the marks already on the shot (and the one being
 * drawn) are obstacles: it moves to another edge instead of sitting on them.
 */
function placeToolbar(
  selectionView: { x: number; y: number; width: number; height: number },
  toolbar: { width: number; height: number },
  screen: { width: number; height: number },
  obstacles: Rect[] = [],
) {
  const width = toolbar.width > 0 ? toolbar.width : TOOLBAR_ESTIMATE.width;
  const height = toolbar.height > 0 ? toolbar.height : TOOLBAR_ESTIMATE.height;
  const maxLeft = Math.max(SCREEN_MARGIN, screen.width - width - SCREEN_MARGIN);
  const left = Math.min(Math.max(selectionView.x, SCREEN_MARGIN), maxLeft);

  const below = selectionView.y + selectionView.height + TOOLBAR_GAP;
  const above = selectionView.y - height - TOOLBAR_GAP;
  const candidates: number[] = [];
  const push = (value: number) => {
    const top = Math.min(
      Math.max(SCREEN_MARGIN, value),
      Math.max(SCREEN_MARGIN, screen.height - height - SCREEN_MARGIN),
    );
    if (!candidates.some((existing) => Math.abs(existing - top) < 0.5)) {
      candidates.push(top);
    }
  };
  if (below + height <= screen.height - SCREEN_MARGIN) push(below);
  if (above >= SCREEN_MARGIN) push(above);
  // Neither side fits, or both are taken: stay on screen and try the inside
  // edges and middle of the selection, in that order.
  push(Math.max(SCREEN_MARGIN, screen.height - height - SCREEN_MARGIN));
  push(selectionView.y + TOOLBAR_GAP);
  push(selectionView.y + selectionView.height - height - TOOLBAR_GAP);
  push(selectionView.y + (selectionView.height - height) / 2);

  const visible = obstacles
    .map((rect) => intersectRect(rect, selectionView))
    .filter((rect): rect is Rect => rect !== null);

  let chosenTop = candidates[0];
  let chosenScore = Infinity;
  for (const top of candidates) {
    const bar = { x: left, y: top, width, height };
    const score = visible.reduce((sum, rect) => sum + overlapArea(bar, rect), 0);
    if (score < chosenScore - 0.5) {
      chosenScore = score;
      chosenTop = top;
    }
    if (score === 0) break;
  }
  return { left, top: chosenTop };
}

function drawOverlay(
  ctx: Ctx2D,
  size: { width: number; height: number },
  session: CaptureSession,
  selection: Rect | null,
  dragRect: Rect | null,
  hovered: DetectedWindow | null,
  annotations: Annotation[],
  draft: Annotation | null,
  /** The region the OCR mode is dragging out, in the screen image's pixels. */
  ocrRect: Rect | null,
) {
  const vp = fitViewport(size.width, size.height, session.width, session.height);

  const activeRect: Rect | null = selection ?? dragRect ?? (hovered
    ? { x: hovered.x, y: hovered.y, width: hovered.width, height: hovered.height }
    : null);

  // The capture itself is the native backdrop under this canvas. Dimming leaves
  // the picked region alone by painting four bands around it, instead of the
  // whole screen and then the picture again.
  ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
  if (!activeRect || activeRect.width < 2 || activeRect.height < 2) {
    ctx.fillRect(vp.x, vp.y, vp.width, vp.height);
    return;
  }

  const vx = vp.x + activeRect.x * vp.scale;
  const vy = vp.y + activeRect.y * vp.scale;
  const vw = activeRect.width * vp.scale;
  const vh = activeRect.height * vp.scale;

  // Above, below, left and right of the shot: everything but the selection.
  ctx.fillRect(vp.x, vp.y, vp.width, Math.max(0, vy - vp.y));
  ctx.fillRect(vp.x, vy + vh, vp.width, Math.max(0, vp.y + vp.height - (vy + vh)));
  ctx.fillRect(vp.x, vy, Math.max(0, vx - vp.x), vh);
  ctx.fillRect(vx + vw, vy, Math.max(0, vp.x + vp.width - (vx + vw)), vh);

  // Annotations are kept in the screen image's pixels: put them through the same
  // viewport transform the picture above went through, and clip them to the shot.
  if (annotations.length > 0 || draft) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(vx, vy, vw, vh);
    ctx.clip();
    ctx.translate(vp.x, vp.y);
    ctx.scale(vp.scale, vp.scale);
    for (const annotation of annotations) {
      drawAnnotation(ctx, annotation, vp.scale);
    }
    if (draft) drawAnnotation(ctx, draft, vp.scale);
    ctx.restore();
  }

  // The OCR box: dashed, so it reads as "this part of the picture", not as a mark
  if (ocrRect && ocrRect.width >= 2 && ocrRect.height >= 2) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(vx, vy, vw, vh);
    ctx.clip();
    const ox = vp.x + ocrRect.x * vp.scale;
    const oy = vp.y + ocrRect.y * vp.scale;
    const ow = ocrRect.width * vp.scale;
    const oh = ocrRect.height * vp.scale;
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = "#A8C7FA";
    ctx.fillRect(ox, oy, ow, oh);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#A8C7FA";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(ox, oy, ow, oh);
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Highlight frame: mint-blue for the auto-detected window, tonal blue otherwise
  const isAutoWindow = !selection && !dragRect && Boolean(hovered);
  const accent = isAutoWindow ? "#81C995" : "#A8C7FA";
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.strokeRect(vx, vy, vw, vh);

  // Corner handles for a selection the user made
  if (!isAutoWindow) {
    const handle = 6;
    ctx.fillStyle = "#FFFFFF";
    const corners: [number, number][] = [
      [vx, vy],
      [vx + vw, vy],
      [vx, vy + vh],
      [vx + vw, vy + vh],
    ];
    for (const [cx, cy] of corners) {
      ctx.fillRect(cx - handle / 2, cy - handle / 2, handle, handle);
    }
  }

  // Floating dimension / window title badge above the selection
  const dimText = `${Math.round(activeRect.width)} × ${Math.round(activeRect.height)}`;
  const rawTitle = isAutoWindow && hovered ? hovered.title : "";
  const shortTitle = rawTitle.length > 26 ? `${rawTitle.slice(0, 26)}…` : rawTitle;
  const badgeText = shortTitle ? `${shortTitle} · ${dimText}` : dimText;

  ctx.font = '600 12px "DM Sans", sans-serif';
  const estWidth = Math.min(420, Math.max(92, badgeText.length * 8.5 + 22));
  const badgeH = 26;
  const badgeX = Math.max(vp.x + 8, Math.min(vp.x + vp.width - estWidth - 8, vx));
  const badgeY = vy - badgeH - 8 >= vp.y + 8 ? vy - badgeH - 8 : vy + 8;

  ctx.fillStyle = "rgba(19, 19, 20, 0.88)";
  ctx.fillRect(badgeX, badgeY, estWidth, badgeH);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.strokeRect(badgeX, badgeY, estWidth, badgeH);

  ctx.fillStyle = isAutoWindow ? "#C4EED0" : "#E3E3E3";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, badgeX + 10, badgeY + badgeH / 2);
}

type Drag =
  | {
      kind: "marquee";
      start: Pt;
      /** What was selected before this drag, restored if it turns out to be a click. */
      previous: { selection: Rect | null; annotations: Annotation[] };
    }
  | { kind: "draw" }
  | { kind: "ocr"; start: Pt };

export function CaptureOverlay(props: { session: Accessor<CaptureSession> }) {
  const canvasSize = signal({ width: 0, height: 0 });
  const hoveredWindow = signal<DetectedWindow | null>(null);
  const selection = signal<Rect | null>(null);
  /** The rectangle being dragged out right now, before it is committed. */
  const dragRect = signal<Rect | null>(null);
  const annotations = signal<Annotation[]>([]);
  const draft = signal<Annotation | null>(null);
  const toolbarSize = signal({ width: 0, height: 0 });
  const busy = signal(false);
  const status = signal("");
  /** Reading text: dragging a box instead of drawing a mark, no tool active. */
  const ocrActive = signal(false);
  /** The OCR box being dragged out right now, in the screen image's pixels. */
  const ocrRect = signal<Rect | null>(null);
  const canUndo = signal(false);
  const canRedo = signal(false);

  // Request mosaic/blur patches for marks already on the shot (and re-request
  // after undo/redo); clear cached patches when a new capture starts.
  let lastFxSessionId: number | null = null;
  effect(() => {
    const session = props.session();
    if (session.id !== lastFxSessionId) {
      lastFxSessionId = session.id;
      clearFxPatches();
    }
    for (const annotation of annotations()) {
      if (annotation.tool === "mosaic") requestCaptureFx(session, annotation);
    }
  });

  let drag: Drag | null = null;
  let dragStartView: { x: number; y: number } | null = null;
  let movedEnough = false;
  let past: Annotation[][] = [];
  let future: Annotation[][] = [];

  const syncHistory = () => {
    canUndo.set(past.length > 0);
    canRedo.set(future.length > 0);
  };

  const commit = (next: Annotation[]) => {
    past.push(annotations());
    if (past.length > 50) past.shift();
    future = [];
    annotations.set(next);
    syncHistory();
  };

  const undo = () => {
    const previous = past.pop();
    if (!previous) return;
    future.unshift(annotations());
    annotations.set(previous);
    syncHistory();
  };

  const redo = () => {
    const next = future.shift();
    if (!next) return;
    past.push(annotations());
    annotations.set(next);
    syncHistory();
  };

  const clearAnnotations = () => {
    if (annotations().length === 0) return;
    clearFxPatches();
    commit([]);
    status.set("已清空标注");
  };

  const selectRegion = (rect: Rect) => {
    clearFxPatches();
    selection.set(rect);
    annotations.set([]);
    draft.set(null);
    ocrActive.set(false);
    ocrRect.set(null);
    past = [];
    future = [];
    syncHistory();
    status.set("");
    hoveredWindow.set(null);
  };

  const toImagePoint = (vx: number, vy: number): Pt => {
    const s = props.session();
    const size = canvasSize();
    const vp = fitViewport(size.width, size.height, s.width, s.height);
    return {
      x: Math.max(0, Math.min(s.width, (vx - vp.x) / vp.scale)),
      y: Math.max(0, Math.min(s.height, (vy - vp.y) / vp.scale)),
    };
  };

  const selectedOrFull = (): Rect => selection() ?? fullScreenRect(props.session());

  const copyShot = async () => {
    if (busy()) return;
    const session = props.session();
    busy.set(true);
    status.set("正在复制…");
    try {
      const shot = await copyCapture(session, selectedOrFull(), annotations());
      cancelCapture();
      notify(`已复制 ${shot.width}×${shot.height} 到剪贴板`, "success");
    } catch (error) {
      busy.set(false);
      status.set(error instanceof Error ? error.message : "复制失败");
    }
  };

  const saveShot = async () => {
    if (busy()) return;
    const session = props.session();
    busy.set(true);
    status.set("正在保存…");
    try {
      const shot = await saveCapture(session, selectedOrFull(), annotations());
      cancelCapture();
      notify(`已保存 ${shot.path}`, "success");
    } catch (error) {
      busy.set(false);
      status.set(error instanceof Error ? error.message : "保存失败");
    }
  };

  /** Reads the text of `rect` (screen image pixels) and puts it on the clipboard. */
  const runOcrOn = async (rect: Rect) => {
    if (busy()) return;
    const session = props.session();
    busy.set(true);
    status.set("准备识别文字…");
    try {
      const { text, lineCount } = await ocrCapture(session, rect, (step) => status.set(step));
      if (text.length === 0) {
        status.set("框里没识别到文字");
        return;
      }
      await Clipboard.writeText(text);
      status.set(`已识别 ${lineCount} 行，文字已复制 · 可继续拖框识别`);
    } catch (error) {
      status.set(error instanceof Error ? error.message : "识别失败");
    } finally {
      busy.set(false);
    }
  };

  /**
   * Turns reading on or off. On, no tool is active: a drag inside the selection
   * frames the text to read instead of drawing a mark; picking a tool leaves.
   */
  const toggleOcr = () => {
    const next = !ocrActive();
    ocrActive.set(next);
    draft.set(null);
    ocrRect.set(null);
    status.set(next ? "在选区里拖一个框识别文字 · 点任一工具退出" : "");
  };

  const openAnnotator = () => {
    if (busy()) return;
    void finishCapture(selectedOrFull(), "annotate", annotations());
  };

  /**
   * Takes the selection as a long screenshot: the overlay steps aside, the
   * content is scrolled by hand while frames are joined, and the picture ends up
   * in 截图. Failure leaves the overlay where it was, with the reason on its
   * status line.
   */
  const runLongShot = async () => {
    if (busy()) return;
    busy.set(true);
    status.set("长截图：滚动内容 · 按 Esc 结束");
    try {
      const rect = selectedOrFull();
      const s = props.session();
      const cs = canvasSize();
      const sx = s.width > 0 && cs.width > 0 ? cs.width / s.width : 1;
      const sy = s.height > 0 && cs.height > 0 ? cs.height / s.height : 1;
      const vx = rect.x * sx;
      const vy = rect.y * sy;
      const vw = rect.width * sx;
      const vh = rect.height * sy;
      const panelWidth = SCROLL_PANEL_WIDTH;
      const panelHeight = Math.max(
        SCROLL_PANEL_MIN_HEIGHT,
        Math.min(SCROLL_PANEL_MAX_HEIGHT, Math.round(vh)),
      );
      const fitsRight = vx + vw + 12 + panelWidth <= cs.width - 8;
      const fitsLeft = vx - 12 - panelWidth >= 8;
      const panelX = fitsRight
        ? vx + vw + 12
        : fitsLeft
          ? vx - 12 - panelWidth
          : Math.max(8, cs.width - panelWidth - 12);
      const panelY = Math.max(8, Math.min(cs.height - panelHeight - 8, vy));
      await runScrollShot(s, rect, { x: panelX, y: panelY, width: panelWidth, height: panelHeight });
    } catch (error) {
      status.set(error instanceof Error ? error.message : "长截图失败");
    } finally {
      busy.set(false);
    }
  };

  const reselect = () => {
    clearFxPatches();
    selection.set(null);
    annotations.set([]);
    draft.set(null);
    past = [];
    future = [];
    syncHistory();
    status.set("");
    hoveredWindow.set(null);
  };

  keymap.bind("escape", () => cancelCapture());
  keymap.bind(
    "enter",
    () => {
      void copyShot();
    },
    { when: "notEditing" },
  );
  keymap.bind(
    "mod+c",
    () => {
      void copyShot();
    },
    { when: "notEditing" },
  );
  keymap.bind(
    "mod+s",
    () => {
      void saveShot();
    },
    { when: "notEditing" },
  );
  keymap.bind("mod+z", undo, { when: "notEditing" });
  keymap.bind("mod+y", redo, { when: "notEditing" });
  keymap.bind("mod+shift+z", redo, { when: "notEditing" });
  keymap.bind(
    "mod+shift+l",
    () => {
      void runLongShot();
    },
    { when: "notEditing" },
  );

  // The overlay opens from the tray hotkey, while another app still owns the
  // keyboard: Windows keeps it there, so the window never hears Enter or Escape
  // on its own. Take the foreground for this window (the platform's
  // `SetForegroundWindow` is refused for a process that only got a hotkey, so
  // the native side attaches to the foreground thread first).
  effect(() => {
    const take = () => {
      void Screen.focusOverlay().catch(() => {});
    };
    take();
    const timers = [60, 180, 400].map((delay) => setTimeout(take, delay));
    return () => timers.forEach(clearTimeout);
  });

  const onMouseMove = (event: MouseEvent) => {
    if (drag || selection()) return;
    const pt = toImagePoint(event.position.x, event.position.y);
    hoveredWindow.set(findWindowAt(props.session().windows, pt));
  };

  const onTouchStart = (event: { locationX: number; locationY: number }) => {
    if (busy()) return;
    const pt = toImagePoint(event.locationX, event.locationY);
    dragStartView = { x: event.locationX, y: event.locationY };
    movedEnough = false;

    const current = selection();
    if (current && pt.x >= current.x && pt.x <= current.x + current.width && pt.y >= current.y && pt.y <= current.y + current.height) {
      if (ocrActive()) {
        const start = clampToRect(pt, current);
        ocrRect.set({ x: start.x, y: start.y, width: 0, height: 0 });
        drag = { kind: "ocr", start };
        return;
      }
      const currentTool = tool();
      const singlePoint = currentTool === "step" || currentTool === "dot" || currentTool === "text";
      const start = clampToRect(pt, current);
      const preset = presetFor(currentTool);
      draft.set({
        id: nextId("draft"),
        tool: currentTool,
        color: color(),
        width: strokeWidth(),
        points: singlePoint ? [start] : [start, start],
        text: currentTool === "text" ? textDraft() : undefined,
        step: currentTool === "step" ? stepCounter() : undefined,
        preset,
      });
      drag = { kind: "draw" };
      return;
    }

    // Dragging outside the selection starts a new one; a plain click keeps it.
    drag = {
      kind: "marquee",
      start: pt,
      previous: { selection: current, annotations: annotations() },
    };
    selection.set(null);
    annotations.set([]);
    draft.set(null);
  };

  const onTouchMove = (event: { locationX: number; locationY: number }) => {
    if (!drag) return;
    if (dragStartView) {
      const dx = Math.abs(event.locationX - dragStartView.x);
      const dy = Math.abs(event.locationY - dragStartView.y);
      if (dx > 5 || dy > 5) movedEnough = true;
    }
    const pt = toImagePoint(event.locationX, event.locationY);

    if (drag.kind === "marquee") {
      if (!movedEnough) return;
      dragRect.set(rectBetween(drag.start, pt));
      return;
    }

    if (drag.kind === "ocr") {
      if (!movedEnough) return;
      const rect = selection();
      if (!rect) return;
      ocrRect.set(rectBetween(drag.start, clampToRect(pt, rect)));
      return;
    }

    const current = draft();
    const rect = selection();
    if (!current || !rect) return;
    const point = clampToRect(pt, rect);
    const singlePoint = current.tool === "step" || current.tool === "dot" || current.tool === "text";
    const freehand = current.tool === "pen" || current.tool === "highlight";
    const points = freehand
      ? [...current.points, point]
      : singlePoint
        ? [current.points[0]]
        : [current.points[0], point];
    draft.set({ ...current, points });
  };

  const onTouchEnd = () => {
    const state = drag;
    drag = null;
    dragStartView = null;
    if (!state) return;

    if (state.kind === "marquee") {
      const rect = dragRect();
      dragRect.set(null);
      if (!movedEnough) {
        // A click with no drag: keep the previous selection, or snap the window
        // under the cursor when there was none.
        if (!state.previous.selection) {
          const snapped =
            findWindowAt(props.session().windows, state.start) ?? hoveredWindow();
          if (snapped) {
            selectRegion({
              x: snapped.x,
              y: snapped.y,
              width: snapped.width,
              height: snapped.height,
            });
          }
        } else {
          selection.set(state.previous.selection);
          annotations.set(state.previous.annotations);
        }
        return;
      }
      if (rect && rect.width >= 4 && rect.height >= 4) {
        selectRegion(rect);
        return;
      }
      // A drag too small to be a selection leaves the previous one as it was.
      selection.set(state.previous.selection);
      annotations.set(state.previous.annotations);
      return;
    }

    if (state.kind === "ocr") {
      const rect = ocrRect();
      ocrRect.set(null);
      if (!rect || rect.width < 4 || rect.height < 4) {
        status.set("拖一个框再识别 · 点任一工具退出");
        return;
      }
      void runOcrOn(rect);
      return;
    }

    const current = draft();
    draft.set(null);
    if (!current) return;
    const meaningful = movedEnough || current.tool === "step" || current.tool === "dot" || current.tool === "text";
    if (!meaningful) return;
    commit([...annotations(), current]);
    if (current.tool === "step") stepCounter.set(stepCounter() + 1);
    if (current.tool === "mosaic") requestCaptureFx(props.session(), current);
  };

  // A right click does nothing on purpose: it used to cancel the capture, and
  // losing a marked-up selection to a stray right click was worse than having
  // no shortcut at all. Esc and the 取消 button still leave the overlay.
  const onContextMenu = () => {};

  const toolbarAnchor = () => {
    const sel = selection();
    const size = canvasSize();
    const session = props.session();
    if (!sel || size.width === 0 || size.height === 0) return { left: 0, top: 0 };
    const vp = fitViewport(size.width, size.height, session.width, session.height);
    const obstacles: Rect[] = [];
    const all = annotations();
    const currentDraft = draft();
    for (const annotation of currentDraft ? [...all, currentDraft] : all) {
      const bounds = annotationViewBounds(annotation, vp);
      if (bounds) obstacles.push(bounds);
    }
    return placeToolbar(
      {
        x: vp.x + sel.x * vp.scale,
        y: vp.y + sel.y * vp.scale,
        width: sel.width * vp.scale,
        height: sel.height * vp.scale,
      },
      toolbarSize(),
      size,
      obstacles,
    );
  };

  const measureToolbar = (size: { width: number; height: number }) => {
    const current = toolbarSize();
    if (Math.abs(current.width - size.width) > 0.5 || Math.abs(current.height - size.height) > 0.5) {
      toolbarSize.set(size);
    }
  };

  return (
    <View style={{ flex: 1, position: "relative", backgroundColor: "#0B0C0D" }}>
      {/*
        The pointer handlers live on the capture surface alone: the bars and the
        toolbar are its siblings, so pressing a button never bubbles into the
        surface. Otherwise that press reads as a click on the desktop beneath —
        it clears the drag rect or snaps the window under the button.
      */}
      <View
        style={{ flex: 1, cursor: "crosshair", backgroundColor: "#0B0C0D" }}
        onLayout={(event) =>
          canvasSize.set({ width: event.bounds.size.width, height: event.bounds.size.height })
        }
        onMouseMove={onMouseMove}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        onContextMenu={onContextMenu}
      >
        <Backdrop
          captureId={props.session().id}
          style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
        />
        <Canvas
          style={{ flex: 1 }}
          draw={(ctx, size) =>
            drawOverlay(
              ctx,
              size,
              props.session(),
              selection(),
              dragRect(),
              hoveredWindow(),
              annotations(),
              draft(),
              ocrRect(),
            )
          }
        />
      </View>

      {/* Top instruction & quick fullscreen bar */}
      <View
        style={{
          position: "absolute",
          left: 16,
          right: 16,
          top: 16,
          alignItems: "center",
          pointerEvents: "box-none",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 14,
            paddingRight: 8,
            paddingTop: 6,
            paddingBottom: 6,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.12)",
            backgroundColor: "rgba(24,25,26,0.92)",
            pointerEvents: "auto",
          }}
        >
          <Text
            style={{
              fontSize: 12,
              color: scrollShotActive() ? "#FFD479" : "#E3E3E3",
            }}
          >
            {scrollShotActive()
              ? (scrollShotStatus() ?? "长截图：滚动内容 · 按 Esc 结束")
              : "拖动选区或单击窗口 · 工具条跟随选区 · 拖动标注 · Enter 复制 · Esc 取消"}
          </Text>
          <Button
            label="全屏"
            size="small"
            onPress={() =>
              selectRegion({
                x: 0,
                y: 0,
                width: props.session().width,
                height: props.session().height,
              })
            }
          />
          <Button label="取消" variant="danger" size="small" onPress={cancelCapture} />
        </View>
      </View>

      <If when={Boolean(selection()) && !dragRect()}>
        <CaptureToolbar
          anchor={toolbarAnchor()}
          onMeasure={measureToolbar}
          ocrActive={ocrActive()}
          onOcr={toggleOcr}
          onLongShot={() => void runLongShot()}
          onPickTool={(id) => {
            ocrActive.set(false);
            ocrRect.set(null);
            status.set("");
            tool.set(id);
          }}
          onCopy={() => void copyShot()}
          onSave={() => void saveShot()}
          onAnnotate={openAnnotator}
          onReselect={reselect}
          onCancel={cancelCapture}
          onUndo={undo}
          onRedo={redo}
          onClear={clearAnnotations}
          canUndo={canUndo()}
          canRedo={canRedo()}
          hasAnnotations={annotations().length > 0}
          busy={busy()}
          status={status()}
        />
      </If>
    </View>
  );
}
