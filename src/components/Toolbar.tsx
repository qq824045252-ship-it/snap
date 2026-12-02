import { Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Tool } from "../types";
import { copyImage, runOcr, savePng } from "../io";
import {
  activeItem,
  actualSize,
  canRedo,
  canUndo,
  clearAnnotations,
  color,
  fitToStage,
  notify,
  ocrMode,
  presetFor,
  redo,
  rotateActive,
  setPreset,
  step as switchImage,
  stepCounter,
  strokeWidth,
  textDraft,
  tool,
  undo,
  view,
  zoom,
  zoomIn,
  zoomOut,
} from "../state";
import { Chip } from "./Chip";
import { TOOL_PRESETS } from "./presets";

const TOOLS: { id: Tool; label: string }[] = [
  { id: "arrow", label: "箭头" },
  { id: "rect", label: "矩形" },
  { id: "ellipse", label: "椭圆" },
  { id: "pen", label: "画笔" },
  { id: "highlight", label: "高亮" },
  { id: "step", label: "序号" },
  { id: "text", label: "文字" },
];

export const COLOURS = ["#F28B82", "#FDD663", "#81C995", "#A8C7FA", "#C58AF9", "#FFFFFF"];

/** The active tool's presets, as the 标注 dock labels them. */
const presetOptions = () => TOOL_PRESETS[tool()] ?? [];

export function Divider() {
  return (
    <View
      style={{
        width: 1,
        height: 18,
        marginLeft: 4,
        marginRight: 4,
        backgroundColor: "rgba(255,255,255,0.1)",
      }}
    />
  );
}

export function Swatch(props: { value: string; size?: number }) {
  const selected = () => color().toLowerCase() === props.value.toLowerCase();
  const size = props.size ?? 18;
  return (
    <View
      role="button"
      accessibilityLabel={`颜色 ${props.value}`}
      onPress={() => color.set(props.value)}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: props.value,
        borderWidth: selected() ? 2 : 1,
        borderColor: selected() ? "#1E1F20" : "rgba(255,255,255,0.2)",
        outlineWidth: selected() ? 2 : 0,
        outlineColor: "#A8C7FA",
        cursor: "pointer",
      }}
    />
  );
}

function ToolButton(props: { id: Tool; label: string }) {
  return (
    <Chip
      label={props.label}
      active={tool() === props.id && !ocrMode()}
      onPress={() => {
        ocrMode.set(false);
        tool.set(props.id);
      }}
    />
  );
}

/** Floating bottom pill dock for 看图 mode. */
export function ViewerDock() {
  return (
    <View
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: 48,
        alignItems: "center",
        pointerEvents: "box-none",
      }}
    >
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "center",
          gap: 4,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 6,
          paddingBottom: 6,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.1)",
          backgroundColor: "rgba(30,31,32,0.94)",
          pointerEvents: "auto",
        }}
      >
        {/* Navigation */}
        <Chip label="‹" onPress={() => switchImage(-1)} />
        <Chip label="›" onPress={() => switchImage(1)} />

        <Divider />

        {/* Zoom & transform cluster */}
        <Chip label="-" onPress={zoomOut} />
        <Chip label={`${Math.round(zoom() * 100)}%`} onPress={actualSize} />
        <Chip label="+" onPress={zoomIn} />
        <Chip label="适应" onPress={fitToStage} />
        <Chip label="旋转" onPress={rotateActive} />

        <Divider />

        {/* Local OCR cluster (auto-copies to clipboard on completion) */}
        <Chip
          label="框选 OCR"
          tone="subtle"
          active={ocrMode()}
          disabled={activeItem()?.ocr.status === "loading"}
          onPress={() => {
            ocrMode.set(true);
            notify("左键直接在图上拖框即可识别并复制", "info");
          }}
        />
        <Chip
          label="整图 OCR"
          disabled={activeItem()?.ocr.status === "loading"}
          onPress={() => {
            const item = activeItem();
            if (!item) {
              notify("先打开一张图片", "info");
              return;
            }
            ocrMode.set(false);
            void runOcr(item, null);
          }}
        />

        <Divider />

        {/* Quick export */}
        <Chip label="复制图像" tone="solid" onPress={() => void copyImage()} />
        <Chip label="保存 PNG" tone="primary" onPress={() => void savePng()} />
      </View>
    </View>
  );
}

/** Floating bottom pill dock for 标注 mode (same bottom anchor as ViewerDock). */
export function AnnotateDock() {
  return (
    <View
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: 48,
        flexDirection: "column",
        alignItems: "center",
        gap: 8,
        pointerEvents: "box-none",
      }}
    >
      {/* Text input pill (shown above property strip only when text tool is active) */}
      <If when={tool() === "text"}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 14,
            paddingRight: 10,
            paddingTop: 5,
            paddingBottom: 5,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.12)",
            backgroundColor: "rgba(30,31,32,0.95)",
            pointerEvents: "auto",
          }}
        >
          <Text style={{ fontSize: 11.5, color: "#9AA0A6" }}>文字内容</Text>
          <Input
            value={textDraft()}
            onChange={(event) => textDraft.set(event.value)}
            style={{
              width: 220,
              height: 26,
              fontSize: 12,
              color: "#E3E3E3",
              backgroundColor: "#131314",
              borderRadius: 8,
              paddingLeft: 8,
              paddingRight: 8,
            }}
          />
        </View>
      </If>

      {/* Secondary property pill */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 5,
          paddingBottom: 5,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.08)",
          backgroundColor: "rgba(30,31,32,0.92)",
          pointerEvents: "auto",
        }}
      >
        <If when={presetOptions().length > 0}>
          <Each of={presetOptions()} key={(entry) => entry.id}>
            {(entry) => (
              <Chip
                label={entry().label}
                active={presetFor(tool()) === entry().id}
                onPress={() => setPreset(tool(), entry().id)}
              />
            )}
          </Each>
          <Divider />
        </If>

        <Each of={COLOURS} key={(value) => value}>
          {(value) => <Swatch value={value()} />}
        </Each>

        {/* Text size comes from its presets, so the stroke width leaves it alone */}
        <If when={tool() !== "text"}>
          <Divider />
          <Chip label="细" onPress={() => strokeWidth.set(Math.max(1, strokeWidth() - 2))} />
          <Text style={{ fontSize: 11.5, fontWeight: 600, color: "#E3E3E3" }}>
            {`${strokeWidth()}px`}
          </Text>
          <Chip label="粗" onPress={() => strokeWidth.set(Math.min(20, strokeWidth() + 2))} />
        </If>

        <If when={tool() === "step"}>
          <Divider />
          <Chip
            label={`序号 #${stepCounter()} 重置`}
            onPress={() => stepCounter.set(1)}
          />
        </If>

        <Divider />

        <Chip label="撤销" disabled={!canUndo()} onPress={undo} />
        <Chip label="重做" disabled={!canRedo()} onPress={redo} />
        <Chip
          label="清空"
          tone="danger"
          disabled={(activeItem()?.annotations.length ?? 0) === 0}
          onPress={clearAnnotations}
        />
      </View>

      {/* Primary tool pill anchored at bottom (aligned with ViewerDock) */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "center",
          gap: 4,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 6,
          paddingBottom: 6,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.1)",
          backgroundColor: "rgba(30,31,32,0.95)",
          pointerEvents: "auto",
        }}
      >
        <Each of={TOOLS} key={(entry) => entry.id}>
          {(entry) => <ToolButton id={entry().id} label={entry().label} />}
        </Each>

        <Divider />

        <Chip
          label={ocrMode() ? "退出框选" : "框选 OCR"}
          tone="subtle"
          active={ocrMode()}
          disabled={activeItem()?.ocr.status === "loading"}
          onPress={() => ocrMode.set(!ocrMode())}
        />

        <Divider />

        <Chip label="复制图像" tone="solid" onPress={() => void copyImage()} />
        <Chip label="保存 PNG" tone="primary" onPress={() => void savePng()} />
        <Chip
          label="完成"
          onPress={() => {
            ocrMode.set(false);
            view.set("viewer");
          }}
        />
      </View>
    </View>
  );
}
