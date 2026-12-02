import { Canvas, Image, Text, View, effect } from "nsh";
import type { MouseEvent, WheelEvent } from "nsh/types";
import { centreOf, paintScene, toImage } from "../draw";
import type { Pt } from "../types";
import { runOcr } from "../io";
import {
  activeItem,
  actualSize,
  arrowOf,
  arrowStyle,
  color,
  commitAnnotations,
  draft,
  fitToStage,
  lastMessage,
  nextId,
  notify,
  ocrMode,
  openModeOf,
  pan,
  region,
  stageSize,
  stepCounter,
  strokeWidth,
  textDraft,
  tool,
  view,
  zoom,
} from "../state";

type DragState =
  | { kind: "draw" }
  | { kind: "region"; startImage: Pt };

type MiddlePanState = {
  startX: number;
  startY: number;
  panX: number;
  panY: number;
};

let drag: DragState | null = null;
let middlePan: MiddlePanState | null = null;
let fitKey = "";

export function Stage() {
  effect(() => {
    const item = activeItem();
    const size = stageSize();
    if (!item || size.width === 0 || size.height === 0) return;
    // Deliberately exclude `view()` so switching between 看图 and 标注 preserves zoom & pan.
    const key = `${item.id}:${item.rotation}:${Math.round(size.width)}x${Math.round(size.height)}`;
    if (key === fitKey) return;
    fitKey = key;
    // A capture opens at its own pixels: what was on the screen stays as sharp
    // as it was, instead of being shrunk into the viewport on the way in.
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

  /** Left mouse button: select region (OCR) in 看图 mode, or draw/select in 标注 mode. */
  const onTouchStart = (event: { locationX: number; locationY: number }) => {
    if (middlePan) return;
    const item = activeItem();
    if (!item) return;

    const point = imageAt(event.locationX, event.locationY);
    if (!point) return;

    // In 看图 mode (or explicit 框选 OCR mode), left-drag always selects a region for OCR.
    if (view() === "viewer" || ocrMode()) {
      region.set({ x: point.x, y: point.y, width: 0, height: 0 });
      drag = { kind: "region", startImage: point };
      return;
    }

    const currentTool = tool();
    const singlePoint = currentTool === "step" || currentTool === "text";
    const preset = arrowOf(arrowStyle());
    draft.set({
      id: nextId("draft"),
      tool: currentTool,
      color: color(),
      width: strokeWidth(),
      points: singlePoint ? [point] : [point, point],
      text: currentTool === "text" ? textDraft() : undefined,
      step: currentTool === "step" ? stepCounter() : undefined,
      head: currentTool === "arrow" ? preset.head : undefined,
      dashed: currentTool === "arrow" ? preset.dashed : undefined,
    });
    drag = { kind: "draw" };
  };

  const onTouchMove = (event: { locationX: number; locationY: number }) => {
    if (middlePan || !drag) return;
    const item = activeItem();
    if (!item) return;

    const point = imageAt(event.locationX, event.locationY);
    if (!point) return;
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
    const singlePoint = current.tool === "step" || current.tool === "text";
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

    if (state.kind === "draw") {
      const current = draft();
      draft.set(null);
      if (current) {
        commitAnnotations([...item.annotations, current]);
        if (current.tool === "step") stepCounter.set(stepCounter() + 1);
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
      style={{ flex: 1, position: "relative", backgroundColor: "#131314", overflow: "hidden" }}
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
        The picture is an image view, not a canvas draw: the platform's image
        pipeline filters a shrinking bitmap like mipmaps, while a canvas
        minifies a photo in one bilinear step and smears its text. The canvas
        above it is the transparent layer for annotations and the marquee.
      */}
      {(() => {
        const item = activeItem();
        if (!item) return null;
        const scale = zoom();
        const c = centreOf(stageSize(), pan());
        return (
          <Image
            src={item.src}
            style={{
              position: "absolute",
              left: c.x - (item.width * scale) / 2,
              top: c.y - (item.height * scale) / 2,
              width: item.width * scale,
              height: item.height * scale,
              rotate: `${item.rotation}deg`,
              pointerEvents: "none",
            }}
          />
        );
      })()}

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
            ocrLines: item ? item.ocr.lines : [],
            includeImage: false,
          });
        }}
      />

      {/* Bottom-left quiet interaction hint */}
      <View
        style={{
          position: "absolute",
          left: 14,
          bottom: 14,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 4,
          paddingBottom: 4,
          borderRadius: 999,
          backgroundColor: "rgba(30,31,32,0.82)",
          pointerEvents: "none",
        }}
      >
        <Text style={{ fontSize: 11, color: "#9AA0A6" }}>
          {ocrMode() || view() === "viewer"
            ? "左键框选 OCR（自动复制）· 中键拖动平移 · 滚轮缩放"
            : "左键拖动标注 · 中键拖动平移 · 滚轮缩放"}
        </Text>
      </View>

      {/* Bottom-right quiet OCR / action status */}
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
            backgroundColor: "rgba(30,31,32,0.82)",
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
