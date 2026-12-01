import { Text, View } from "nsh";
import { actualSize, fitToStage, rotateActive, view } from "../state";
import { captureScreen, importImages, pasteImage } from "../io";
import { Chip } from "./Chip";

export function TopBar() {
  return (
    <View
      style={{
        height: 52,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 16,
        paddingRight: 16,
        borderBottomWidth: 1,
        borderBottomColor: "rgba(255,255,255,0.08)",
        backgroundColor: "#131314",
      }}
    >
      <Text style={{ fontSize: 15, fontWeight: 700, color: "#E3E3E3" }}>nshsnap</Text>
      <Text style={{ fontSize: 11.5, color: "#7C8085" }}>本地看图 · 纯本地 OCR · 标注导出</Text>
      <View style={{ flex: 1 }} />
      <Chip label="看图" active={view() === "viewer"} onPress={() => view.set("viewer")} />
      <Chip label="标注" active={view() === "annotate"} onPress={() => view.set("annotate")} />
      <View style={{ width: 8 }} />
      <Chip label="打开图片" tone="solid" onPress={() => void importImages()} />
      <Chip label="粘贴" tone="solid" onPress={() => void pasteImage()} />
      <Chip label="截图" tone="solid" onPress={() => void captureScreen()} />
      <View style={{ width: 8 }} />
      <Chip label="适应" tone="solid" onPress={fitToStage} />
      <Chip label="1:1" tone="solid" onPress={actualSize} />
      <Chip label="旋转" tone="solid" onPress={rotateActive} />
    </View>
  );
}
