import { Text, View } from "nsh";
import { Application, isAvailable as desktopAvailable } from "nsh/desktop";
import { becomeDefaultViewer, captureScreen, copyImage, savePng } from "../io";
import {
  activeItem,
  actualSize,
  cancelCrop,
  captureShortcutLabel,
  cropMode,
  exitAnnotate,
  fitToStage,
  galleryCollapsed,
  imageDefault,
  launchAtLogin,
  notify,
  rotateActive,
  settingsOpen,
  startCrop,
  toggleGallery,
  view,
  zoom,
  zoomIn,
  zoomOut,
} from "../state";
import { Divider, IconButton } from "./AnnotateControls";
import { Chip } from "./Chip";
import { UpdatePanel } from "./UpdatePanel";

export function SettingsPopover() {
  return (
    <If when={settingsOpen()}>
      <View
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          pointerEvents: "box-none",
        }}
      >
        {/* Transparent click-away backdrop */}
        <View
          role="button"
          onPress={() => settingsOpen.set(false)}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "transparent",
          }}
        />
        <View
          style={{
            position: "absolute",
            right: 16,
            top: 52,
            width: 268,
            padding: 14,
            gap: 12,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.12)",
            backgroundColor: "#1E1F20",
            pointerEvents: "auto",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontSize: 13, fontWeight: 700, color: "#E3E3E3" }}>设置</Text>
            <IconButton
              icon="cancel"
              label="关闭"
              size="sm"
              onPress={() => settingsOpen.set(false)}
            />
          </View>

          {/* Default image viewer */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 12.5, fontWeight: 600, color: "#E3E3E3" }}>默认看图应用</Text>
              <Text style={{ fontSize: 11, color: "#8E918F" }}>双击图片时使用 nshsnap 打开</Text>
            </View>
            <If
              when={imageDefault()}
              else={<Text style={{ fontSize: 11, color: "#7C8085" }}>打包版可用</Text>}
            >
              {(state) => (
                <If
                  when={!state().allDefault}
                  else={<Text style={{ fontSize: 11.5, fontWeight: 600, color: "#81C995" }}>已设为默认</Text>}
                >
                  <Chip
                    label="设为默认"
                    tone="subtle"
                    onPress={() => {
                      settingsOpen.set(false);
                      void becomeDefaultViewer();
                    }}
                  />
                </If>
              )}
            </If>
          </View>

          {/* Launch at login */}
          <If when={desktopAvailable}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: "#E3E3E3" }}>开机自启动</Text>
                <Text style={{ fontSize: 11, color: "#8E918F" }}>后台常驻托盘随时响应截图</Text>
              </View>
              <Chip
                label={launchAtLogin() ? "已开启" : "未开启"}
                tone={launchAtLogin() ? "subtle" : "solid"}
                onPress={() => {
                  const next = !launchAtLogin();
                  void Application.setLaunchAtLogin(next)
                    .then(() => {
                      launchAtLogin.set(next);
                      notify(next ? "已开启开机自启动" : "已关闭开机自启动", "success");
                    })
                    .catch(() => {
                      notify("设置开机自启动失败", "error");
                    });
                }}
              />
            </View>
          </If>

          {/* In-app update */}
          <UpdatePanel />

          {/* Shortcut info */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingTop: 8,
              borderTopWidth: 1,
              borderTopColor: "rgba(255,255,255,0.08)",
            }}
          >
            <Text style={{ fontSize: 12, color: "#9AA0A6" }}>全局截图快捷键</Text>
            <Text style={{ fontSize: 12, fontWeight: 600, color: "#A8C7FA" }}>
              {captureShortcutLabel() || "Alt+A"}
            </Text>
          </View>
        </View>
      </View>
    </If>
  );
}

export function TopBar() {
  return (
    <View
      style={{
        height: 48,
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 12,
        paddingRight: 14,
        borderBottomWidth: 1,
        borderBottomColor: "rgba(255,255,255,0.08)",
        backgroundColor: "#131314",
      }}
    >
      {/* Zone 1: Sidebar toggle + Brand + quiet file metadata */}
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
        <IconButton
          icon="sidebar"
          label={galleryCollapsed() ? "展开图库" : "收起图库"}
          size="sm"
          active={!galleryCollapsed()}
          onPress={toggleGallery}
        />
        <View
          role="button"
          onPress={() => {
            if (view() === "annotate") exitAnnotate();
          }}
          style={{ cursor: "pointer", paddingRight: 2 }}
        >
          <Text style={{ fontSize: 15, fontWeight: 700, color: "#E3E3E3" }}>nshsnap</Text>
        </View>
        <Text
          style={{
            fontSize: 11.5,
            color: "#7C8085",
            numberOfLines: 1,
            textOverflow: "ellipsis",
            flex: 1,
          }}
        >
          {(() => {
            const item = activeItem();
            if (!item) return "本地看图 · 标注 · OCR";
            const marks = item.annotations.length > 0 ? ` · ${item.annotations.length} 处标注` : "";
            return `${item.name} · ${item.width}×${item.height}${marks}`;
          })()}
        </Text>
      </View>

      {/* Zone 2: Persistent canvas viewport controls (available in both 看图 & 标注) */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <IconButton icon="minus" label="缩小" size="sm" disabled={!activeItem()} onPress={zoomOut} />
        <View
          role="button"
          accessibilityLabel="重置为 100%"
          tooltip={<Text style={{ fontSize: 11, color: "#E3E3E3" }}>点击还原 100% 原始像素</Text>}
          onPress={actualSize}
          style={{
            height: 28,
            minWidth: 46,
            paddingLeft: 6,
            paddingRight: 6,
            borderRadius: 7,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
          hoverStyle={{ backgroundColor: "#282A2C" }}
        >
          <Text style={{ fontSize: 12, fontWeight: 600, color: "#C4C7C5" }}>
            {`${Math.round(zoom() * 100)}%`}
          </Text>
        </View>
        <IconButton icon="plus" label="放大" size="sm" disabled={!activeItem()} onPress={zoomIn} />
        <IconButton icon="fit" label="适应窗口" size="sm" disabled={!activeItem()} onPress={fitToStage} />
        <IconButton icon="rotate" label="顺时针旋转 90°" size="sm" disabled={!activeItem()} onPress={rotateActive} />
        <IconButton
          icon="crop"
          label={cropMode() ? "取消裁剪" : "裁剪图片"}
          size="sm"
          active={cropMode()}
          disabled={!activeItem()}
          onPress={() => {
            if (cropMode()) cancelCrop();
            else startCrop();
          }}
        />
      </View>

      {/* Zone 3: Unified export, capture & settings */}
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
        <IconButton
          icon="copy"
          label="复制图像"
          size="sm"
          disabled={!activeItem()}
          onPress={() => void copyImage()}
        />
        <IconButton
          icon="save"
          label="保存 PNG"
          shortcut="Ctrl+S"
          size="sm"
          disabled={!activeItem()}
          onPress={() => void savePng()}
        />
        <Divider />
        <Chip
          label="截图"
          tone="primary"
          onPress={() => void captureScreen()}
        />
        <IconButton
          icon="settings"
          label="设置"
          size="sm"
          active={settingsOpen()}
          onPress={() => settingsOpen.set(!settingsOpen())}
        />
      </View>
    </View>
  );
}
