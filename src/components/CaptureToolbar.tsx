import { Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Tool } from "../types";
import { color, stepCounter, strokeWidth, textDraft, tool } from "../state";
import { Chip } from "./Chip";
import { COLOURS, Divider, Swatch, TOOLS } from "./Toolbar";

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

function ToolButton(props: { id: Tool; label: string }) {
  return (
    <Chip
      label={props.label}
      active={tool() === props.id}
      onPress={() => tool.set(props.id)}
    />
  );
}

/**
 * The capture overlay's toolbar: the annotation tools and their colours, the
 * OCR of the selected region, and the ways to finish the shot. It floats where
 * the selection is, not in a fixed dock, so the buttons sit next to the pixels
 * they act on.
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
      <If when={Boolean(props.status)}>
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
          <Text style={{ fontSize: 11, color: "#A8C7FA" }}>{props.status}</Text>
        </View>
      </If>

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
            borderRadius: 999,
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.12)",
            backgroundColor: "rgba(24,25,26,0.95)",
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

      {/* Every annotation control the 标注 view has */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 4,
          paddingLeft: 8,
          paddingRight: 8,
          paddingTop: 6,
          paddingBottom: 6,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.12)",
          backgroundColor: "rgba(24,25,26,0.95)",
          pointerEvents: "auto",
        }}
      >
        <Each of={TOOLS} key={(entry) => entry.id}>
          {(entry) => <ToolButton id={entry().id} label={entry().label} />}
        </Each>

        <Divider />

        <Each of={COLOURS} key={(value) => value}>
          {(value) => <Swatch value={value()} />}
        </Each>

        <Divider />

        <Chip label="细" onPress={() => strokeWidth.set(Math.max(1, strokeWidth() - 2))} />
        <Text style={{ fontSize: 11.5, fontWeight: 600, color: "#E3E3E3" }}>
          {`${strokeWidth()}px`}
        </Text>
        <Chip label="粗" onPress={() => strokeWidth.set(Math.min(20, strokeWidth() + 2))} />

        <If when={tool() === "step"}>
          <Chip label={`#${stepCounter()} 重置`} onPress={() => stepCounter.set(1)} />
        </If>

        <Divider />

        <Chip label="撤销" disabled={!props.canUndo} onPress={props.onUndo} />
        <Chip label="重做" disabled={!props.canRedo} onPress={props.onRedo} />
        <Chip label="清空" tone="danger" disabled={!props.hasAnnotations} onPress={props.onClear} />
      </View>

      {/* Finishing the shot */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 4,
          paddingLeft: 8,
          paddingRight: 8,
          paddingTop: 6,
          paddingBottom: 6,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.12)",
          backgroundColor: "rgba(24,25,26,0.95)",
          pointerEvents: "auto",
        }}
      >
        <Chip label="框选 OCR" tone="subtle" disabled={props.busy} onPress={props.onOcr} />
        <Chip label="复制" tone="primary" disabled={props.busy} onPress={props.onCopy} />
        <Chip label="保存" tone="solid" disabled={props.busy} onPress={props.onSave} />
        <Divider />
        <Chip label="去标注" tone="subtle" disabled={props.busy} onPress={props.onAnnotate} />
        <Chip label="重选" disabled={props.busy} onPress={props.onReselect} />
        <Chip label="取消" tone="danger" onPress={props.onCancel} />
      </View>
    </View>
  );
}
