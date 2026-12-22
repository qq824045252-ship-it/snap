import { Canvas, Image, Text, View, effect, token } from "nsh";
import { Input } from "nsh/base";
import type { MouseEvent, WheelEvent } from "nsh/types";
import { centreOf, paintScene, toImage, toView } from "../draw";
import { clearFxPatches, fxItemSignature, releaseFxImage, requestImageFx } from "../fx";
import type { Pt } from "../types";
import { runOcr } from "../io";
import {
  activeItem,
  actualSize,
  color,
  commitAnnotations,
  cropMode,
  cropRect,
  draft,
  fitToStage,
  inlineText,
  lastMessage,
  nextId,
  ocrMode,
  openModeOf,
  pan,
  presetFor,
  region,
  stageSize,
  stepCounter,
  strokeWidth,
  tool,
  view,
  zoom,
} from "../state";
import { IconButton } from "./AnnotateControls";

type DragState =
  | { kind: "draw" }
  | { kind: "region"; startImage: Pt }
  | { kind: "crop"; startImage: Pt }
  | { kind: "pan"; startX: number; startY: number; panX: number; panY: number };

type MiddlePanState = {
  startX: number;
  startY: number;
  panX: number;
  panY: number;
};

let drag: DragState | null = null;
let middlePan: MiddlePanState | null = null;
let fitKey = "";

function clampToImage(pt: Pt, width: number, height: number): Pt {
  return {
    x: Math.max(0, Math.min(width, pt.x)),
    y: Math.max(0, Math.min(height, pt.y)),
  };
}

/** Commits the on-canvas inline text box into a text annotation if non-empty. */
export function commitInlineText() {
  const current = inlineText();
  inlineText.set(null);
  if (!current) return;
  const text = current.value.trim();
  const item = activeItem();
  if (!text || !item) return;
  commitAnnotations([
    ...item.annotations,
    {
      id: nextId("text"),
      tool: "text",
      color: color(),
      width: strokeWidth(),
      points: [current.point],
      text,
      preset: presetFor("text"),
    },
  ]);
}

export function Stage() {
  let lastFxSignature: string | null = null;
  effect(() => {
    const item = activeItem();
    const signature = item ? fxItemSignature(item) : null;
    if (signature !== lastFxSignature) {
      lastFxSignature = signature;
      clearFxPatches();
      releaseFxImage();
    }
    if (item) {
      for (const annotation of item.annotations) {
        if (annotation.tool === "mosaic") requestImageFx(item, annotation);
      }
    }
  });

  effect(() => {
    const item = activeItem();
    const size = stageSize();
    if (!item || size.width === 0 || size.height === 0) return;
    // Deliberately exclude `view()` so switching between 看图 and 标注 preserves zoom & pan.
    const key = `${item.id}:${item.rotation}:${item.width}x${item.height}:${Math.round(size.width)}x${Math.round(size.height)}`;
    if (key === fitKey) return;
    fitKey = key;
    if (openModeOf(item.id) === "actual") actualSize();
    else fitToStage();
  });

  const imageAt = (x: number, y: number): Pt | null => {
    const item = activeItem();
    if (!item) return null;
    return toImage({ x, y }, stageSize(), item, zoom(), pan());
  };

  /** Middle mouse button pans the canvas in BOTH 看图 and 标注 modes. */
  const onMouseMove = (event: MouseEvent) => {
    if (event.pressedButton === "middle") {
      if (!middlePan) {
        middlePan = {
          startX: event.position.x,
          startY: event.position.y,
          panX: pan().x,
          panY: pan().y,
        };
        return;
      }
      pan.set({
        x: middlePan.panX + (event.position.x - middlePan.startX),
        y: middlePan.panY + (event.position.y - middlePan.startY),
      });
      return;
    }
    if (middlePan) {
      middlePan = null;
    }
  };

  const onMouseUp = (event: MouseEvent) => {
    if (event.button === "middle") {
      middlePan = null;
    }
  };

  const onMouseLeave = () => {
    middlePan = null;
  };

  /**
   * Left mouse button:
   * - Crop mode: drag a crop marquee.
   * - OCR mode: drag a recognition marquee.
   * - Viewer mode: pan the canvas naturally (trackpad & mouse friendly).
   * - Annotate mode: place inline text or draw with the active tool.
   */
  const onTouchStart = (event: { locationX: number; locationY: number }) => {
    if (middlePan) return;
    const item = activeItem();
    if (!item) return;

    const point = imageAt(event.locationX, event.locationY);
    if (!point) return;

    if (cropMode()) {
      const clamped = clampToImage(point, item.width, item.height);
      cropRect.set({ x: clamped.x, y: clamped.y, width: 0, height: 0 });
      drag = { kind: "crop", startImage: clamped };
      return;
    }

    if (ocrMode()) {
      region.set({ x: point.x, y: point.y, width: 0, height: 0 });
      drag = { kind: "region", startImage: point };
      return;
    }

    if (view() === "viewer") {
      drag = {
        kind: "pan",
        startX: event.locationX,
        startY: event.locationY,
        panX: pan().x,
        panY: pan().y,
      };
      return;
    }

    const currentTool = tool();
    if (currentTool === "text") {
      if (inlineText()) commitInlineText();
      inlineText.set({ point, value: "" });
      return;
    }

    if (inlineText()) commitInlineText();

    const singlePoint = currentTool === "step" || currentTool === "dot";
    const preset = presetFor(currentTool);
    draft.set({
      id: nextId("draft"),
      tool: currentTool,
      color: color(),
      width: strokeWidth(),
      points: singlePoint ? [point] : [point, point],
      step: currentTool === "step" ? stepCounter() : undefined,
      preset,
    });
    drag = { kind: "draw" };
  };

  const onTouchMove = (event: { locationX: number; locationY: number }) => {
    if (middlePan || !drag) return;
    const item = activeItem();
    if (!item) return;

    if (drag.kind === "pan") {
      pan.set({
        x: drag.panX + (event.locationX - drag.startX),
        y: drag.panY + (event.locationY - drag.startY),
      });
      return;
    }

    const point = imageAt(event.locationX, event.locationY);
    if (!point) return;

    if (drag.kind === "crop") {
      const clamped = clampToImage(point, item.width, item.height);
      const start = drag.startImage;
      cropRect.set({
        x: Math.min(start.x, clamped.x),
        y: Math.min(start.y, clamped.y),
        width: Math.abs(clamped.x - start.x),
        height: Math.abs(clamped.y - start.y),
      });
      return;
    }

    if (drag.kind === "region") {
      const start = drag.startImage;
      region.set({
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        width: Math.abs(point.x - start.x),
        height: Math.abs(point.y - start.y),
      });
      return;
    }

    const current = draft();
    if (!current) return;
    const singlePoint = current.tool === "step" || current.tool === "dot";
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
    if (!state) return;
    const item = activeItem();
    if (!item) return;

    if (state.kind === "pan") return;

    if (state.kind === "crop") {
      const rect = cropRect();
      if (!rect || rect.width < 4 || rect.height < 4) {
        cropRect.set(null);
      }
      return;
    }

    if (state.kind === "draw") {
      const current = draft();
      draft.set(null);
      if (current) {
        commitAnnotations([...item.annotations, current]);
        if (current.tool === "step") stepCounter.set(stepCounter() + 1);
        if (current.tool === "mosaic") requestImageFx(item, current);
      }
      return;
    }

    if (state.kind === "region") {
      const rect = region();
      region.set(null);
      if (!rect || rect.width < 4 || rect.height < 4) {
        return;
      }
      ocrMode.set(false);
      void runOcr(item, rect);
    }
  };

  const onWheel = (event: WheelEvent) => {
    const item = activeItem();
    const size = stageSize();
    if (!item) return;
    const perUnit = event.deltaMode === "lines" ? 0.1 : 0.0024;
    const current = zoom();
    const next = Math.min(16, Math.max(0.05, current * Math.exp(-event.delta.y * perUnit)));
    if (next === current) return;
    const vx = event.position.x - size.width / 2;
    const vy = event.position.y - size.height / 2;
    const currentPan = pan();
    pan.set({
      x: vx - (next / current) * (vx - currentPan.x),
      y: vy - (next / current) * (vy - currentPan.y),
    });
    zoom.set(next);
  };

  return (
    <View
      testID="annotate-stage"
      class="flex-1 relative bg-background"
      style={{ flex: 1, position: "relative", overflow: "hidden" }}
      onLayout={(event) =>
        stageSize.set({ width: event.bounds.size.width, height: event.bounds.size.height })
      }
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onMouseLeave={onMouseLeave}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      onWheel={onWheel}
    >
      {/*
        The image element is created once and only its props bind to state.
        Wrapping it in an item-reading thunk made every annotation commit (which
        replaces the item object) build a fresh <Image> node, so rapid clicks
        dropped and reloaded the picture — a visible flicker.
      */}
      <Image
        src={activeItem()?.src}
        style={(() => {
          const item = activeItem();
          if (!item) return { display: "none" as const };
          const scale = zoom();
          const c = centreOf(stageSize(), pan());
          return {
            position: "absolute" as const,
            left: c.x - (item.width * scale) / 2,
            top: c.y - (item.height * scale) / 2,
            width: item.width * scale,
            height: item.height * scale,
            rotate: `${item.rotation}deg`,
            pointerEvents: "none" as const,
          };
        })()}
      />

      <Canvas
        style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}
        draw={(ctx, size) => {
          const item = activeItem();
          paintScene(ctx, size, {
            item,
            zoom: zoom(),
            pan: pan(),
            annotations: item ? item.annotations : [],
            draft: draft(),
            region: region(),
            cropRect: cropMode() ? cropRect() : null,
            ocrLines: item ? item.ocr.lines : [],
            includeImage: false,
          });
        }}
      />

      {/* On-canvas inline text editor (P2) */}
      <If when={inlineText()}>
        {(entry) => {
          const item = activeItem();
          if (!item) return null;
          const pos = toView(entry().point, stageSize(), item, zoom(), pan());
          const size = stageSize();
          const left = Math.max(12, Math.min(size.width - 270, pos.x));
          const top = Math.max(12, Math.min(size.height - 130, pos.y - 16));
          return (
            <View
              testID="inline-text-editor"
              // The box sits on the stage's touch surface: a press that lands in
              // it is the input's (typing, caret) and must not read as a click
              // on the picture, which would move the box to where it was struck.
              onTouchStart={(event) => event.stopPropagation()}
              onTouchMove={(event) => event.stopPropagation()}
              onTouchEnd={(event) => event.stopPropagation()}
              onTouchCancel={(event) => event.stopPropagation()}
              style={{
                position: "absolute",
                left,
                top,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingLeft: 8,
                paddingRight: 6,
                paddingTop: 4,
                paddingBottom: 4,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: "rgba(168,199,250,0.45)",
                backgroundColor: "rgba(24,25,26,0.96)",
                pointerEvents: "auto",
              }}
            >
              <Input
                value={entry().value}
                placeholder="输入标注文字…"
                onChange={(event) => {
                  const cur = inlineText();
                  if (cur) inlineText.set({ ...cur, value: event.value });
                }}
                style={{
                  width: 176,
                  height: 28,
                  fontSize: 13,
                  color: color(),
                  placeholderColor: token("muted-foreground"),
                  backgroundColor: token("background"),
                  borderRadius: 6,
                  paddingLeft: 8,
                  paddingRight: 8,
                }}
              />
              <IconButton
                icon="check"
                label="确认文字"
                tone="primary"
                size="sm"
                onPress={commitInlineText}
              />
              <IconButton
                icon="cancel"
                label="取消"
                tone="danger"
                size="sm"
                onPress={() => inlineText.set(null)}
              />
            </View>
          );
        }}
      </If>

      {/* Bottom-right quiet OCR / action status (only shown when meaningful) */}
      <If when={Boolean(lastMessage()) || Boolean(activeItem()?.ocr.statusText)}>
        <View
          style={{
            position: "absolute",
            right: 14,
            bottom: 14,
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 4,
            paddingBottom: 4,
            borderRadius: 999,
            backgroundColor: "rgba(24,25,26,0.82)",
            pointerEvents: "none",
          }}
        >
          <Text style={{ fontSize: 11, color: "#9AA0A6" }}>
            {(() => {
              const item = activeItem();
              if (item && item.ocr.status === "loading") return item.ocr.statusText;
              if (item && item.ocr.status === "error") return `OCR 错误：${item.ocr.error ?? ""}`;
              const message = lastMessage();
              if (message) return message;
              return item?.ocr.statusText ?? "";
            })()}
          </Text>
        </View>
      </If>
    </View>
  );
}
