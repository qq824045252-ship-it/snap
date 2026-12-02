import { OffscreenCanvas } from "nsh";
import { drawAnnotation } from "./draw";
import {
  bytesToBase64,
  clampRect,
  copyPngToClipboard,
  recognizeImageRegion,
  rememberCapture,
  savePngDataUrl,
} from "./io";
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
  const area = clampRect(rect, session.width, session.height);
  const canvas = new OffscreenCanvas(area.width, area.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建绘制上下文");
  ctx.drawImage(
    session.dataUrl,
    area.x,
    area.y,
    area.width,
    area.height,
    0,
    0,
    area.width,
    area.height,
  );
  if (annotations.length > 0) {
    // The annotations were drawn in whole-screen pixels: move the origin to
    // the crop, and draw at 1:1 so a stroke keeps its width.
    ctx.save();
    ctx.translate(-area.x, -area.y);
    for (const annotation of annotations) drawAnnotation(ctx, annotation, 1);
    ctx.restore();
  }
  const blob = await canvas.convertToBlob({ type: "image/png", scale: 1 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    dataUrl: `data:image/png;base64,${bytesToBase64(bytes)}`,
    width: area.width,
    height: area.height,
  };
}

/** The text OCR reads in `rect` of the captured screen. */
export async function ocrCapture(
  session: CaptureSession,
  rect: Rect,
  onStage?: (statusText: string) => void,
): Promise<{ text: string; lineCount: number }> {
  const { lines } = await recognizeImageRegion(
    session.dataUrl,
    session.width,
    session.height,
    rect,
    (statusText) => onStage?.(statusText),
  );
  return { text: lines.map((line) => line.text).join("\n").trim(), lineCount: lines.length };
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
