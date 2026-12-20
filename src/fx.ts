import { OffscreenCanvas, signal } from "nsh";
import { ImageFx } from "nshsnap-native";
import type { Annotation, CaptureSession, GalleryItem } from "./types";

/**
 * Front-end cache of real mosaic/blur patches computed in Rust.
 *
 * `drawAnnotation` draws a patch (a PNG data URL of just the annotated
 * rectangle) at its image-pixel position; while a patch is still being made it
 * draws a thin dashed placeholder. Patches are keyed by annotation id and
 * cleared when the active image or capture changes.
 */
export interface FxPatch {
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const fxRevision = signal(0);

const patches = new Map<string, FxPatch>();
const signatures = new Map<string, string>();
const pending = new Set<string>();
let generation = 0;

/** The patch for an annotation, or `null` while Rust is still rendering it. */
export function fxPatch(annotationId: string): FxPatch | null {
  fxRevision();
  return patches.get(annotationId) ?? null;
}

/** Drops every cached patch (switching image, selection, capture, export). */
export function clearFxPatches() {
  generation += 1;
  patches.clear();
  signatures.clear();
  pending.clear();
  fxRevision.set(fxRevision() + 1);
}

/** Drops Rust's cached decoded gallery image (switch, crop). */
export function releaseFxImage() {
  void ImageFx.releaseImage().catch(() => {});
}

/** Identity of the pixels a gallery item currently shows (id + source). */
export function fxItemSignature(item: GalleryItem): string {
  const src = item.src;
  const srcKey =
    typeof src === "string"
      ? src.startsWith("data:")
        ? `data:${src.length}:${src.slice(0, 40)}:${src.slice(-40)}`
        : src
      : `asset:${src.url}`;
  return `${item.id}|${srcKey}|${item.width}x${item.height}`;
}

/** Image-pixel rectangle of a mosaic annotation (drawn like a rectangle). */
export function annotationRect(annotation: Annotation): {
  x: number;
  y: number;
  width: number;
  height: number;
} | null {
  const first = annotation.points[0];
  const last = annotation.points[annotation.points.length - 1];
  if (!first || !last) return null;
  const x = Math.min(first.x, last.x);
  const y = Math.min(first.y, last.y);
  const width = Math.abs(last.x - first.x);
  const height = Math.abs(last.y - first.y);
  if (width < 2 || height < 2) return null;
  return { x, y, width, height };
}

function modeOf(annotation: Annotation): "pixel" | "blur" {
  return annotation.preset === "blur" ? "blur" : "pixel";
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x2000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

const assetDataUrls = new Map<string, string>();

/** Bundled assets have no file path: rasterize them once to a PNG data URL. */
export async function itemDataUrl(item: GalleryItem): Promise<string | null> {
  if (typeof item.src === "string") {
    return item.src.startsWith("data:") ? item.src : null;
  }
  const cached = assetDataUrls.get(item.id);
  if (cached) return cached;
  try {
    const canvas = new OffscreenCanvas(Math.max(1, item.width), Math.max(1, item.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(item.src, 0, 0, item.width, item.height);
    const blob = await canvas.convertToBlob({ type: "image/png", scale: 1 });
    const url = `data:image/png;base64,${base64(new Uint8Array(await blob.arrayBuffer()))}`;
    assetDataUrls.set(item.id, url);
    return url;
  } catch {
    return null;
  }
}

interface FxReply {
  ok: boolean;
  dataUrl?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  error?: string;
}

function acceptPatch(annotationId: string, raw: string, myGeneration: number): boolean {
  if (myGeneration !== generation) return false;
  try {
    const reply = JSON.parse(raw) as FxReply;
    if (
      !reply.ok ||
      !reply.dataUrl ||
      typeof reply.x !== "number" ||
      typeof reply.y !== "number" ||
      typeof reply.width !== "number" ||
      typeof reply.height !== "number"
    ) {
      return false;
    }
    patches.set(annotationId, {
      dataUrl: reply.dataUrl,
      x: reply.x,
      y: reply.y,
      width: reply.width,
      height: reply.height,
    });
    fxRevision.set(fxRevision() + 1);
    return true;
  } catch {
    // Ignore malformed replies; the placeholder stays.
    return false;
  }
}

/** Allows the same region to be requested again after a failed attempt. */
function forgetSignature(annotationId: string, signature: string) {
  if (signatures.get(annotationId) === signature) {
    signatures.delete(annotationId);
  }
}

/** Asks Rust for a mosaic/blur patch of the current capture's region. */
export function requestCaptureFx(session: CaptureSession, annotation: Annotation) {
  if (annotation.tool !== "mosaic") return;
  const rect = annotationRect(annotation);
  if (!rect) return;
  const mode = modeOf(annotation);
  const strength = annotation.width;
  const signature = `capture:${session.id}|${rect.x},${rect.y},${rect.width},${rect.height}|${mode}|${strength}`;
  if (signatures.get(annotation.id) === signature) return;
  if (pending.has(annotation.id)) return;
  signatures.set(annotation.id, signature);
  pending.add(annotation.id);
  const myGeneration = generation;
  const args = JSON.stringify({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    mode,
    strength,
  });
  void ImageFx.captureRegionFx(args)
    .then((raw) => {
      if (!acceptPatch(annotation.id, raw, myGeneration) && myGeneration === generation) {
        forgetSignature(annotation.id, signature);
      }
    })
    .catch(() => {
      if (myGeneration === generation) forgetSignature(annotation.id, signature);
    })
    .finally(() => {
      if (myGeneration === generation) pending.delete(annotation.id);
    });
}

/** Asks Rust for a mosaic/blur patch of a gallery image's region. */
export function requestImageFx(item: GalleryItem, annotation: Annotation) {
  if (annotation.tool !== "mosaic") return;
  const rect = annotationRect(annotation);
  if (!rect) return;
  const mode = modeOf(annotation);
  const strength = annotation.width;
  const source = item.filePath && !item.cropped ? `file:${item.filePath}` : `item:${item.id}`;
  const signature = `${source}|${rect.x},${rect.y},${rect.width},${rect.height}|${mode}|${strength}`;
  if (signatures.get(annotation.id) === signature) return;
  if (pending.has(annotation.id)) return;
  signatures.set(annotation.id, signature);
  pending.add(annotation.id);
  const myGeneration = generation;
  const annotationId = annotation.id;
  void (async () => {
    try {
      const filePath = item.filePath && !item.cropped ? item.filePath : undefined;
      const dataUrl = filePath ? undefined : await itemDataUrl(item);
      if (!filePath && !dataUrl) {
        if (myGeneration === generation) forgetSignature(annotationId, signature);
        return;
      }
      const raw = await ImageFx.imageRegionFx(
        JSON.stringify({
          itemId: item.id,
          filePath,
          dataUrl,
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          mode,
          strength,
        }),
      );
      if (!acceptPatch(annotationId, raw, myGeneration) && myGeneration === generation) {
        forgetSignature(annotationId, signature);
      }
    } catch {
      // Keep the dashed placeholder; clearing the signature lets a later
      // request with the same parameters retry instead of staying stuck.
      if (myGeneration === generation) forgetSignature(annotationId, signature);
    } finally {
      if (myGeneration === generation) pending.delete(annotationId);
    }
  })();
}

/** Clears cached mosaic/blur patches when a gallery item is replaced or cropped. */
export function resetFxForItem(itemId: string) {
  assetDataUrls.delete(itemId);
  clearFxPatches();
  releaseFxImage();
}

export interface FxRegionPayload {
  x: number;
  y: number;
  width: number;
  height: number;
  mode: "pixel" | "blur";
  strength: number;
}

/** Mosaic/blur annotations as the JSON regions `Screen.crop` and `ImageFx.compose` take. */
export function mosaicRegions(annotations: Annotation[]): FxRegionPayload[] {
  const regions: FxRegionPayload[] = [];
  for (const annotation of annotations) {
    if (annotation.tool !== "mosaic") continue;
    const rect = annotationRect(annotation);
    if (!rect) continue;
    regions.push({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      mode: modeOf(annotation),
      strength: annotation.width,
    });
  }
  return regions;
}
