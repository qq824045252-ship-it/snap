import { Image, Scroll, Text, View } from "nsh";
import type { Accessor } from "nsh";
import type { GalleryItem } from "../types";
import { activeId, deleteItem, items, selectItem } from "../state";

function Thumb(props: { item: Accessor<GalleryItem> }) {
  const selected = () => activeId() === props.item().id;
  return (
    <View
      role="button"
      onPress={() => selectItem(props.item().id)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        padding: 6,
        borderRadius: 9,
        backgroundColor: selected() ? "#28303C" : "transparent",
        cursor: "pointer",
      }}
      hoverStyle={{ backgroundColor: selected() ? "#28303C" : "#1F2123" }}
    >
      <Image
        src={props.item().src}
        style={{
          width: 38,
          height: 38,
          borderRadius: 6,
          backgroundColor: "#282A2C",
          objectFit: "cover",
        }}
      />
      <View style={{ flex: 1, flexDirection: "column", gap: 2 }}>
        <Text
          style={{
            fontSize: 11.5,
            fontWeight: 600,
            color: selected() ? "#DCE5F5" : "#C7CACF",
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.item().name}
        </Text>
        <Text style={{ fontSize: 10.5, color: "#7C8085" }}>
          {`${props.item().width}×${props.item().height}${
            props.item().annotations.length > 0 ? ` · ${props.item().annotations.length} 标注` : ""
          }`}
        </Text>
      </View>
      <View
        role="button"
        onPress={() => deleteItem(props.item().id)}
        style={{ padding: 4, borderRadius: 5, cursor: "pointer" }}
        hoverStyle={{ backgroundColor: "#3A2A2A" }}
      >
        <Text style={{ fontSize: 11, color: "#8E9196" }}>✕</Text>
      </View>
    </View>
  );
}

export function Gallery() {
  return (
    <View
      style={{
        width: 214,
        flexDirection: "column",
        borderRightWidth: 1,
        borderRightColor: "rgba(255,255,255,0.08)",
        backgroundColor: "#161718",
      }}
    >
      <View
        style={{
          height: 36,
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: 14,
          paddingRight: 12,
        }}
      >
        <Text style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: 1.2, color: "#7C8085" }}>
          图库
        </Text>
        <View style={{ flex: 1 }} />
        <Text style={{ fontSize: 10.5, color: "#7C8085" }}>{`${items().length} 张`}</Text>
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ paddingLeft: 8, paddingRight: 8, paddingBottom: 8, gap: 4 }}>
        <Each of={items()} key={(item) => item.id}>
          {(item) => <Thumb item={item} />}
        </Each>
      </Scroll>
    </View>
  );
}
