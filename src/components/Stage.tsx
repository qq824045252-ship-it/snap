import { Canvas, Text, View, effect } from "nsh";
import type { WheelEvent } from "nsh/types";
import { paintScene, toImage } from "../draw";
import type { Pt } from "../types";
import { runOcr } from "../io";
import {
  activeItem,
  color,
  commitAnnotations,
  draft,
  fitToStage,
  nextId,
  notify,
  ocrMode,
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
  | { kind: "pan"; startX: number; startY: number; panX: number; panY: number }
  | { kind: "draw" }
  | { kind: "region"; startImage: Pt };

let drag: DragState | null = null;
let fitKey = "";

export function Stage() {
  effect(() => {
    const item = activeItem();
    const size = stageSize();
    if (!item || size.width === 0 || size.height === 0) return;
    const key = `${item.id}:${item.rotation}:${Math.round(size.width)}x${Math.round(size.height)}:${view()}`;
    if (key === fitKey) return;
    fitKey = key;
    fitToStage();
  });

  const imageAt = (x: number, y: number): Pt | null => {
    const item = activeItem();
    if (!item) return null;
    return toImage({ x, y }, stageSize(), item, zoom(), pan());
  };

  const onTouchStart = (event: { locationX: number; locationY: number }) => {
    const item = activeItem();
    if (!item) return;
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
    const point = imageAt(event.locationX, event.locationY);
    if (!point) return;
    if (ocrMode()) {
      region.set({ x: point.x, y: point.y, width: 0, height: 0 });
      drag = { kind: "region", startImage: point };
      return;
    }
    const currentTool = tool();
    const singlePoint = currentTool === "step" || currentTool === "text";
    draft.set({
      id: nextId("draft"),
      tool: currentTool,
      color: color(),
      width: strokeWidth(),
      points: singlePoint ? [point] : [point, point],
      text: currentTool === "text" ? textDraft() : undefined,
      step: currentTool === "step" ? stepCounter() : undefined,
    });
    drag = { kind: "draw" };
  };

  const onTouchMove = (event: { locationX: number; locationY: number }) => {
    if (!drag) return;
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
    const points =
      current.tool === "pen"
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
        notify("选区太小，重新拖一个框", "info");
        return;
      }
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
      style={{ flex: 1, position: "relative" }}
      onLayout={(event) =>
        stageSize.set({ width: event.bounds.size.width, height: event.bounds.size.height })
      }
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      onWheel={onWheel}
    >
      <Canvas
        style={{ flex: 1 }}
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
          });
        }}
      />
      <View
        style={{
          position: "absolute",
          left: 14,
          bottom: 12,
          paddingLeft: 9,
          paddingRight: 9,
          paddingTop: 4,
          paddingBottom: 4,
          borderRadius: 7,
          backgroundColor: "rgba(19,19,20,0.72)",
        }}
      >
        <Text style={{ fontSize: 10.5, color: "#8E9196" }}>
          {ocrMode()
            ? "拖出选区即运行本地 OCR"
            : view() === "viewer"
              ? "拖动画布平移 · 滚轮缩放"
              : "在图上拖动即可标注"}
        </Text>
      </View>
    </View>
  );
}
