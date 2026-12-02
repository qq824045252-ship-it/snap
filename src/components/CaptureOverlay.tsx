import { Canvas, Text, View, effect, keymap, signal } from "nsh";
import type { Accessor, CanvasProps } from "nsh";
import type { MouseEvent } from "nsh/types";
import { Screen } from "nshsnap-native";
import { cancelCapture, finishCapture } from "../io";
import type { CaptureSession, DetectedWindow, Pt, Rect } from "../types";
import { Chip } from "./Chip";

type Ctx2D = Parameters<CanvasProps["draw"]>[0];

interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

function fitViewport(canvasW: number, canvasH: number, imgW: number, imgH: number): Viewport {
  if (canvasW <= 0 || canvasH <= 0 || imgW <= 0 || imgH <= 0) {
    return { x: 0, y: 0, width: canvasW, height: canvasH, scale: 1 };
  }
  const scale = Math.min(canvasW / imgW, canvasH / imgH);
  const width = imgW * scale;
  const height = imgH * scale;
  return {
    x: (canvasW - width) / 2,
    y: (canvasH - height) / 2,
    width,
    height,
    scale,
  };
}

function findWindowAt(windows: DetectedWindow[], pt: Pt): DetectedWindow | null {
  for (const win of windows) {
    if (
      pt.x >= win.x &&
      pt.x <= win.x + win.width &&
      pt.y >= win.y &&
      pt.y <= win.y + win.height
    ) {
      return win;
    }
  }
  return null;
}

function drawOverlay(
  ctx: Ctx2D,
  size: { width: number; height: number },
  session: CaptureSession,
  selection: Rect | null,
  hovered: DetectedWindow | null,
) {
  ctx.fillStyle = "#0B0C0D";
  ctx.fillRect(0, 0, size.width, size.height);

  const vp = fitViewport(size.width, size.height, session.width, session.height);

  // Full desktop screenshot background
  try {
    ctx.drawImage(session.dataUrl, vp.x, vp.y, vp.width, vp.height);
  } catch {
    // Fallback solid background if image decode is still warming.
  }

  // Dim mask across the whole screen
  ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
  ctx.fillRect(vp.x, vp.y, vp.width, vp.height);

  const activeRect: Rect | null = selection ?? (hovered
    ? { x: hovered.x, y: hovered.y, width: hovered.width, height: hovered.height }
    : null);

  if (!activeRect || activeRect.width < 2 || activeRect.height < 2) {
    return;
  }

  const vx = vp.x + activeRect.x * vp.scale;
  const vy = vp.y + activeRect.y * vp.scale;
  const vw = activeRect.width * vp.scale;
  const vh = activeRect.height * vp.scale;

  // Reveal sharp un-dimmed capture inside active rect
  ctx.save();
  try {
    ctx.drawImage(
      session.dataUrl,
      activeRect.x,
      activeRect.y,
      activeRect.width,
      activeRect.height,
      vx,
      vy,
      vw,
      vh,
    );
  } catch {
    // Ignore transient decode failure.
  }

  // Highlight frame: mint-blue for auto-detected window, tonal blue for custom drag
  const isAutoWindow = !selection && Boolean(hovered);
  const accent = isAutoWindow ? "#81C995" : "#A8C7FA";
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.strokeRect(vx, vy, vw, vh);

  // Corner handles for custom selection
  if (!isAutoWindow) {
    const handle = 6;
    ctx.fillStyle = "#FFFFFF";
    const corners: [number, number][] = [
      [vx, vy],
      [vx + vw, vy],
      [vx, vy + vh],
      [vx + vw, vy + vh],
    ];
    for (const [cx, cy] of corners) {
      ctx.fillRect(cx - handle / 2, cy - handle / 2, handle, handle);
    }
  }

  // Floating dimension / window title badge above the selection
  const dimText = `${Math.round(activeRect.width)} × ${Math.round(activeRect.height)}`;
  const rawTitle = isAutoWindow && hovered ? hovered.title : "";
  const shortTitle = rawTitle.length > 26 ? `${rawTitle.slice(0, 26)}…` : rawTitle;
  const badgeText = shortTitle ? `${shortTitle} · ${dimText}` : dimText;

  ctx.font = '600 12px "DM Sans", sans-serif';
  const estWidth = Math.min(420, Math.max(92, badgeText.length * 8.5 + 22));
  const badgeH = 26;
  const badgeX = Math.max(vp.x + 8, Math.min(vp.x + vp.width - estWidth - 8, vx));
  const badgeY = vy - badgeH - 8 >= vp.y + 8 ? vy - badgeH - 8 : vy + 8;

  ctx.fillStyle = "rgba(19, 19, 20, 0.88)";
  ctx.fillRect(badgeX, badgeY, estWidth, badgeH);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.strokeRect(badgeX, badgeY, estWidth, badgeH);

  ctx.fillStyle = isAutoWindow ? "#C4EED0" : "#E3E3E3";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, badgeX + 10, badgeY + badgeH / 2);
  ctx.restore();
}

export function CaptureOverlay(props: { session: Accessor<CaptureSession> }) {
  const canvasSize = signal({ width: 0, height: 0 });
  const hoveredWindow = signal<DetectedWindow | null>(null);
  const customRect = signal<Rect | null>(null);
  const dragging = signal(false);

  let dragStart: { viewX: number; viewY: number; imgPt: Pt } | null = null;
  let movedEnough = false;

  const toImagePoint = (vx: number, vy: number): Pt => {
    const s = props.session();
    const size = canvasSize();
    const vp = fitViewport(size.width, size.height, s.width, s.height);
    return {
      x: Math.max(0, Math.min(s.width, (vx - vp.x) / vp.scale)),
      y: Math.max(0, Math.min(s.height, (vy - vp.y) / vp.scale)),
    };
  };

  const confirmCapture = () => {
    const rect = customRect();
    if (rect && rect.width >= 4 && rect.height >= 4) {
      void finishCapture(rect, "viewer");
      return;
    }
    const win = hoveredWindow();
    if (win) {
      void finishCapture({ x: win.x, y: win.y, width: win.width, height: win.height }, "viewer");
      return;
    }
    void finishCapture(null, "viewer");
  };

  keymap.bind("escape", () => cancelCapture());
  keymap.bind("enter", confirmCapture);

  // The overlay opens from the tray hotkey, while another app still owns the
  // keyboard: Windows keeps it there, so the window never hears Enter or Escape
  // on its own. Take the foreground for this window (the platform's
  // `SetForegroundWindow` is refused for a process that only got a hotkey, so
  // the native side attaches to the foreground thread first).
  effect(() => {
    const take = () => {
      void Screen.focusOverlay().catch(() => {});
    };
    take();
    const timers = [60, 180, 400].map((delay) => setTimeout(take, delay));
    return () => timers.forEach(clearTimeout);
  });

  const onMouseMove = (event: MouseEvent) => {
    if (dragging() || customRect()) return;
    const pt = toImagePoint(event.position.x, event.position.y);
    hoveredWindow.set(findWindowAt(props.session().windows, pt));
  };

  const onTouchStart = (event: { locationX: number; locationY: number }) => {
    const pt = toImagePoint(event.locationX, event.locationY);
    dragStart = { viewX: event.locationX, viewY: event.locationY, imgPt: pt };
    movedEnough = false;
    dragging.set(true);
    customRect.set(null);
  };

  const onTouchMove = (event: { locationX: number; locationY: number }) => {
    if (!dragStart) return;
    const dx = Math.abs(event.locationX - dragStart.viewX);
    const dy = Math.abs(event.locationY - dragStart.viewY);
    if (dx > 5 || dy > 5) {
      movedEnough = true;
    }
    if (!movedEnough) return;
    const pt = toImagePoint(event.locationX, event.locationY);
    customRect.set({
      x: Math.min(dragStart.imgPt.x, pt.x),
      y: Math.min(dragStart.imgPt.y, pt.y),
      width: Math.abs(pt.x - dragStart.imgPt.x),
      height: Math.abs(pt.y - dragStart.imgPt.y),
    });
  };

  const onTouchEnd = () => {
    const start = dragStart;
    dragStart = null;
    dragging.set(false);
    if (!start) return;

    // Single click without drag -> snap & capture the auto-highlighted desktop window immediately!
    if (!movedEnough) {
      const snapped = findWindowAt(props.session().windows, start.imgPt) ?? hoveredWindow();
      if (snapped) {
        void finishCapture(
          { x: snapped.x, y: snapped.y, width: snapped.width, height: snapped.height },
          "viewer",
        );
      }
      return;
    }

    const rect = customRect();
    if (!rect || rect.width < 6 || rect.height < 6) {
      customRect.set(null);
    }
  };

  const onContextMenu = () => {
    if (customRect()) {
      customRect.set(null);
      return;
    }
    cancelCapture();
  };

  return (
    <View style={{ flex: 1, position: "relative", backgroundColor: "#0B0C0D" }}>
      {/*
        The pointer handlers live on the capture surface alone: the bars below are
        its siblings, so pressing 完成截图 (or 取消, or 全屏截取) never bubbles into
        the surface. Otherwise that press reads as a click on the desktop beneath
        the bar — it clears the drag rect and captures the window under the button.
      */}
      <View
        style={{ flex: 1, cursor: "crosshair" }}
        onLayout={(event) =>
          canvasSize.set({ width: event.bounds.size.width, height: event.bounds.size.height })
        }
        onMouseMove={onMouseMove}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        onContextMenu={onContextMenu}
      >
        <Canvas
          style={{ flex: 1 }}
          draw={(ctx, size) =>
            drawOverlay(ctx, size, props.session(), customRect(), hoveredWindow())
          }
        />
      </View>

      {/* Top instruction & quick fullscreen bar */}
      <View
        style={{
          position: "absolute",
          left: 16,
          right: 16,
          top: 16,
          alignItems: "center",
          pointerEvents: "box-none",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 14,
            paddingRight: 8,
            paddingTop: 6,
            paddingBottom: 6,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.12)",
            backgroundColor: "rgba(24,25,26,0.92)",
            pointerEvents: "auto",
          }}
        >
          <Text style={{ fontSize: 12, color: "#E3E3E3" }}>
            单击自动截取高亮窗口 · 拖动自定义区域 · Enter 确认 · 右键/Esc 取消
          </Text>
          <Chip label="全屏截取" tone="solid" onPress={() => void finishCapture(null, "viewer")} />
          <Chip label="取消" tone="danger" onPress={cancelCapture} />
        </View>
      </View>

      {/* Bottom confirmation dock after custom drag finishes */}
      <If when={Boolean(customRect()) && !dragging()}>
        <View
          style={{
            position: "absolute",
            left: 16,
            right: 16,
            bottom: 36,
            alignItems: "center",
            pointerEvents: "box-none",
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingLeft: 12,
              paddingRight: 10,
              paddingTop: 6,
              paddingBottom: 6,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.14)",
              backgroundColor: "rgba(24,25,26,0.95)",
              pointerEvents: "auto",
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: 600, color: "#A8C7FA" }}>
              {(() => {
                const r = customRect();
                return r ? `${Math.round(r.width)} × ${Math.round(r.height)}` : "";
              })()}
            </Text>
            <Chip
              label="完成截图"
              tone="primary"
              onPress={() => void finishCapture(customRect(), "viewer")}
            />
            <Chip
              label="截图并标注"
              tone="subtle"
              onPress={() => void finishCapture(customRect(), "annotate")}
            />
            <Chip label="重选" tone="solid" onPress={() => customRect.set(null)} />
            <Chip label="取消" tone="danger" onPress={cancelCapture} />
          </View>
        </View>
      </If>
    </View>
  );
}
