import { Canvas, Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import type { Tool } from "../types";
import { stepCounter, strokeWidth, textDraft, tool } from "../state";
import { COLOURS, Divider, Swatch } from "./Toolbar";
import { paintIcon } from "./icons";
import type { IconName } from "./icons";

/** Where the toolbar sits in the overlay, in overlay points. */
export interface ToolbarAnchor {
  left: number;
  top: number;
}

export interface CaptureToolbarProps {
  anchor: ToolbarAnchor;
  /** Reports the toolbar's laid-out size, so the overlay can keep it on screen. */
  onMeasure: (size: { width: number; height: number }) => void;
  onOcr: () => void;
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

const ROW = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 3,
  paddingLeft: 7,
  paddingRight: 7,
  paddingTop: 4,
  paddingBottom: 4,
  borderRadius: 12,
  borderWidth: 1,
  borderColor: "rgba(255,255,255,0.12)",
  backgroundColor: "rgba(24,25,26,0.96)",
  pointerEvents: "auto" as const,
};

/**
 * A toolbar button drawn as a glyph instead of a label: the icon is painted by
 * the app itself (see `icons.ts`), so it takes the ink its state needs — dark on
 * the active pill, muted when disabled — and no image set has to exist.
 */
function IconButton(props: {
  icon: IconName;
  label: string;
  active?: boolean;
  disabled?: boolean;
  tone?: "default" | "danger" | "primary";
  onPress: () => void;
  onHint?: (label: string | null) => void;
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
      onMouseEnter={() => props.onHint?.(props.label)}
      onMouseLeave={() => props.onHint?.(null)}
      style={{
        width: 30,
        height: 28,
        borderRadius: 8,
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
        style={{ width: 18, height: 18 }}
        draw={(ctx, size) => paintIcon(ctx, size, props.icon, ink())}
      />
    </View>
  );
}

/**
 * The capture overlay's toolbar: one row of icon buttons (the annotation tools,
 * the edits that act on them, and the ways to finish the shot), with the colour
 * and stroke width of the active tool on the row beneath it.
 */
export function CaptureToolbar(props: CaptureToolbarProps) {
  const hint = signal("");

  const hintLabel = (label: string | null) => hint.set(label ?? "");

  return (
    <View
      style={{
        position: "absolute",
        left: props.anchor.left,
        top: props.anchor.top,
        flexDirection: "column",
        alignItems: "flex-start",
        gap: 5,
        maxWidth: 1040,
        pointerEvents: "box-none",
      }}
      onLayout={(event) =>
        props.onMeasure({
          width: event.bounds.size.width,
          height: event.bounds.size.height,
        })
      }
    >
      <If when={Boolean(props.status || hint())}>
        <View
          style={{
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 4,
            paddingBottom: 4,
            borderRadius: 999,
            backgroundColor: "rgba(24,25,26,0.95)",
            pointerEvents: "none",
          }}
        >
          <Text style={{ fontSize: 11, color: "#A8C7FA" }}>{props.status || hint()}</Text>
        </View>
      </If>

      {/* Everything that acts on the shot, on one row */}
      <View style={ROW}>
        <Each of={TOOL_BUTTONS} key={(entry) => entry.id}>
          {(entry) => (
            <IconButton
              icon={entry().icon}
              label={entry().label}
              active={tool() === entry().id}
              onPress={() => tool.set(entry().id)}
              onHint={hintLabel}
            />
          )}
        </Each>

        <Divider />

        <IconButton
          icon="undo"
          label="撤销"
          disabled={!props.canUndo}
          onPress={props.onUndo}
          onHint={hintLabel}
        />
        <IconButton
          icon="redo"
          label="重做"
          disabled={!props.canRedo}
          onPress={props.onRedo}
          onHint={hintLabel}
        />
        <IconButton
          icon="trash"
          label="清空标注"
          tone="danger"
          disabled={!props.hasAnnotations}
          onPress={props.onClear}
          onHint={hintLabel}
        />

        <Divider />

        <IconButton
          icon="ocr"
          label="框选 OCR"
          disabled={props.busy}
          onPress={props.onOcr}
          onHint={hintLabel}
        />
        <IconButton
          icon="copy"
          label="复制"
          tone="primary"
          disabled={props.busy}
          onPress={props.onCopy}
          onHint={hintLabel}
        />
        <IconButton
          icon="save"
          label="保存"
          tone="primary"
          disabled={props.busy}
          onPress={props.onSave}
          onHint={hintLabel}
        />
        <IconButton
          icon="annotate"
          label="去标注"
          disabled={props.busy}
          onPress={props.onAnnotate}
          onHint={hintLabel}
        />
        <IconButton
          icon="reselect"
          label="重选"
          disabled={props.busy}
          onPress={props.onReselect}
          onHint={hintLabel}
        />
        <IconButton
          icon="cancel"
          label="取消"
          tone="danger"
          onPress={props.onCancel}
          onHint={hintLabel}
        />
      </View>

      {/* The active tool's own settings, under the tools they apply to */}
      <View style={ROW}>
        <Each of={COLOURS} key={(value) => value}>
          {(value) => <Swatch value={value()} />}
        </Each>

        <Divider />

        <IconButton
          icon="minus"
          label="更细"
          disabled={strokeWidth() <= 1}
          onPress={() => strokeWidth.set(Math.max(1, strokeWidth() - 2))}
          onHint={hintLabel}
        />
        <Text style={{ width: 32, fontSize: 11.5, fontWeight: 600, color: "#E3E3E3", textAlign: "center" }}>
          {`${strokeWidth()}px`}
        </Text>
        <IconButton
          icon="plus"
          label="更粗"
          disabled={strokeWidth() >= 20}
          onPress={() => strokeWidth.set(Math.min(20, strokeWidth() + 2))}
          onHint={hintLabel}
        />

        <If when={tool() === "step"}>
          <Divider />
          <Text style={{ fontSize: 11.5, fontWeight: 600, color: "#9AA0A6" }}>
            {`#${stepCounter()}`}
          </Text>
          <IconButton
            icon="reset"
            label="序号重置"
            onPress={() => stepCounter.set(1)}
            onHint={hintLabel}
          />
        </If>
      </View>

      <If when={tool() === "text"}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 12,
            paddingRight: 10,
            paddingTop: 5,
            paddingBottom: 5,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.12)",
            backgroundColor: "rgba(24,25,26,0.96)",
            pointerEvents: "auto",
          }}
        >
          <Text style={{ fontSize: 11.5, color: "#9AA0A6" }}>文字内容</Text>
          <Input
            value={textDraft()}
            onChange={(event) => textDraft.set(event.value)}
            style={{
              width: 200,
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
    </View>
  );
}
