import { Image, Scroll, Text, View } from "nsh";
import type { Accessor } from "nsh";
import type { GalleryItem, Source } from "../types";
import { importImages } from "../io";
import {
  activeId,
  deleteItem,
  filteredItems,
  galleryCollapsed,
  galleryFilter,
  selectItem,
} from "../state";
import type { GalleryFilter } from "../state";
import { Chip } from "./Chip";

const SOURCE_LABEL: Record<Source, string> = {
  local: "本地",
  capture: "截图",
  sample: "示例",
};

const FILTER_TABS: { id: GalleryFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "local", label: "本地" },
  { id: "capture", label: "截图" },
];

function FilterTab(props: { id: GalleryFilter; label: string }) {
  return (
    <View
      role="button"
      onPress={() => galleryFilter.set(props.id)}
      style={{
        flex: 1,
        height: 26,
        borderRadius: 999,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: galleryFilter() === props.id ? "#282A2C" : "transparent",
        cursor: "pointer",
      }}
    >
      <Text
        style={{
          fontSize: 11.5,
          fontWeight: 600,
          color: galleryFilter() === props.id ? "#E3E3E3" : "#8E918F",
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function Thumb(props: { item: Accessor<GalleryItem> }) {
  const selected = () => activeId() === props.item().id;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: 8,
        paddingRight: 6,
        paddingTop: 7,
        paddingBottom: 7,
        borderRadius: 12,
        backgroundColor: selected() ? "rgba(168,199,250,0.14)" : "transparent",
      }}
      hoverStyle={{ backgroundColor: selected() ? "rgba(168,199,250,0.18)" : "#282A2C" }}
    >
      {/* Select target and delete button are siblings so delete never triggers select */}
      <View
        role="button"
        onPress={() => selectItem(props.item().id)}
        style={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          cursor: "pointer",
        }}
      >
        <Image
          src={props.item().src}
          style={{
            width: 52,
            height: 38,
            borderRadius: 8,
            backgroundColor: "#131314",
            objectFit: "cover",
          }}
        />
        <View style={{ flex: 1, flexDirection: "column", gap: 2 }}>
          <Text
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: selected() ? "#E3E3E3" : "#C4C7C5",
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {props.item().name}
          </Text>
          <Text style={{ fontSize: 10.5, color: "#8E918F" }}>
            {`${props.item().width}×${props.item().height} · ${SOURCE_LABEL[props.item().source]}${
              props.item().annotations.length > 0 ? ` · ${props.item().annotations.length} 标` : ""
            }`}
          </Text>
        </View>
      </View>

      <View
        role="button"
        onPress={() => deleteItem(props.item().id)}
        style={{
          width: 24,
          height: 24,
          borderRadius: 12,
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        }}
        hoverStyle={{ backgroundColor: "rgba(242,139,130,0.16)" }}
      >
        <Text style={{ fontSize: 11, color: "#8E918F" }}>✕</Text>
      </View>
    </View>
  );
}

export function Gallery() {
  return (
    <If
      when={galleryCollapsed()}
      else={
        <View
          style={{
            width: 244,
            flexDirection: "column",
            borderRightWidth: 1,
            borderRightColor: "rgba(255,255,255,0.08)",
            backgroundColor: "#1E1F20",
          }}
        >
          {/* Open image + collapse */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 12,
              paddingBottom: 10,
            }}
          >
            <View style={{ flex: 1 }}>
              <Chip label="打开图片" tone="solid" onPress={() => void importImages()} />
            </View>
            <View
              role="button"
              onPress={() => galleryCollapsed.set(true)}
              style={{
                width: 30,
                height: 30,
                borderRadius: 15,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
              hoverStyle={{ backgroundColor: "#282A2C" }}
            >
              <Text style={{ fontSize: 13, color: "#8E918F" }}>«</Text>
            </View>
          </View>

          {/* Segmented filter */}
          <View style={{ paddingLeft: 12, paddingRight: 12, paddingBottom: 10 }}>
            <View
              style={{
                flexDirection: "row",
                padding: 3,
                borderRadius: 999,
                backgroundColor: "#131314",
              }}
            >
              <Each of={FILTER_TABS} key={(tab) => tab.id}>
                {(tab) => <FilterTab id={tab().id} label={tab().label} />}
              </Each>
            </View>
          </View>

          {/* List header */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingLeft: 14,
              paddingRight: 14,
              paddingBottom: 6,
            }}
          >
            <Text style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: 1, color: "#7C8085" }}>
              图库
            </Text>
            <View style={{ flex: 1 }} />
            <Text style={{ fontSize: 10.5, color: "#7C8085" }}>{`${filteredItems().length} 张`}</Text>
          </View>

          {/* Thumbnails */}
          <Scroll style={{ flex: 1 }} contentStyle={{ paddingLeft: 8, paddingRight: 8, paddingBottom: 12, gap: 4 }}>
            <If
              when={filteredItems().length > 0}
              else={
                <View style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 28, alignItems: "center" }}>
                  <Text style={{ fontSize: 11.5, color: "#8E918F" }}>暂无匹配图片</Text>
                </View>
              }
            >
              <Each of={filteredItems()} key={(item) => item.id}>
                {(item) => <Thumb item={item} />}
              </Each>
            </If>
          </Scroll>
        </View>
      }
    >
      <View
        style={{
          width: 52,
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
          paddingTop: 12,
          borderRightWidth: 1,
          borderRightColor: "rgba(255,255,255,0.08)",
          backgroundColor: "#1E1F20",
        }}
      >
        <View
          role="button"
          onPress={() => galleryCollapsed.set(false)}
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
          hoverStyle={{ backgroundColor: "#282A2C" }}
        >
          <Text style={{ fontSize: 14, color: "#C4C7C5" }}>»</Text>
        </View>
        <View
          role="button"
          onPress={() => void importImages()}
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
          hoverStyle={{ backgroundColor: "#282A2C" }}
        >
          <Text style={{ fontSize: 14, color: "#A8C7FA" }}>+</Text>
        </View>
      </View>
    </If>
  );
}
