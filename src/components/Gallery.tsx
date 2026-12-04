import { Image, Scroll, Text, View, platform } from "nsh";
import type { Accessor } from "nsh";
import type { GalleryItem, ImportedFolder, Source } from "../types";
import {
  deleteGalleryItem,
  importFolder,
  importImages,
  removeFolder,
  togglePinFolder,
  togglePinImage,
} from "../io";
import {
  activeFolder,
  activeFolderPath,
  activeId,
  filteredItems,
  folders,
  galleryCollapsed,
  galleryFilter,
  selectFolder,
  selectItem,
} from "../state";
import type { GalleryFilter } from "../state";
import { Chip } from "./Chip";

const SOURCE_LABEL: Record<Source, string> = {
  local: "图片",
  capture: "截图",
  sample: "示例",
};

const FILTER_TABS: { id: GalleryFilter; label: string }[] = [
  { id: "images", label: "图片" },
  { id: "folders", label: "文件夹" },
  { id: "capture", label: "截图" },
];

/** A small pin toggle, shared by folder rows and picture rows. */
function PinButton(props: { pinned: Accessor<boolean>; onPress: () => void }) {
  return (
    <View
      role="button"
      accessibilityLabel={props.pinned() ? "取消钉住" : "钉住，下次启动仍自动打开"}
      tooltip={
        <Text style={{ fontSize: 11, color: "#E3E3E3" }}>
          {props.pinned() ? "取消钉住" : "钉住，下次启动还在"}
        </Text>
      }
      onPress={props.onPress}
      style={{
        width: 20,
        height: 20,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "transparent",
        cursor: "pointer",
      }}
      hoverStyle={{
        backgroundColor: "#2A2C2E",
      }}
      activeStyle={{ opacity: 0.7 }}
    >
      <Text
        style={{
          // Windows' own pin glyph (Segoe MDL2 Assets) is drawn and hinted for
          // this size; elsewhere the emoji carries the same meaning.
          fontFamily: platform.os === "windows" ? "Segoe MDL2 Assets" : undefined,
          fontSize: 13,
          lineHeight: 13,
          color: props.pinned() ? "#A8C7FA" : "#8E918F",
        }}
      >
        {platform.os === "windows" ? "\uE840" : "📌"}
      </Text>
    </View>
  );
}

function FilterTab(props: { id: GalleryFilter; label: string }) {
  return (
    <View
      role="button"
      onPress={() => {
        galleryFilter.set(props.id);
        if (props.id === "folders" && activeFolderPath() === null && folders().length > 0) {
          selectFolder(folders()[0].path);
        }
      }}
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
          fontSize: 11,
          fontWeight: 600,
          color: galleryFilter() === props.id ? "#E3E3E3" : "#8E918F",
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function FolderRow(props: { folder: Accessor<ImportedFolder> }) {
  const selected = () => activeFolderPath() === props.folder().path;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: 8,
        paddingRight: 6,
        paddingTop: 6,
        paddingBottom: 6,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: selected() ? "rgba(168,199,250,0.45)" : "transparent",
        backgroundColor: selected() ? "rgba(168,199,250,0.16)" : "#161718",
      }}
      hoverStyle={{
        backgroundColor: selected() ? "rgba(168,199,250,0.2)" : "#26282A",
      }}
    >
      {/* Click folder name/meta to filter gallery strictly to this folder */}
      <View
        role="button"
        onPress={() => selectFolder(props.folder().path)}
        style={{
          flex: 1,
          flexDirection: "column",
          gap: 1,
          cursor: "pointer",
        }}
      >
        <Text
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: selected() ? "#E3E3E3" : "#C4C7C5",
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.folder().name}
        </Text>
        <Text style={{ fontSize: 10, color: selected() ? "#A8C7FA" : "#8E918F" }}>
          {`${props.folder().count} 张 · ${props.folder().pinned ? "已钉住" : "本次有效"}`}
        </Text>
      </View>

      <PinButton
        pinned={() => props.folder().pinned}
        onPress={() => void togglePinFolder(props.folder().path)}
      />

      <View
        role="button"
        onPress={() => void removeFolder(props.folder().path)}
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        }}
        hoverStyle={{ backgroundColor: "rgba(242,139,130,0.16)" }}
      >
        <Text style={{ fontSize: 10.5, color: "#8E918F" }}>✕</Text>
      </View>
    </View>
  );
}

function sourceBadgeFor(item: GalleryItem): string {
  if (item.folderPath) {
    const match = folders().find((entry) => entry.path === item.folderPath);
    if (match) return match.name;
  }
  return SOURCE_LABEL[item.source];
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
          <Text
            style={{
              fontSize: 10.5,
              color: "#8E918F",
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {`${props.item().width}×${props.item().height} · ${sourceBadgeFor(props.item())}${
              props.item().annotations.length > 0 ? ` · ${props.item().annotations.length} 标` : ""
            }`}
          </Text>
        </View>
      </View>

      {/* Loose pictures (files and captures) can stay; a folder's pictures follow the folder. */}
      <If when={!props.item().folderPath && props.item().source !== "sample"}>
        <PinButton
          pinned={() => props.item().pinned === true}
          onPress={() => void togglePinImage(props.item().id)}
        />
      </If>

      <View
        role="button"
        onPress={() => void deleteGalleryItem(props.item().id)}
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
            width: 262,
            flexDirection: "column",
            borderRightWidth: 1,
            borderRightColor: "rgba(255,255,255,0.08)",
            backgroundColor: "#1E1F20",
          }}
        >
          {/* Open image + Import folder + collapse */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingLeft: 12,
              paddingRight: 10,
              paddingTop: 12,
              paddingBottom: 10,
            }}
          >
            <View style={{ flex: 1 }}>
              <Chip label="打开图片" tone="solid" onPress={() => void importImages()} />
            </View>
            <View style={{ flex: 1 }}>
              <Chip label="导入文件夹" tone="subtle" onPress={() => void importFolder()} />
            </View>
            <View
              role="button"
              onPress={() => galleryCollapsed.set(true)}
              style={{
                width: 28,
                height: 28,
                borderRadius: 14,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
              hoverStyle={{ backgroundColor: "#282A2C" }}
            >
              <Text style={{ fontSize: 13, color: "#8E918F" }}>«</Text>
            </View>
          </View>

          {/* Segmented 4-way filter: 全部 / 图片 / 文件夹 / 截图 */}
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

          {/* Selectable folders list inside 文件夹 tab */}
          <If when={galleryFilter() === "folders"}>
            <View
              style={{
                flexDirection: "column",
                gap: 4,
                paddingLeft: 10,
                paddingRight: 10,
                paddingBottom: 10,
                borderBottomWidth: 1,
                borderBottomColor: "rgba(255,255,255,0.06)",
                marginBottom: 8,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingLeft: 4,
                  paddingRight: 4,
                  paddingBottom: 2,
                }}
              >
                <Text style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, color: "#7C8085" }}>
                  文件夹列表
                </Text>
                <View style={{ flex: 1 }} />
                <If when={folders().length > 1}>
                  <View
                    role="button"
                    onPress={() => selectFolder(null)}
                    style={{
                      paddingLeft: 6,
                      paddingRight: 6,
                      paddingTop: 2,
                      paddingBottom: 2,
                      borderRadius: 6,
                      backgroundColor: activeFolderPath() === null ? "rgba(168,199,250,0.16)" : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        color: activeFolderPath() === null ? "#A8C7FA" : "#8E918F",
                      }}
                    >
                      查看全部
                    </Text>
                  </View>
                </If>
              </View>

              <If
                when={folders().length > 0}
                else={
                  <View style={{ paddingTop: 10, paddingBottom: 10, alignItems: "center" }}>
                    <Text style={{ fontSize: 11, color: "#8E918F" }}>
                      点击上方「导入文件夹」添加目录
                    </Text>
                  </View>
                }
              >
                <Scroll style={{ maxHeight: 168 }} contentStyle={{ gap: 4 }}>
                  <Each of={folders()} key={(folder) => folder.path}>
                    {(folder) => <FolderRow folder={folder} />}
                  </Each>
                </Scroll>
              </If>
            </View>
          </If>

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
            <Text
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                letterSpacing: 0.8,
                color: "#7C8085",
                numberOfLines: 1,
                textOverflow: "ellipsis",
                flex: 1,
              }}
            >
              {(() => {
                const filter = galleryFilter();
                if (filter === "folders") {
                  const selected = activeFolder();
                  return selected ? `图库 · ${selected.name}` : "图库 · 全部文件夹";
                }
                return filter === "capture" ? "图库 · 截图" : "图库 · 单张图片";
              })()}
            </Text>
            <Text style={{ fontSize: 10.5, color: "#7C8085" }}>{`${filteredItems().length} 张`}</Text>
          </View>

          {/* Thumbnails */}
          <Scroll style={{ flex: 1 }} contentStyle={{ paddingLeft: 8, paddingRight: 8, paddingBottom: 12, gap: 4 }}>
            <If
              when={filteredItems().length > 0}
              else={
                <View style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 28, alignItems: "center" }}>
                  <Text style={{ fontSize: 11.5, color: "#8E918F" }}>
                    {galleryFilter() === "folders"
                      ? "请选择或导入一个文件夹"
                      : galleryFilter() === "capture"
                        ? "暂无截图"
                        : "暂无匹配图片"}
                  </Text>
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
