import { Text, View } from "nsh";
import { becomeDefaultViewer, captureScreen } from "../io";
import { activeItem, imageDefault, ocrMode, view } from "../state";
import { Chip } from "./Chip";

function ModeTab(props: { id: "viewer" | "annotate"; label: string }) {
  return (
    <View
      role="button"
      onPress={() => {
        view.set(props.id);
        if (props.id === "annotate") ocrMode.set(false);
      }}
      style={{
        height: 52,
        paddingLeft: 12,
        paddingRight: 12,
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        cursor: "pointer",
      }}
    >
      <Text
        style={{
          fontSize: 13.5,
          fontWeight: 600,
          color: view() === props.id ? "#A8C7FA" : "#C4C7C5",
        }}
      >
        {props.label}
      </Text>
      <If when={view() === props.id}>
        <View
          style={{
            position: "absolute",
            left: 8,
            right: 8,
            bottom: 0,
            height: 2,
            borderRadius: 2,
            backgroundColor: "#A8C7FA",
          }}
        />
      </If>
    </View>
  );
}

export function TopBar() {
  return (
    <View
      style={{
        height: 52,
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 20,
        paddingRight: 20,
        borderBottomWidth: 1,
        borderBottomColor: "rgba(255,255,255,0.08)",
        backgroundColor: "#131314",
      }}
    >
      {/* Zone 1: Brand + quiet active file indicator */}
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View
          role="button"
          onPress={() => {
            view.set("viewer");
            ocrMode.set(false);
          }}
          style={{ cursor: "pointer" }}
        >
          <Text style={{ fontSize: 16, fontWeight: 700, color: "#E3E3E3" }}>nshsnap</Text>
        </View>
        <Text
          style={{
            fontSize: 11.5,
            color: "#7C8085",
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {(() => {
            const item = activeItem();
            return item ? `${item.name} · ${item.width}×${item.height}` : "本地看图 · 标注 · OCR";
          })()}
        </Text>
      </View>

      {/* Zone 2: Clean centered mode navigation */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        <ModeTab id="viewer" label="看图" />
        <ModeTab id="annotate" label="标注" />
      </View>

      {/* Zone 3: Primary capture action */}
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
        <If when={imageDefault()}>
          {(state) => (
            <If
              when={!state().allDefault}
              else={<Text style={{ fontSize: 11.5, color: "#81C995" }}>默认看图</Text>}
            >
              <Chip label="设为默认看图" tone="subtle" onPress={() => void becomeDefaultViewer()} />
            </If>
          )}
        </If>
        <Chip label="截图" tone="primary" onPress={() => void captureScreen()} />
      </View>
    </View>
  );
}
