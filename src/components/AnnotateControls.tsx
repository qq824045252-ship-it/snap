import { Canvas, Text, View } from "nsh";
import type { Tool } from "../types";
import { color, presetFor, setPreset, stepCounter, strokeWidth, tool } from "../state";
import { paintIcon } from "./icons";
import type { IconName } from "./icons";
import { TOOL_PRESETS } from "./presets";

export const COLOURS = ["#F28B82", "#FDD663", "#81C995", "#A8C7FA", "#C58AF9", "#FFFFFF"];

export const TOOL_BUTTONS: { id: Tool; icon: IconName; label: string; shortcut: string }[] = [
  { id: "arrow", icon: "arrow", label: "箭头", shortcut: "A" },
  { id: "rect", icon: "rect", label: "矩形", shortcut: "R" },
  { id: "ellipse", icon: "ellipse", label: "椭圆", shortcut: "E" },
  { id: "dot", icon: "dot", label: "圆点", shortcut: "D" },
  { id: "pen", icon: "pen", label: "画笔", shortcut: "P" },
  { id: "highlight", icon: "highlight", label: "高亮", shortcut: "H" },
  { id: "mosaic", icon: "mosaic", label: "马赛克", shortcut: "M" },
  { id: "step", icon: "step", label: "序号", shortcut: "N" },
  { id: "text", icon: "text", label: "文字", shortcut: "T" },
];

export const presetOptions = () => TOOL_PRESETS[tool()] ?? [];

export function Divider() {
  return (
    <View
      style={{
        width: 1,
        height: 18,
        marginLeft: 3,
        marginRight: 3,
        backgroundColor: "rgba(255,255,255,0.1)",
      }}
    />
  );
}

export function Swatch(props: { value: string; size?: number }) {
  const selected = () => color().toLowerCase() === props.value.toLowerCase();
  const size = props.size ?? 19;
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
        borderColor: selected() ? "#1E1F20" : "rgba(255,255,255,0.22)",
        outlineWidth: selected() ? 2 : 0,
        outlineColor: "#A8C7FA",
        cursor: "pointer",
      }}
    />
  );
}

/**
 * Shared vector-glyph button used across the TopBar, main Annotate/Viewer docks,
 * Gallery header, and CaptureToolbar. Always attaches a non-layout-shifting tooltip.
 */
export function IconButton(props: {
  icon: IconName;
  label: string;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  tone?: "default" | "danger" | "primary";
  size?: "sm" | "md";
  onPress: () => void;
}) {
  const filled = () => Boolean(props.active) || props.tone === "primary";
  const ink = () => {
    if (props.disabled) return "#7F8387";
    if (filled()) return "#062E6F";
    if (props.tone === "danger") return "#F28B82";
    return "#E3E3E3";
  };
  const compact = props.size === "sm";
  const tip = props.shortcut ? `${props.label} (${props.shortcut})` : props.label;

  return (
    <View
      role="button"
      accessibilityLabel={props.label}
      tooltip={
        <Text style={{ fontSize: 11, color: "#E3E3E3" }}>
          {tip}
        </Text>
      }
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        width: compact ? 32 : 38,
        height: compact ? 30 : 34,
        borderRadius: compact ? 8 : 9,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: filled() ? "#A8C7FA" : "transparent",
        opacity: props.disabled ? 0.38 : 1,
        cursor: props.disabled ? "default" : "pointer",
      }}
      hoverStyle={{
        backgroundColor: props.disabled
          ? filled()
            ? "#A8C7FA"
            : "transparent"
          : filled()
            ? "#C2D9FF"
            : props.tone === "danger"
              ? "rgba(242,139,130,0.16)"
              : "#333537",
      }}
      activeStyle={{ opacity: props.disabled ? 0.38 : 0.75 }}
    >
      <Canvas
        style={{ width: compact ? 18 : 22, height: compact ? 18 : 22 }}
        draw={(ctx, size) => paintIcon(ctx, size, props.icon, ink())}
      />
    </View>
  );
}

/** Graphical preset buttons for the currently selected annotation tool. */
export function PresetButtons(props: { size?: "sm" | "md" }) {
  return (
    <Each of={presetOptions()} key={(entry) => entry.id}>
      {(entry) => (
        <IconButton
          icon={entry().icon}
          label={entry().label}
          size={props.size}
          active={presetFor(tool()) === entry().id}
          onPress={() => setPreset(tool(), entry().id)}
        />
      )}
    </Each>
  );
}

export function ColorSwatches(props: { size?: number }) {
  return (
    <Each of={COLOURS} key={(value) => value}>
      {(value) => <Swatch value={value()} size={props.size ?? 19} />}
    </Each>
  );
}

export function StrokeControl(props: { size?: "sm" | "md" }) {
  return (
    <>
      <IconButton
        icon="minus"
        label="更细"
        size={props.size}
        disabled={strokeWidth() <= 1}
        onPress={() => strokeWidth.set(Math.max(1, strokeWidth() - 2))}
      />
      <Text
        style={{
          width: 36,
          fontSize: 12,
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
        size={props.size}
        disabled={strokeWidth() >= 20}
        onPress={() => strokeWidth.set(Math.min(20, strokeWidth() + 2))}
      />
    </>
  );
}

export function StepResetControl(props: { size?: "sm" | "md" }) {
  return (
    <>
      <Text style={{ fontSize: 12, fontWeight: 600, color: "#9AA0A6" }}>
        {`#${stepCounter()}`}
      </Text>
      <IconButton
        icon="reset"
        label="序号重置"
        size={props.size}
        onPress={() => stepCounter.set(1)}
      />
    </>
  );
}
