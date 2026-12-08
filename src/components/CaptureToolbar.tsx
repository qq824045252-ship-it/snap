import { Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Tool } from "../types";
import { textDraft, tool } from "../state";
import {
  ColorSwatches,
  Divider,
  IconButton,
  PresetButtons,
  StepResetControl,
  StrokeControl,
  TOOL_BUTTONS,
  presetOptions,
} from "./AnnotateControls";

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
 * The capture overlay's toolbar: shares the same vector IconButton, tooltips,
 * tool presets, colour swatches and stroke controls as the main window's AnnotateDock.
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

      {/* Primary row: tools, history, and capture actions */}
      <View style={ROW}>
        <Each of={TOOL_BUTTONS} key={(entry) => entry.id}>
          {(entry) => (
            <IconButton
              icon={entry().icon}
              label={entry().label}
              shortcut={entry().shortcut}
              active={!props.ocrActive && tool() === entry().id}
              onPress={() => props.onPickTool(entry().id)}
            />
          )}
        </Each>

        <Divider />

        <IconButton
          icon="undo"
          label="撤销"
          shortcut="Ctrl+Z"
          disabled={!props.canUndo}
          onPress={props.onUndo}
        />
        <IconButton
          icon="redo"
          label="重做"
          shortcut="Ctrl+Y"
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
          label="在主窗口继续标注"
          disabled={props.busy}
          onPress={props.onAnnotate}
        />
        <IconButton
          icon="reselect"
          label="重选区域"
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
          label="复制到剪贴板"
          shortcut="Enter"
          tone="primary"
          disabled={props.busy}
          onPress={props.onCopy}
        />
        <IconButton
          icon="save"
          label="保存 PNG"
          shortcut="Ctrl+S"
          tone="primary"
          disabled={props.busy}
          onPress={props.onSave}
        />
        <IconButton
          icon="cancel"
          label="取消截图"
          shortcut="Esc"
          tone="danger"
          onPress={props.onCancel}
        />
      </View>

      {/* Secondary property row: presets, colour, stroke / step */}
      <View style={ROW}>
        <If when={tool() === "text"}>
          <Input
            value={textDraft()}
            onChange={(event) => textDraft.set(event.value)}
            placeholder="文字内容"
            style={{
              width: 176,
              height: 32,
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

        <If when={tool() !== "mosaic"}>
          <ColorSwatches size={21} />
        </If>

        <If when={tool() !== "text"}>
          <If when={tool() !== "mosaic"}>
            <Divider />
          </If>
          <StrokeControl />
        </If>

        <If when={tool() === "step"}>
          <Divider />
          <StepResetControl />
        </If>
      </View>
    </View>
  );
}
