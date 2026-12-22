import type { CanvasProps } from "nsh";

type Ctx2D = Parameters<CanvasProps["draw"]>[0];

/** Every glyph the toolbars and top bar draw, in an 18 × 18 box. */
export type IconName =
  | "arrow"
  | "line"
  | "double"
  | "dashed"
  | "dashedArrow"
  | "rect"
  | "rectFilled"
  | "rectDashed"
  | "ellipse"
  | "ellipseFilled"
  | "pen"
  | "penSoft"
  | "highlight"
  | "highlightBlock"
  | "mosaic"
  | "mosaicPixel"
  | "mosaicBlur"
  | "step"
  | "dot"
  | "dotSmall"
  | "dotMedium"
  | "dotLarge"
  | "text"
  | "textSmall"
  | "textMedium"
  | "textLarge"
  | "undo"
  | "redo"
  | "trash"
  | "ocr"
  | "ocrFull"
  | "longshot"
  | "copy"
  | "save"
  | "annotate"
  | "reselect"
  | "cancel"
  | "check"
  | "minus"
  | "plus"
  | "reset"
  | "sidebar"
  | "settings"
  | "fit"
  | "rotate"
  | "crop"
  | "prev"
  | "next"
  | "imagePlus"
  | "folder"
  | "camera";

const BOX = 18;

/** Two strokes forming an arrow head at `(x, y)` pointing along `angle`. */
function head(ctx: Ctx2D, x: number, y: number, angle: number, size = 3.4) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle - 0.55), y - size * Math.sin(angle - 0.55));
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle + 0.55), y - size * Math.sin(angle + 0.55));
  ctx.stroke();
}

/** The "turn back" arrow drawn by undo, mirrored for redo. */
function undoGlyph(ctx: Ctx2D) {
  ctx.beginPath();
  ctx.moveTo(7, 11.6);
  ctx.lineTo(3.4, 8);
  ctx.lineTo(7, 4.4);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(3.4, 8);
  ctx.lineTo(9.6, 8);
  ctx.quadraticCurveTo(14.6, 8, 14.6, 11.6);
  ctx.lineTo(14.6, 13.6);
  ctx.stroke();
}

/** A circular arrow, for resetting the step counter or rotating. */
function resetGlyph(ctx: Ctx2D) {
  const cx = 9;
  const cy = 9;
  const r = 5;
  const from = -Math.PI * 0.42;
  const to = Math.PI * 1.35;
  ctx.beginPath();
  ctx.arc(cx, cy, r, from, to);
  ctx.stroke();
  head(ctx, cx + r * Math.cos(to), cy + r * Math.sin(to), to + Math.PI / 2);
}

/**
 * Paints one toolbar glyph with its own strokes, so the button can pick the ink
 * it wants (active, disabled, danger) instead of carrying an image per state.
 */
export function paintIcon(
  ctx: Ctx2D,
  size: { width: number; height: number },
  name: IconName,
  color: string,
) {
  const scale = Math.max(0.1, Math.min(size.width, size.height) / BOX);
  ctx.save();
  ctx.translate((size.width - BOX * scale) / 2, (size.height - BOX * scale) / 2);
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  switch (name) {
    case "arrow": {
      ctx.beginPath();
      ctx.moveTo(4, 14);
      ctx.lineTo(13.8, 4.2);
      ctx.stroke();
      head(ctx, 13.8, 4.2, -Math.PI / 4, 3.6);
      break;
    }
    case "line": {
      ctx.beginPath();
      ctx.moveTo(4.2, 13.8);
      ctx.lineTo(13.8, 4.2);
      ctx.stroke();
      break;
    }
    case "double": {
      ctx.beginPath();
      ctx.moveTo(4.2, 13.8);
      ctx.lineTo(13.8, 4.2);
      ctx.stroke();
      head(ctx, 13.8, 4.2, -Math.PI / 4, 3.4);
      head(ctx, 4.2, 13.8, (Math.PI * 3) / 4, 3.4);
      break;
    }
    case "dashed": {
      ctx.setLineDash([3, 2.4]);
      ctx.beginPath();
      ctx.moveTo(4.2, 13.8);
      ctx.lineTo(13.8, 4.2);
      ctx.stroke();
      ctx.setLineDash([]);
      break;
    }
    case "dashedArrow": {
      ctx.setLineDash([3, 2.4]);
      ctx.beginPath();
      ctx.moveTo(4.2, 13.8);
      ctx.lineTo(13.8, 4.2);
      ctx.stroke();
      ctx.setLineDash([]);
      head(ctx, 13.8, 4.2, -Math.PI / 4, 3.4);
      break;
    }
    case "rect": {
      ctx.beginPath();
      ctx.roundRect(3.4, 5, 11.2, 8, 1.4);
      ctx.stroke();
      break;
    }
    case "rectFilled": {
      ctx.beginPath();
      ctx.roundRect(3.4, 5, 11.2, 8, 1.4);
      ctx.fill();
      break;
    }
    case "rectDashed": {
      ctx.setLineDash([2.6, 2]);
      ctx.beginPath();
      ctx.roundRect(3.4, 5, 11.2, 8, 1.4);
      ctx.stroke();
      ctx.setLineDash([]);
      break;
    }
    case "ellipse": {
      ctx.beginPath();
      ctx.ellipse(9, 9, 5.8, 4.4, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case "ellipseFilled": {
      ctx.beginPath();
      ctx.ellipse(9, 9, 5.8, 4.4, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "pen": {
      ctx.beginPath();
      ctx.moveTo(11.4, 3.6);
      ctx.lineTo(14.4, 6.6);
      ctx.lineTo(7.4, 13.6);
      ctx.lineTo(3.9, 14.1);
      ctx.lineTo(4.4, 10.6);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(10.2, 4.8);
      ctx.lineTo(13.2, 7.8);
      ctx.stroke();
      break;
    }
    case "penSoft": {
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(11.4, 3.6);
      ctx.lineTo(14.4, 6.6);
      ctx.lineTo(7.4, 13.6);
      ctx.lineTo(3.9, 14.1);
      ctx.lineTo(4.4, 10.6);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
      break;
    }
    case "highlight": {
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(5.4, 12.8);
      ctx.lineTo(12.6, 5.6);
      ctx.stroke();
      ctx.restore();
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(5.4, 12.8);
      ctx.lineTo(12.6, 5.6);
      ctx.stroke();
      break;
    }
    case "highlightBlock": {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.roundRect(3.6, 5.6, 10.8, 6.8, 1);
      ctx.fill();
      ctx.restore();
      break;
    }
    case "mosaic":
    case "mosaicPixel": {
      const cells = [
        [3.6, 3.6],
        [10.8, 3.6],
        [7.2, 7.2],
        [3.6, 10.8],
        [10.8, 10.8],
      ];
      for (const [cx, cy] of cells) {
        ctx.fillRect(cx, cy, 3.4, 3.4);
      }
      ctx.save();
      ctx.globalAlpha = 0.35;
      const alt = [
        [7.2, 3.6],
        [3.6, 7.2],
        [10.8, 7.2],
        [7.2, 10.8],
      ];
      for (const [cx, cy] of alt) {
        ctx.fillRect(cx, cy, 3.4, 3.4);
      }
      ctx.restore();
      break;
    }
    case "mosaicBlur": {
      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.roundRect(3.2, 4.4, 11.6, 9.2, 2.4);
      ctx.fill();
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.roundRect(5.2, 6.4, 7.6, 5.2, 1.4);
      ctx.fill();
      ctx.restore();
      break;
    }
    case "step": {
      ctx.beginPath();
      ctx.arc(9, 9, 5.6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = '600 8.5px "DM Sans", sans-serif';
      ctx.fillText("1", 9, 9.4);
      break;
    }
    case "dot": {
      ctx.beginPath();
      ctx.arc(9, 9, 4.2, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "dotSmall": {
      ctx.beginPath();
      ctx.arc(9, 9, 2.2, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "dotMedium": {
      ctx.beginPath();
      ctx.arc(9, 9, 3.6, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "dotLarge": {
      ctx.beginPath();
      ctx.arc(9, 9, 5.6, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "text": {
      ctx.beginPath();
      ctx.moveTo(4.4, 4.6);
      ctx.lineTo(13.6, 4.6);
      ctx.moveTo(9, 4.6);
      ctx.lineTo(9, 13.8);
      ctx.stroke();
      break;
    }
    case "textSmall": {
      ctx.beginPath();
      ctx.moveTo(5.8, 6.6);
      ctx.lineTo(12.2, 6.6);
      ctx.moveTo(9, 6.6);
      ctx.lineTo(9, 12.2);
      ctx.stroke();
      break;
    }
    case "textMedium": {
      ctx.beginPath();
      ctx.moveTo(4.8, 5.6);
      ctx.lineTo(13.2, 5.6);
      ctx.moveTo(9, 5.6);
      ctx.lineTo(9, 13.4);
      ctx.stroke();
      break;
    }
    case "textLarge": {
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(3.8, 4.2);
      ctx.lineTo(14.2, 4.2);
      ctx.moveTo(9, 4.2);
      ctx.lineTo(9, 14.6);
      ctx.stroke();
      break;
    }
    case "undo": {
      undoGlyph(ctx);
      break;
    }
    case "redo": {
      ctx.save();
      ctx.translate(BOX, 0);
      ctx.scale(-1, 1);
      undoGlyph(ctx);
      ctx.restore();
      break;
    }
    case "trash": {
      ctx.beginPath();
      ctx.moveTo(4.4, 5.6);
      ctx.lineTo(13.6, 5.6);
      ctx.moveTo(7.2, 5.6);
      ctx.lineTo(7.6, 3.8);
      ctx.lineTo(10.4, 3.8);
      ctx.lineTo(10.8, 5.6);
      ctx.moveTo(6, 5.6);
      ctx.lineTo(6.9, 14.2);
      ctx.lineTo(11.1, 14.2);
      ctx.lineTo(12, 5.6);
      ctx.stroke();
      break;
    }
    case "ocr": {
      ctx.save();
      ctx.setLineDash([2.1, 1.9]);
      ctx.beginPath();
      ctx.roundRect(3.2, 3.2, 11.6, 11.6, 1.2);
      ctx.stroke();
      ctx.restore();
      ctx.font = '700 8px "DM Sans", sans-serif';
      ctx.fillText("T", 9, 9.6);
      break;
    }
    case "ocrFull": {
      ctx.beginPath();
      ctx.roundRect(3.2, 3.2, 11.6, 11.6, 1.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(6, 6.8);
      ctx.lineTo(12, 6.8);
      ctx.moveTo(6, 9.4);
      ctx.lineTo(12, 9.4);
      ctx.moveTo(6, 12);
      ctx.lineTo(9.8, 12);
      ctx.stroke();
      break;
    }
    case "longshot": {
      ctx.beginPath();
      ctx.roundRect(2.6, 2.4, 7.8, 4.8, 1);
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(2.6, 8.8, 7.8, 4.8, 1);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(14.4, 3.4);
      ctx.lineTo(14.4, 12.6);
      ctx.stroke();
      head(ctx, 14.4, 13.2, Math.PI / 2, 2.6);
      break;
    }
    case "copy": {
      ctx.beginPath();
      ctx.roundRect(3.4, 3.4, 8.2, 8.2, 1.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(6.6, 6.6, 8, 8, 1.2);
      ctx.stroke();
      break;
    }
    case "save": {
      ctx.beginPath();
      ctx.moveTo(9, 3.8);
      ctx.lineTo(9, 11);
      ctx.stroke();
      head(ctx, 9, 11, Math.PI / 2, 3.2);
      ctx.beginPath();
      ctx.moveTo(4.2, 11.8);
      ctx.lineTo(4.2, 14.2);
      ctx.lineTo(13.8, 14.2);
      ctx.lineTo(13.8, 11.8);
      ctx.stroke();
      break;
    }
    case "annotate": {
      ctx.beginPath();
      ctx.roundRect(3.2, 3.6, 11.6, 10.8, 1.4);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(6.2, 11.2);
      ctx.lineTo(11.4, 6.6);
      ctx.stroke();
      head(ctx, 11.4, 6.6, -Math.PI / 4, 2.8);
      break;
    }
    case "reselect": {
      ctx.save();
      ctx.setLineDash([2.1, 1.9]);
      ctx.beginPath();
      ctx.roundRect(4, 4, 10, 10, 1.2);
      ctx.stroke();
      ctx.restore();
      break;
    }
    case "cancel": {
      ctx.beginPath();
      ctx.arc(9, 9, 5.6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(6.9, 6.9);
      ctx.lineTo(11.1, 11.1);
      ctx.moveTo(11.1, 6.9);
      ctx.lineTo(6.9, 11.1);
      ctx.stroke();
      break;
    }
    case "check": {
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(4.2, 9.4);
      ctx.lineTo(7.6, 12.8);
      ctx.lineTo(13.8, 5.6);
      ctx.stroke();
      break;
    }
    case "minus": {
      ctx.beginPath();
      ctx.moveTo(4.8, 9);
      ctx.lineTo(13.2, 9);
      ctx.stroke();
      break;
    }
    case "plus": {
      ctx.beginPath();
      ctx.moveTo(4.8, 9);
      ctx.lineTo(13.2, 9);
      ctx.moveTo(9, 4.8);
      ctx.lineTo(9, 13.2);
      ctx.stroke();
      break;
    }
    case "reset": {
      resetGlyph(ctx);
      break;
    }
    case "sidebar": {
      ctx.beginPath();
      ctx.roundRect(3, 3.8, 12, 10.4, 1.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(7.2, 3.8);
      ctx.lineTo(7.2, 14.2);
      ctx.stroke();
      break;
    }
    case "settings": {
      ctx.beginPath();
      ctx.arc(9, 9, 2.3, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 6; i += 1) {
        const a = (i * Math.PI) / 3;
        ctx.beginPath();
        ctx.moveTo(9 + Math.cos(a) * 4.2, 9 + Math.sin(a) * 4.2);
        ctx.lineTo(9 + Math.cos(a) * 5.8, 9 + Math.sin(a) * 5.8);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(9, 9, 4.2, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case "fit": {
      ctx.beginPath();
      ctx.moveTo(3.6, 6.8);
      ctx.lineTo(3.6, 3.6);
      ctx.lineTo(6.8, 3.6);
      ctx.moveTo(11.2, 3.6);
      ctx.lineTo(14.4, 3.6);
      ctx.lineTo(14.4, 6.8);
      ctx.moveTo(14.4, 11.2);
      ctx.lineTo(14.4, 14.4);
      ctx.lineTo(11.2, 14.4);
      ctx.moveTo(6.8, 14.4);
      ctx.lineTo(3.6, 14.4);
      ctx.lineTo(3.6, 11.2);
      ctx.stroke();
      break;
    }
    case "rotate": {
      const cx = 9;
      const cy = 9;
      const r = 4.8;
      const from = -Math.PI * 0.75;
      const to = Math.PI * 0.65;
      ctx.beginPath();
      ctx.arc(cx, cy, r, from, to);
      ctx.stroke();
      head(ctx, cx + r * Math.cos(to), cy + r * Math.sin(to), to + Math.PI / 2, 3);
      break;
    }
    case "crop": {
      ctx.beginPath();
      ctx.moveTo(6, 3.2);
      ctx.lineTo(6, 12);
      ctx.lineTo(14.8, 12);
      ctx.moveTo(3.2, 6);
      ctx.lineTo(12, 6);
      ctx.lineTo(12, 14.8);
      ctx.stroke();
      break;
    }
    case "prev": {
      ctx.beginPath();
      ctx.moveTo(11, 4.6);
      ctx.lineTo(6.6, 9);
      ctx.lineTo(11, 13.4);
      ctx.stroke();
      break;
    }
    case "next": {
      ctx.beginPath();
      ctx.moveTo(7, 4.6);
      ctx.lineTo(11.4, 9);
      ctx.lineTo(7, 13.4);
      ctx.stroke();
      break;
    }
    case "imagePlus": {
      ctx.beginPath();
      ctx.roundRect(3.2, 4, 11.6, 10, 1.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(4.4, 12);
      ctx.lineTo(7.4, 8.8);
      ctx.lineTo(10, 11.2);
      ctx.lineTo(11.8, 9.6);
      ctx.lineTo(13.8, 12);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(11.4, 6.8, 1, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "folder": {
      ctx.beginPath();
      ctx.moveTo(3.2, 5.4);
      ctx.lineTo(7.4, 5.4);
      ctx.lineTo(8.8, 6.8);
      ctx.lineTo(14.8, 6.8);
      ctx.lineTo(14.8, 13.6);
      ctx.lineTo(3.2, 13.6);
      ctx.closePath();
      ctx.stroke();
      break;
    }
    case "camera": {
      ctx.beginPath();
      ctx.roundRect(3.2, 5.2, 11.6, 8.4, 1.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(6.4, 5.2);
      ctx.lineTo(7.4, 3.6);
      ctx.lineTo(10.6, 3.6);
      ctx.lineTo(11.6, 5.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(9, 9.4, 2.2, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
  }

  ctx.restore();
}
