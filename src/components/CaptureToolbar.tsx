import { Canvas, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Tool } from "../types";
import { presetFor, setPreset, stepCounter, strokeWidth, textDraft, tool } from "../state";
import { COLOURS, Divider, Swatch } from "./Toolbar";
import { paintIcon } from "./icons";
import type { IconName } from "./icons";
import { TOOL_PRESETS } from "./presets";

/** Where the toolbar sits in the overlay, in overlay points. */
export interface ToolbarAnchor {
  left: number;
  top: number;
}

export interface CaptureToolbarProps {
  anchor: ToolbarAnchor;
  /** Reports the toolbar's laid-out size, so the overlay can keep it on screen. */
  onMeasure: (size: { width: number; height: number }) => void;
  /** Reading text: no tool is active and a drag frames what to read. */
  ocrActive: boolean;
  onOcr: () => void;
  onLongShot: () => void;
  onPickTool: (tool: Tool) => void;
  onCopy: () => void;
  onSave: () => void;
  onAnnotate: () => void;
  onReselect: () => void;
  onCancel: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  canUndo: boolean;
  canRedo: boolean;
  hasAnnotations: boolean;
  busy: boolean;
  status: string;
}

const TOOL_BUTTONS: { id: Tool; icon: IconName; label: string }[] = [
  { id: "arrow", icon: "arrow", label: "箭头" },
  { id: "rect", icon: "rect", label: "矩形" },
  { id: "ellipse", icon: "ellipse", label: "椭圆" },
  { id: "pen", icon: "pen", label: "画笔" },
  { id: "highlight", icon: "highlight", label: "高亮" },
  { id: "step", icon: "step", label: "序号" },
  { id: "text", icon: "text", label: "文字" },
];

/** The active tool's presets, as the property row shows them. */
const presetOptions = () => TOOL_PRESETS[tool()] ?? [];

const ROW = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 4,
  paddingLeft: 8,
  paddingRight: 8,
  paddingTop: 5,
  paddingBottom: 5,
  borderRadius: 14,
  borderWidth: 1,
  borderColor: "rgba(255,255,255,0.12)",
  backgroundColor: "rgba(24,25,26,0.96)",
  pointerEvents: "auto" as const,
};

/**
 * A toolbar button drawn as a glyph instead of a label: the icon is painted by
 * the app itself (see `icons.ts`), so it takes the ink its state needs — dark on
 * the active pill, muted when disabled — and no image set has to exist.
 *
 * Nothing here changes the toolbar's size on hover: the toolbar is measured to
 * decide whether it fits under the selection, and a hover-only label would make
 * it jump between below and above as it grew and shrank.
 */
function IconButton(props: {
  icon: IconName;
  label: string;
  active?: boolean;
  disabled?: boolean;
  tone?: "default" | "danger" | "primary";
  onPress: () => void;
}) {
  const filled = () => Boolean(props.active) || props.tone === "primary";
  const ink = () => {
    if (props.disabled) return "#7F8387";
    if (filled()) return "#062E6F";
    if (props.tone === "danger") return "#F28B82";
    return "#E3E3E3";
  };
  return (
    <View
      role="button"
      accessibilityLabel={props.label}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        width: 40,
        height: 36,
        borderRadius: 9,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: filled() ? "#A8C7FA" : "transparent",
        opacity: props.disabled ? 0.4 : 1,
        cursor: props.disabled ? "default" : "pointer",
      }}
      hoverStyle={{
        backgroundColor: filled()
          ? "#C2D9FF"
          : props.tone === "danger"
            ? "rgba(242,139,130,0.16)"
            : "#333537",
      }}
      activeStyle={{ opacity: props.disabled ? 0.4 : 0.75 }}
    >
      <Canvas
        style={{ width: 24, height: 24 }}
        draw={(ctx, size) => paintIcon(ctx, size, props.icon, ink())}
      />
    </View>
  );
}

/** The active tool's preset buttons: line style, fill, size — whatever it has. */
function PresetButtons() {
  return (
    <Each of={presetOptions()} key={(entry) => entry.id}>
      {(entry) => (
        <IconButton
          icon={entry().icon}
          label={entry().label}
          active={presetFor(tool()) === entry().id}
          onPress={() => setPreset(tool(), entry().id)}
        />
      )}
    </Each>
  );
}

/**
 * The capture overlay's toolbar: one row of icon buttons (the annotation tools,
 * the edits that act on them, and the ways to finish the shot), with the active
 * tool's presets, colour and stroke width on the row beneath it.
 */
export function CaptureToolbar(props: CaptureToolbarProps) {
  return (
    <View
      style={{
        position: "absolute",
        left: props.anchor.left,
        top: props.anchor.top,
        flexDirection: "column",
        alignItems: "flex-start",
        gap: 6,
        maxWidth: 1100,
        pointerEvents: "box-none",
      }}
      onLayout={(event) =>
        props.onMeasure({
          width: event.bounds.size.width,
          height: event.bounds.size.height,
        })
      }
    >
      <If when={Boolean(props.status)}>
        <View
          style={{
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 5,
            paddingBottom: 5,
            borderRadius: 999,
            backgroundColor: "rgba(24,25,26,0.95)",
            pointerEvents: "none",
          }}
        >
          <Text style={{ fontSize: 12, color: "#A8C7FA" }}>{props.status}</Text>
        </View>
      </If>

      {/* Everything that acts on the shot, on one row */}
      <View style={ROW}>
        <Each of={TOOL_BUTTONS} key={(entry) => entry.id}>
          {(entry) => (
            <IconButton
              icon={entry().icon}
              label={entry().label}
              active={!props.ocrActive && tool() === entry().id}
              onPress={() => props.onPickTool(entry().id)}
            />
          )}
        </Each>

        <Divider />

        <IconButton
          icon="undo"
          label="撤销"
          disabled={!props.canUndo}
          onPress={props.onUndo}
        />
        <IconButton
          icon="redo"
          label="重做"
          disabled={!props.canRedo}
          onPress={props.onRedo}
        />
        <IconButton
          icon="trash"
          label="清空标注"
          tone="danger"
          disabled={!props.hasAnnotations}
          onPress={props.onClear}
        />

        <Divider />

        <IconButton
          icon="annotate"
          label="去标注"
          disabled={props.busy}
          onPress={props.onAnnotate}
        />
        <IconButton
          icon="reselect"
          label="重选"
          disabled={props.busy}
          onPress={props.onReselect}
        />
        <IconButton
          icon="ocr"
          label="框选 OCR"
          active={props.ocrActive}
          disabled={props.busy}
          onPress={props.onOcr}
        />
        <IconButton
          icon="longshot"
          label="长截图（滚动截图）"
          disabled={props.busy}
          onPress={props.onLongShot}
        />
        <IconButton
          icon="copy"
          label="复制"
          tone="primary"
          disabled={props.busy}
          onPress={props.onCopy}
        />
        <IconButton
          icon="save"
          label="保存"
          tone="primary"
          disabled={props.busy}
          onPress={props.onSave}
        />
        <IconButton
          icon="cancel"
          label="取消"
          tone="danger"
          onPress={props.onCancel}
        />
      </View>

      {/* The active tool's own settings, under the tools they apply to */}
      <View style={ROW}>
        {/* What is being annotated comes first, then its look */}
        <If when={tool() === "text"}>
          <Input
            value={textDraft()}
            onChange={(event) => textDraft.set(event.value)}
            placeholder="文字内容"
            style={{
              width: 176,
              height: 34,
              fontSize: 13,
              color: "#E3E3E3",
              placeholderColor: "#6B6F73",
              backgroundColor: "#131314",
              borderRadius: 8,
              paddingLeft: 9,
              paddingRight: 9,
            }}
          />
          <Divider />
        </If>

        <PresetButtons />
        <If when={presetOptions().length > 0}>
          <Divider />
        </If>

        <Each of={COLOURS} key={(value) => value}>
          {(value) => <Swatch value={value()} size={22} />}
        </Each>

        <If when={tool() !== "text"}>
          <Divider />
          <IconButton
            icon="minus"
            label="更细"
            disabled={strokeWidth() <= 1}
            onPress={() => strokeWidth.set(Math.max(1, strokeWidth() - 2))}
          />
          <Text
            style={{
              width: 40,
              fontSize: 12.5,
              fontWeight: 600,
              color: "#E3E3E3",
              textAlign: "center",
            }}
          >
            {`${strokeWidth()}px`}
          </Text>
          <IconButton
            icon="plus"
            label="更粗"
            disabled={strokeWidth() >= 20}
            onPress={() => strokeWidth.set(Math.min(20, strokeWidth() + 2))}
          />
        </If>

        <If when={tool() === "step"}>
          <Divider />
          <Text style={{ fontSize: 12.5, fontWeight: 600, color: "#9AA0A6" }}>
            {`#${stepCounter()}`}
          </Text>
          <IconButton
            icon="reset"
            label="序号重置"
            onPress={() => stepCounter.set(1)}
          />
        </If>
      </View>
    </View>
  );
}
