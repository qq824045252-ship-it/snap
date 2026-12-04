import { Screen } from "nshsnap-native";
import { copyPngToClipboard, rememberCapture, savePngDataUrl } from "./io";
import { clampRect, cropCapture } from "./region";
import type { Annotation, CaptureSession, Rect } from "./types";

/** The selected pixels of a capture, annotations included, as a PNG. */
export interface ComposedCapture {
  dataUrl: string;
  width: number;
  height: number;
}

/** The whole captured screen, for the actions taken before a selection exists. */
export function fullScreenRect(session: CaptureSession): Rect {
  return { x: 0, y: 0, width: session.width, height: session.height };
}

/**
 * Crops `rect` out of the captured screen and paints `annotations` over it at
 * the image's own pixels, so the copy and the saved file carry what the user
 * drew, at full resolution.
 */
export async function composeCapture(
  session: CaptureSession,
  rect: Rect,
  annotations: Annotation[],
): Promise<ComposedCapture> {
  // Rust cuts the shot out of the frame it kept and blends the marks in: the
  // whole screen never becomes a PNG here.
  return cropCapture(session, rect, annotations);
}

/** The text OCR reads in `rect` of the captured screen. */
export async function ocrCapture(
  session: CaptureSession,
  rect: Rect,
  onStage?: (statusText: string) => void,
): Promise<{ text: string; lineCount: number }> {
  const area = clampRect(rect, session.width, session.height);
  onStage?.("准备本地 OCR…");
  // Rust reads the region straight from the frame it kept: it scales and pads it
  // the way small selections need, with no PNG and no trip through the UI.
  const raw = await Screen.ocr(area.x, area.y, area.width, area.height);
  const parsed = JSON.parse(raw) as
    | { ok: true; lines: { text: string }[] }
    | { ok: false; error: string };
  if (!parsed.ok) throw new Error(parsed.error);
  const text = parsed.lines.map((line) => line.text).join("\n").trim();
  return { text, lineCount: parsed.lines.length };
}

/** Composes the shot (annotations included), copies it, and keeps it in 截图. */
export async function copyCapture(
  session: CaptureSession,
  rect: Rect,
  annotations: Annotation[],
): Promise<ComposedCapture> {
  const composed = await composeCapture(session, rect, annotations);
  const result = await copyPngToClipboard(composed.dataUrl);
  if (!result.ok) throw new Error(result.error ?? "复制失败");
  rememberCapture(composed.dataUrl, composed.width, composed.height);
  return composed;
}

/** Composes the shot (annotations included), writes it to Pictures, and keeps it in 截图. */
export async function saveCapture(
  session: CaptureSession,
  rect: Rect,
  annotations: Annotation[],
): Promise<ComposedCapture & { path: string }> {
  const composed = await composeCapture(session, rect, annotations);
  const path = await savePngDataUrl(composed.dataUrl);
  rememberCapture(composed.dataUrl, composed.width, composed.height);
  return { ...composed, path };
}
