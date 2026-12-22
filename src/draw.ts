import { token } from "nsh";
import type { CanvasProps } from "nsh";
import { fxPatch } from "./fx";
import type { Annotation, ArrowHead, GalleryItem, OcrLine, Pt, Rect } from "./types";

type Ctx2D = Parameters<CanvasProps["draw"]>[0];
type Size = { width: number; height: number };

export interface Scene {
  item: GalleryItem | null;
  zoom: number;
  pan: Pt;
  annotations: Annotation[];
  draft: Annotation | null;
  region: Rect | null;
  /** Interactive crop marquee when the user is cropping the active image. */
  cropRect?: Rect | null;
  /** Lines the local OCR recognised, drawn as subtle highlights. */
  ocrLines: OcrLine[];
  /**
   * Whether this paint draws the picture and the background itself. On screen
   * it is false: the `<Image>` under this canvas draws the picture through the
   * platform's image pipeline (which filters a shrinking bitmap like mipmaps),
   * and this canvas is a transparent layer of annotations over it. Exporting
   * draws everything, at the image's own pixels.
   */
  includeImage: boolean;
}

/** Theme accent for selections, OCR highlights and mosaic placeholders. */
function accentColor(): string {
  return token("primary");
}

function backgroundColor(): string {
  return token("background");
}

/** What each arrow preset draws: its head and whether its line is dashed. */
const ARROW_STYLES: Record<string, { head: ArrowHead; dashed: boolean }> = {
  line: { head: "line", dashed: false },
  arrow: { head: "arrow", dashed: false },
  double: { head: "double", dashed: false },
  dashed: { head: "line", dashed: true },
  dashedArrow: { head: "arrow", dashed: true },
};

/** Text sizes by preset, in image pixels. */
const TEXT_SIZES: Record<string, number> = { small: 18, medium: 24, large: 34 };

/** The font size (in image pixels) a text annotation preset draws at. */
export function textSizeFor(preset?: string): number {
  return TEXT_SIZES[preset ?? "medium"] ?? TEXT_SIZES.medium;
}

/** Radius (in view points) of the round dot marks, by preset. */
const DOT_RADII: Record<string, number> = { small: 4, medium: 7, large: 11 };

/** The radius a dot annotation draws with, in view points. */
export function dotRadiusFor(preset?: string): number {
  return DOT_RADII[preset ?? "medium"] ?? DOT_RADII.medium;
}

/** The centre the image is drawn around, in view points. */
export function centreOf(size: Size, pan: Pt): Pt {
  return { x: size.width / 2 + pan.x, y: size.height / 2 + pan.y };
}

/** View point → image pixel. */
export function toImage(p: Pt, size: Size, item: GalleryItem, zoom: number, pan: Pt): Pt {
  const c = centreOf(size, pan);
  const rad = (item.rotation * Math.PI) / 180;
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const cos = Math.cos(-rad);
  const sin = Math.sin(-rad);
  return {
    x: (dx * cos - dy * sin) / zoom + item.width / 2,
    y: (dx * sin + dy * cos) / zoom + item.height / 2,
  };
}

/** Image pixel → view point. */
export function toView(p: Pt, size: Size, item: GalleryItem, zoom: number, pan: Pt): Pt {
  const c = centreOf(size, pan);
  const rad = (item.rotation * Math.PI) / 180;
  const dx = (p.x - item.width / 2) * zoom;
  const dy = (p.y - item.height / 2) * zoom;
  return {
    x: c.x + dx * Math.cos(rad) - dy * Math.sin(rad),
    y: c.y + dx * Math.sin(rad) + dy * Math.cos(rad),
  };
}

function strokeColour(ctx: Ctx2D, annotation: Annotation) {
  ctx.strokeStyle = annotation.color;
  ctx.fillStyle = annotation.color;
}

/** A filled arrow head at `at`, pointing along `angle`. */
function drawHead(ctx: Ctx2D, at: Pt, angle: number, size: number) {
  ctx.beginPath();
  ctx.moveTo(at.x, at.y);
  ctx.lineTo(
    at.x - size * Math.cos(angle - Math.PI / 7),
    at.y - size * Math.sin(angle - Math.PI / 7),
  );
  ctx.lineTo(
    at.x - size * Math.cos(angle + Math.PI / 7),
    at.y - size * Math.sin(angle + Math.PI / 7),
  );
  ctx.closePath();
  ctx.fill();
}

/** Draws one annotation in image pixels, with `zoom` the image-to-screen scale. */
export function drawAnnotation(ctx: Ctx2D, a: Annotation, zoom: number) {
  const pts = a.points;
  if (pts.length === 0) return;
  const lw = Math.max(0.75, a.width / zoom);
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  strokeColour(ctx, a);

  const first = pts[0];
  const last = pts[pts.length - 1];

  switch (a.tool) {
    case "rect": {
      if (a.preset === "dashedRect") {
        ctx.setLineDash([Math.max(5, lw * 2.6), Math.max(4, lw * 1.9)]);
      }
      ctx.beginPath();
      ctx.rect(first.x, first.y, last.x - first.x, last.y - first.y);
      if (a.preset === "filled") ctx.fill();
      else ctx.stroke();
      if (a.preset === "dashedRect") ctx.setLineDash([]);
      break;
    }
    case "ellipse": {
      ctx.beginPath();
      ctx.ellipse(
        (first.x + last.x) / 2,
        (first.y + last.y) / 2,
        Math.abs(last.x - first.x) / 2,
        Math.abs(last.y - first.y) / 2,
        0,
        0,
        Math.PI * 2,
      );
      if (a.preset === "filled") ctx.fill();
      else ctx.stroke();
      break;
    }
    case "arrow": {
      const style = ARROW_STYLES[a.preset ?? "arrow"] ?? ARROW_STYLES.arrow;
      if (style.dashed) {
        ctx.setLineDash([Math.max(5, lw * 2.6), Math.max(4, lw * 1.9)]);
      }
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
      if (style.dashed) ctx.setLineDash([]);
      const angle = Math.atan2(last.y - first.y, last.x - first.x);
      const size = Math.max(lw * 3.2, 10 / zoom);
      if (style.head !== "line") drawHead(ctx, last, angle, size);
      if (style.head === "double") drawHead(ctx, first, angle + Math.PI, size);
      break;
    }
    case "pen": {
      if (a.preset === "soft") ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      break;
    }
    case "highlight": {
      if (a.preset === "block") {
        ctx.globalAlpha = 0.28;
        ctx.fillRect(
          Math.min(first.x, last.x),
          Math.min(first.y, last.y),
          Math.abs(last.x - first.x),
          Math.abs(last.y - first.y),
        );
        ctx.globalAlpha = 1;
      } else {
        ctx.globalAlpha = 0.32;
        ctx.lineWidth = lw * 4;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i += 1) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      break;
    }
    case "mosaic": {
      // Real pixel mosaic/blur computed by Rust: draw the cached patch at its
      // image-pixel rectangle, or a thin dashed placeholder while it renders.
      const rx = Math.min(first.x, last.x);
      const ry = Math.min(first.y, last.y);
      const rw = Math.abs(last.x - first.x);
      const rh = Math.abs(last.y - first.y);
      if (rw < 2 || rh < 2) break;
      const patch = fxPatch(a.id);
      if (patch) {
        ctx.drawImage(patch.dataUrl, patch.x, patch.y, patch.width, patch.height);
        break;
      }
      ctx.save();
      ctx.setLineDash([Math.max(4, 5 / zoom), Math.max(3, 4 / zoom)]);
      ctx.lineWidth = Math.max(1, 1.5 / zoom);
      ctx.strokeStyle = accentColor();
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
      break;
    }
    case "step": {
      const r = Math.max(lw * 3.4, 13 / zoom);
      ctx.beginPath();
      ctx.arc(first.x, first.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `600 ${r * 1.15}px "DM Sans", sans-serif`;
      ctx.fillStyle = "#131314";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(a.step ?? 1), first.x, first.y);
      break;
    }
    case "dot": {
      // Dot sizes are screen points (like stroke widths), so a small mark stays
      // a small mark at any zoom and exports at its 1:1 pixel size.
      const r = dotRadiusFor(a.preset) / zoom;
      ctx.beginPath();
      ctx.arc(first.x, first.y, r, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "text": {
      const size = textSizeFor(a.preset);
      ctx.font = `600 ${size}px "DM Sans", sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const text = a.text ?? "";
      ctx.lineWidth = Math.max(1.5, size * 0.13);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
      ctx.strokeText(text, first.x, first.y);
      ctx.fillStyle = a.color;
      ctx.fillText(text, first.x, first.y);
      break;
    }
  }
}

function drawEmptyState(ctx: Ctx2D, size: Size) {
  ctx.font = '500 15px "DM Sans", sans-serif';
  ctx.fillStyle = "#9AA0A6";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("打开一张图片，或从左侧图库选择", size.width / 2, size.height / 2 - 12);
  ctx.fillStyle = "#5F6368";
  ctx.font = '400 13px "DM Sans", sans-serif';
  ctx.fillText("也可以点右上角「截图」或按 Alt+A", size.width / 2, size.height / 2 + 14);
}

/** Paints the whole stage: the image, its annotations, the draft and the marquee. */
export function paintScene(ctx: Ctx2D, size: Size, scene: Scene) {
  if (scene.includeImage) {
    ctx.fillStyle = backgroundColor();
    ctx.fillRect(0, 0, size.width, size.height);
  }

  const item = scene.item;
  if (!item) {
    drawEmptyState(ctx, size);
    return;
  }

  ctx.save();
  const c = centreOf(size, scene.pan);
  ctx.translate(c.x, c.y);
  ctx.rotate((item.rotation * Math.PI) / 180);
  ctx.scale(scene.zoom, scene.zoom);
  ctx.translate(-item.width / 2, -item.height / 2);

  try {
    if (scene.includeImage) {
      ctx.drawImage(item.src, 0, 0, item.width, item.height);
    }
  } catch {
    if (scene.includeImage) {
      ctx.fillStyle = "#282A2C";
      ctx.fillRect(0, 0, item.width, item.height);
    }
  }

  // OCR lines sit under the annotations, as a quiet highlight.
  if (scene.ocrLines.length > 0) {
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = accentColor();
    for (const line of scene.ocrLines) {
      ctx.fillRect(line.x, line.y, line.width, line.height);
    }
    ctx.globalAlpha = 1;
  }

  for (const a of scene.annotations) {
    drawAnnotation(ctx, a, scene.zoom);
  }
  if (scene.draft) {
    drawAnnotation(ctx, scene.draft, scene.zoom);
  }

  const region = scene.region;
  if (region) {
    ctx.lineWidth = 1.5 / scene.zoom;
    ctx.strokeStyle = accentColor();
    ctx.setLineDash([6 / scene.zoom, 4 / scene.zoom]);
    ctx.strokeRect(region.x, region.y, region.width, region.height);
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = accentColor();
    ctx.fillRect(region.x, region.y, region.width, region.height);
    ctx.globalAlpha = 1;
  }

  const crop = scene.cropRect;
  if (crop) {
    // Dim outside the crop frame inside the image bounds.
    ctx.fillStyle = "rgba(0, 0, 0, 0.56)";
    ctx.fillRect(0, 0, item.width, Math.max(0, crop.y));
    ctx.fillRect(0, crop.y + crop.height, item.width, Math.max(0, item.height - (crop.y + crop.height)));
    ctx.fillRect(0, crop.y, Math.max(0, crop.x), crop.height);
    ctx.fillRect(crop.x + crop.width, crop.y, Math.max(0, item.width - (crop.x + crop.width)), crop.height);

    ctx.lineWidth = 1.8 / scene.zoom;
    ctx.strokeStyle = accentColor();
    ctx.strokeRect(crop.x, crop.y, crop.width, crop.height);

    // Subtle rule-of-thirds guides inside the crop frame.
    if (crop.width > 24 && crop.height > 24) {
      ctx.lineWidth = 0.8 / scene.zoom;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.beginPath();
      ctx.moveTo(crop.x + crop.width / 3, crop.y);
      ctx.lineTo(crop.x + crop.width / 3, crop.y + crop.height);
      ctx.moveTo(crop.x + (crop.width * 2) / 3, crop.y);
      ctx.lineTo(crop.x + (crop.width * 2) / 3, crop.y + crop.height);
      ctx.moveTo(crop.x, crop.y + crop.height / 3);
      ctx.lineTo(crop.x + crop.width, crop.y + crop.height / 3);
      ctx.moveTo(crop.x, crop.y + (crop.height * 2) / 3);
      ctx.lineTo(crop.x + crop.width, crop.y + (crop.height * 2) / 3);
      ctx.stroke();
    }
  }

  ctx.restore();
}
