import { Text, View } from "nsh";
import { applyCrop, runOcr } from "../io";
import {
  activeItem,
  canRedo,
  canUndo,
  cancelCrop,
  clearAnnotations,
  cropRect,
  enterAnnotate,
  exitAnnotate,
  inlineText,
  notify,
  ocrMode,
  redo,
  step as switchImage,
  tool,
  undo,
} from "../state";
import {
  COLOURS,
  ColorSwatches,
  Divider,
  IconButton,
  PresetButtons,
  StepResetControl,
  StrokeControl,
  Swatch,
  TOOL_BUTTONS,
  presetOptions,
} from "./AnnotateControls";
import { Button } from "nsh-omarchy";

export { COLOURS, Divider, Swatch };

const DOCK_PILL = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  gap: 3,
  paddingLeft: 8,
  paddingRight: 8,
  paddingTop: 5,
  paddingBottom: 5,
  borderRadius: 14,
  borderWidth: 1,
  borderColor: "rgba(255,255,255,0.12)",
  backgroundColor: "rgba(24,25,26,0.95)",
  pointerEvents: "auto" as const,
};

/** Compact bottom dock for 看图 mode: navigation, OCR, and one-click entry to 标注. */
export function ViewerDock() {
  return (
    <View
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: 20,
        alignItems: "center",
        pointerEvents: "box-none",
      }}
    >
      <View style={DOCK_PILL}>
        <IconButton
          icon="prev"
          label="上一张"
          shortcut="←"
          onPress={() => switchImage(-1)}
        />
        <IconButton
          icon="next"
          label="下一张"
          shortcut="→"
          onPress={() => switchImage(1)}
        />

        <Divider />

        <IconButton
          icon="ocr"
          label={ocrMode() ? "退出框选 OCR" : "框选 OCR"}
          shortcut="O"
          active={ocrMode()}
          disabled={!activeItem() || activeItem()?.ocr.status === "loading"}
          onPress={() => {
            const next = !ocrMode();
            ocrMode.set(next);
            if (next) notify("在图片上拖框即可识别并复制文字", "info");
          }}
        />
        <IconButton
          icon="ocrFull"
          label="整图 OCR"
          disabled={!activeItem() || activeItem()?.ocr.status === "loading"}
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

        <Button
          label="标注"
          variant="primary"
          size="small"
          disabled={!activeItem()}
          onPress={enterAnnotate}
        />
      </View>
    </View>
  );
}

/** Compact bottom dock for interactive secondary cropping. */
export function CropDock() {
  return (
    <View
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: 20,
        alignItems: "center",
        pointerEvents: "box-none",
      }}
    >
      <View style={{ ...DOCK_PILL, paddingLeft: 12, paddingRight: 10, gap: 8 }}>
        <Text style={{ fontSize: 12, color: "#C4C7C5" }}>
          {(() => {
            const r = cropRect();
            return r && r.width >= 4 && r.height >= 4
              ? `裁剪区域 ${Math.round(r.width)}×${Math.round(r.height)}`
              : "在图片上拖动框选裁剪区域";
          })()}
        </Text>
        <Divider />
        <IconButton
          icon="check"
          label="应用裁剪"
          shortcut="Enter"
          tone="primary"
          disabled={!cropRect() || (cropRect()?.width ?? 0) < 4 || (cropRect()?.height ?? 0) < 4}
          onPress={() => void applyCrop()}
        />
        <IconButton
          icon="cancel"
          label="取消裁剪"
          shortcut="Esc"
          tone="danger"
          onPress={cancelCrop}
        />
      </View>
    </View>
  );
}

/**
 * Graphical floating bottom dock for 标注 mode.
 * Mirrors CaptureToolbar's exact hierarchy: primary tools & canvas actions on top,
 * active tool's graphical presets, colour and stroke width directly underneath.
 */
export function AnnotateDock() {
  return (
    <View
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: 20,
        flexDirection: "column",
        alignItems: "center",
        gap: 6,
        pointerEvents: "box-none",
      }}
    >
      {/* Primary row: tools + canvas history + OCR + done */}
      <View style={DOCK_PILL}>
        <Each of={TOOL_BUTTONS} key={(entry) => entry.id}>
          {(entry) => (
            <IconButton
              icon={entry().icon}
              label={entry().label}
              shortcut={entry().shortcut}
              active={!ocrMode() && tool() === entry().id}
              onPress={() => {
                ocrMode.set(false);
                inlineText.set(null);
                tool.set(entry().id);
              }}
            />
          )}
        </Each>

        <Divider />

        <IconButton
          icon="undo"
          label="撤销"
          shortcut="Ctrl+Z"
          disabled={!canUndo()}
          onPress={undo}
        />
        <IconButton
          icon="redo"
          label="重做"
          shortcut="Ctrl+Y"
          disabled={!canRedo()}
          onPress={redo}
        />
        <IconButton
          icon="trash"
          label="清空标注"
          tone="danger"
          disabled={(activeItem()?.annotations.length ?? 0) === 0}
          onPress={clearAnnotations}
        />

        <Divider />

        <IconButton
          icon="ocr"
          label={ocrMode() ? "退出框选 OCR" : "框选 OCR"}
          shortcut="O"
          active={ocrMode()}
          disabled={activeItem()?.ocr.status === "loading"}
          onPress={() => {
            inlineText.set(null);
            ocrMode.set(!ocrMode());
          }}
        />

        <Divider />

        <IconButton
          icon="check"
          label="完成标注"
          shortcut="Esc"
          tone="primary"
          onPress={exitAnnotate}
        />
      </View>

      {/* Secondary property row: graphical presets + colours + stroke / step */}
      <If when={!ocrMode()}>
        <View
          style={{
            ...DOCK_PILL,
            gap: 5,
            paddingLeft: 10,
            paddingRight: 10,
            backgroundColor: "rgba(24,25,26,0.92)",
          }}
        >
          <If when={presetOptions().length > 0}>
            <PresetButtons size="sm" />
            <Divider />
          </If>

          <If when={tool() !== "mosaic"}>
            <ColorSwatches size={18} />
          </If>

          <If when={tool() !== "text"}>
            <If when={tool() !== "mosaic"}>
              <Divider />
            </If>
            <StrokeControl size="sm" />
          </If>

          <If when={tool() === "step"}>
            <Divider />
            <StepResetControl size="sm" />
          </If>
        </View>
      </If>
    </View>
  );
}
