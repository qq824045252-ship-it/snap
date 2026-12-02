import { OffscreenCanvas, signal } from "nsh";
import type { ImageAsset } from "nsh/types";
import type { GalleryItem } from "./types";

/**
 * The viewer draws the image through the canvas' bilinear filter, which has no
 * mipmaps: a 2560-wide screenshot shown at the fit zoom (~45%) is sampled from
 * the full-resolution bitmap in one step, and its text smears. Keeping half and
 * quarter sized copies lets the same draw land near 1:1, so what is on screen
 * keeps the strokes the screen had.
 *
 * Each level is made once, on demand, by halving the one above it (a two-step
 * halving is much closer to a box filter than one 0.45 step), then encoded
 * because `drawImage` takes a URL rather than a canvas.
 */

/** Bumped when a level lands, so a canvas that draws it runs again. */
export const mipVersion = signal(0);

/** Below this on-screen scale a full-resolution draw visibly smears. */
const MIN_ON_SCREEN_SCALE = 0.55;
const MAX_LEVEL = 3;
/** Levels kept across all images; the oldest go first. */
const MAX_ENTRIES = 24;

const urls = new Map<string, string>();
const wanted = new Map<string, number>();
const running = new Set<string>();
const keys = new WeakMap<GalleryItem, string>();

/** The pyramid level to draw `item` at `zoom` from: 0 is the image itself. */
export function mipLevelFor(zoom: number): number {
  for (let level = 0; level <= MAX_LEVEL; level++) {
    if (zoom * 2 ** level >= MIN_ON_SCREEN_SCALE) return level;
  }
  return MAX_LEVEL;
}

/**
 * The ready level closest to `level` (never above it), or `null` while it is
 * still being made — the caller draws the level it has meanwhile.
 */
export function mipFor(item: GalleryItem, level: number): { url: string; scale: number } | null {
  if (level <= 0) return null;
  const key = keyOf(item);
  if ((wanted.get(key) ?? 0) < level) wanted.set(key, level);
  void pump(item, key);
  for (let current = level; current >= 1; current--) {
    const url = urls.get(`${key}:${current}`);
    if (url) return { url, scale: 2 ** current };
  }
  return null;
}

function keyOf(item: GalleryItem): string {
  const known = keys.get(item);
  if (known) return known;
  const key = `${item.id}|${item.width}x${item.height}`;
  keys.set(item, key);
  return key;
}

/** Makes the levels this image wants, one after another, from the one above. */
async function pump(item: GalleryItem, key: string) {
  if (running.has(key)) return;
  running.add(key);
  try {
    for (let level = 1; level <= MAX_LEVEL; level++) {
      if ((wanted.get(key) ?? 0) < level) break;
      if (urls.has(`${key}:${level}`)) continue;
      const previous: { url: string | ImageAsset; width: number; height: number } =
        level === 1
          ? { url: item.src, width: item.width, height: item.height }
          : {
              url: urls.get(`${key}:${level - 1}`) ?? "",
              width: Math.max(1, Math.round(item.width / 2 ** (level - 1))),
              height: Math.max(1, Math.round(item.height / 2 ** (level - 1))),
            };
      if (!previous.url) break;
      const width = Math.max(1, Math.round(previous.width / 2));
      const height = Math.max(1, Math.round(previous.height / 2));
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.drawImage(previous.url, 0, 0, previous.width, previous.height, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: "image/png", scale: 1 });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      urls.set(`${key}:${level}`, `data:image/png;base64,${toBase64(bytes)}`);
      trim();
      mipVersion.set(mipVersion() + 1);
    }
  } catch {
    // A level that cannot be made leaves the image at the one before it.
  } finally {
    running.delete(key);
  }
}

function trim() {
  while (urls.size > MAX_ENTRIES) {
    const oldest = urls.keys().next().value;
    if (oldest === undefined) return;
    urls.delete(oldest);
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x2000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}
