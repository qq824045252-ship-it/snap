import { Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Tool } from "../types";
import { copyImage, copyOcrText, runOcr, saveOcrText, savePng } from "../io";
import {
  activeItem,
  clearAnnotations,
  color,
  lastMessage,
  notify,
  ocrMode,
  redo,
  step as switchImage,
  strokeWidth,
  textDraft,
  tool,
  undo,
  view,
  zoom,
} from "../state";
import { Chip } from "./Chip";

const TOOLS: { id: Tool; label: string }[] = [
  { id: "arrow", label: "箭头" },
  { id: "rect", label: "矩形" },
  { id: "ellipse", label: "椭圆" },
  { id: "pen", label: "画笔" },
  { id: "highlight", label: "高亮" },
  { id: "step", label: "序号" },
  { id: "text", label: "文字" },
];

const COLOURS = ["#F28B82", "#FDD663", "#81C995", "#A8C7FA", "#C58AF9", "#FFFFFF"];

function Swatch(props: { value: string }) {
  const selected = () => color().toLowerCase() === props.value.toLowerCase();
  return (
    <View
      role="button"
      onPress={() => color.set(props.value)}
      style={{
        width: 18,
        height: 18,
        borderRadius: 9,
        backgroundColor: props.value,
        borderWidth: selected() ? 2 : 0,
        borderColor: "#131314",
        outlineWidth: selected() ? 1.5 : 0,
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

function ToolRow() {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Each of={TOOLS} key={(entry) => entry.id}>
        {(entry) => <ToolButton id={entry().id} label={entry().label} />}
      </Each>
      <View style={{ width: 6 }} />
      <Each of={COLOURS} key={(value) => value}>
        {(value) => <Swatch value={value()} />}
      </Each>
      <View style={{ width: 6 }} />
      <Chip label="细" onPress={() => strokeWidth.set(Math.max(1, strokeWidth() - 2))} />
      <Chip label="粗" onPress={() => strokeWidth.set(Math.min(20, strokeWidth() + 2))} />
      <Chip label="撤销" onPress={undo} />
      <Chip label="重做" onPress={redo} />
      <Chip label="清空" onPress={clearAnnotations} />
    </View>
  );
}

export function Toolbar() {
  return (
    <View
      style={{
        flexDirection: "column",
        gap: 8,
        padding: 10,
        borderTopWidth: 1,
        borderTopColor: "rgba(255,255,255,0.08)",
        backgroundColor: "#161718",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <If when={view() === "annotate"}>{ToolRow()}</If>
        <View style={{ flex: 1 }} />
        <Chip
          label={ocrMode() ? "退出框选" : "框选 OCR"}
          active={ocrMode()}
          onPress={() => {
            if (view() !== "annotate") view.set("annotate");
            ocrMode.set(!ocrMode());
          }}
        />
        <Chip
          label="整图 OCR"
          tone="solid"
          onPress={() => {
            const item = activeItem();
            if (!item) {
              notify("先打开一张图片", "info");
              return;
            }
            void runOcr(item, null);
          }}
        />
        <Chip label="复制文字" tone="solid" onPress={() => void copyOcrText()} />
        <Chip label="存 txt" tone="solid" onPress={() => void saveOcrText()} />
        <Chip label="复制图像" tone="solid" onPress={() => void copyImage()} />
        <Chip label="保存 PNG" tone="solid" onPress={() => void savePng()} />
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Text style={{ fontSize: 11, color: "#7C8085" }}>
          {(() => {
            const item = activeItem();
            return item
              ? `${item.name} · ${item.width}×${item.height} · ${Math.round(zoom() * 100)}%`
              : "未打开图片";
          })()}
        </Text>
        <View style={{ flex: 1 }} />
        <Text style={{ fontSize: 11, color: "#8E9196" }}>
          {(() => {
            const message = lastMessage();
            if (message) return message;
            const item = activeItem();
            if (!item) return "";
            if (item.ocr.status === "loading") return item.ocr.statusText;
            if (item.ocr.status === "ready") return item.ocr.statusText;
            if (item.ocr.status === "error") return `OCR 错误：${item.ocr.error ?? ""}`;
            return "尚未识别";
          })()}
        </Text>
        <Chip label="上一张" tone="solid" onPress={() => switchImage(-1)} />
        <Chip label="下一张" tone="solid" onPress={() => switchImage(1)} />
      </View>

      <If when={view() === "annotate" && tool() === "text"}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ fontSize: 11, color: "#7C8085" }}>文字内容</Text>
          <Input
            value={textDraft()}
            onChange={(event) => textDraft.set(event.value)}
            style={{ width: 220, height: 26, fontSize: 11.5 }}
          />
        </View>
      </If>
    </View>
  );
}
