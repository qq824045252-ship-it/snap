import { Image, Text, View, platform } from "nsh";
import type { Accessor } from "nsh";
import { requestScrollShotCancel, requestScrollShotStop } from "../state";
import type { ScrollShotSession } from "../state";
import { Button } from "nsh-omarchy";

/**
 * WeChat-style vertical live preview panel parked strictly outside the scroll
 * capture region (right side by default, left side if near the right edge).
 */
export function ScrollShotOverlay(props: { session: Accessor<ScrollShotSession> }) {
  const dotColor = () => {
    const s = props.session();
    if (s.notice?.tone === "error") return "#F28B82";
    if (s.notice?.tone === "success") return "#81C995";
    if (s.warning) return "#FDD663";
    if (s.limitReached) return "#F28B82";
    return "#81C995";
  };

  return (
    <View
      style={{
        flex: 1,
        flexDirection: "column",
        borderRadius: 12,
        borderWidth: 1,
        borderColor: props.session().warning
          ? "rgba(253,214,99,0.55)"
          : "rgba(255,255,255,0.14)",
        backgroundColor: "#18191A",
        overflow: "hidden",
      }}
    >
      {/* Draggable header with live status */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          height: 36,
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          paddingLeft: 12,
          paddingRight: 10,
          borderBottomWidth: 1,
          borderBottomColor: "rgba(255,255,255,0.08)",
          backgroundColor: "#1E1F20",
        }}
      >
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: dotColor(),
          }}
        />
        <Text
          style={{
            flex: 1,
            fontSize: 11.5,
            fontWeight: 600,
            color:
              props.session().notice?.tone === "error"
                ? "#F28B82"
                : props.session().warning
                  ? "#FDD663"
                  : "#E3E3E3",
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {(() => {
            const s = props.session();
            if (s.notice) return s.notice.text;
            if (s.warning) return s.warning;
            if (s.limitReached) return `已达上限 · ${s.height}px`;
            if (s.segments === 0) return platform.os === "linux" ? "长截图预览 · 请手动滚动目标窗口" : "长截图预览 · 请滚动";
            return `已拼 ${s.segments} 段 · ${s.height}px`;
          })()}
        </Text>
      </View>

      {/* Live stitched thumbnail preview (shows latest growing end) */}
      <View
        style={{
          flex: 1,
          padding: 8,
          backgroundColor: "#111213",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <If
          when={Boolean(props.session().preview)}
          else={
            <Text style={{ fontSize: 11.5, color: "#7C8085" }}>
              正在准备预览…
            </Text>
          }
        >
          <Image
            src={props.session().preview}
            style={{
              width: "100%",
              height: "100%",
              borderRadius: 6,
              backgroundColor: "#18191A",
              objectFit: "contain",
            }}
          />
        </If>
      </View>

      {/* Bottom Finish / Cancel actions */}
      <View
        style={{
          height: 44,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingLeft: 10,
          paddingRight: 10,
          borderTopWidth: 1,
          borderTopColor: "rgba(255,255,255,0.08)",
          backgroundColor: "#1E1F20",
        }}
      >
        <Text style={{ fontSize: 10.5, color: "#8E918F" }}>
          {`${props.session().area.width}×${props.session().height}`}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Button label="取消" variant="danger" size="small" onPress={requestScrollShotCancel} />
          <Button label="完成" variant="primary" size="small" onPress={requestScrollShotStop} />
        </View>
      </View>
    </View>
  );
}
