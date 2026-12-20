import { OffscreenCanvas } from "nsh";
import { Screen } from "nshsnap-native";
import { drawAnnotation } from "./draw";
import { mosaicRegions } from "./fx";
import type { Annotation, CaptureSession, Rect } from "./types";

/** A shot cut out of the capture: the finished pixels, at the selection's size. */
export interface CroppedCapture {
  dataUrl: string;
  width: number;
  height: number;
}

/** `rect` kept inside a `width`×`height` picture. */
export function clampRect(rect: Rect, width: number, height: number): Rect {
  const x = Math.max(0, Math.min(Math.round(rect.x), Math.max(0, width - 1)));
  const y = Math.max(0, Math.min(Math.round(rect.y), Math.max(0, height - 1)));
  const w = Math.max(1, Math.min(Math.round(rect.width), width - x));
  const h = Math.max(1, Math.min(Math.round(rect.height), height - y));
  return { x, y, width: w, height: h };
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 of some bytes, for the one place annotations cross back into Rust. */
function base64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number;
    const b = i + 1 < bytes.length ? (bytes[i + 1] as number) : 0;
    const c = i + 2 < bytes.length ? (bytes[i + 2] as number) : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64[(triple >> 18) & 0x3f];
    out += BASE64[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64[(triple >> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? BASE64[triple & 0x3f] : "=";
  }
  return out;
}

/**
 * The annotations alone, at the crop's own pixels, as a transparent RGBA PNG:
 * Rust blends it over the capture's pixels, so the whole screen never has to be
 * drawn here.
 */
export async function annotationsPng(
  annotations: Annotation[],
  area: Rect,
): Promise<string> {
  const canvas = new OffscreenCanvas(area.width, area.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建绘制上下文");
  // The marks were drawn in whole-screen pixels: move the origin to the crop
  // and draw at 1:1, so a stroke keeps its width.
  ctx.translate(-area.x, -area.y);
  for (const annotation of annotations) drawAnnotation(ctx, annotation, 1);
  const blob = await canvas.convertToBlob({ type: "image/png", scale: 1 });
  return base64(new Uint8Array(await blob.arrayBuffer()));
}

/**
 * Cuts `rect` out of the capture's frame — which never left Rust — and returns
 * it, annotations included, at the selection's own pixels.
 */
export async function cropCapture(
  session: CaptureSession,
  rect: Rect,
  annotations: Annotation[] = [],
): Promise<CroppedCapture> {
  const area = clampRect(rect, session.width, session.height);
  // Mosaics/blur are real pixel work done in Rust on the capture frame; the
  // vector overlay PNG carries only the other marks.
  const mosaics = mosaicRegions(annotations);
  const vectors = annotations.filter((annotation) => annotation.tool !== "mosaic");
  const overlay = vectors.length > 0 ? await annotationsPng(vectors, area) : "";
  const raw = await Screen.crop(
    JSON.stringify({
      x: area.x,
      y: area.y,
      width: area.width,
      height: area.height,
      overlay,
      mosaics,
    }),
  );
  const parsed = JSON.parse(raw) as
    | ({ ok: true } & CroppedCapture)
    | { ok: false; error: string };
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    dataUrl: parsed.dataUrl,
    width: parsed.width,
    height: parsed.height,
  };
}
