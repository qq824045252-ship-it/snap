import { Text, View, token } from "nsh";
import { Application, isAvailable as desktopAvailable } from "nsh/desktop";
import {
  Badge,
  Button,
  IconButton as OmarchyIconButton,
  Omarchy,
  Popover,
  Separator,
  Shortcut,
  Switch,
} from "nsh-omarchy";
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
import { IconButton } from "./AnnotateControls";
import { UpdatePanel } from "./UpdatePanel";

function SettingsContent() {
  return (
    <View style={{ gap: 12, width: 260 }}>
      {/* Default image viewer */}
      <View style={{ gap: 2 }}>
        <Text class="text-foreground" style={{ fontSize: 12.5, fontWeight: 600 }}>
          默认看图应用
        </Text>
        <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
          双击图片时使用 nshsnap 打开
        </Text>
        <If
          when={imageDefault()}
          else={
            <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
              打包版可用
            </Text>
          }
        >
          {(state) => (
            <If
              when={!state().allDefault}
              else={<Badge label="已设为默认" variant="success" />}
            >
              <View style={{ flexDirection: "row", paddingTop: 4 }}>
                <Button
                  label="设为默认"
                  size="small"
                  onPress={() => {
                    settingsOpen.set(false);
                    void becomeDefaultViewer();
                  }}
                />
              </View>
            </If>
          )}
        </If>
      </View>

      <Separator />

      {/* Launch at login */}
      <If when={desktopAvailable}>
        <View style={{ gap: 4 }}>
          <Switch
            label="开机自启动"
            checked={launchAtLogin()}
            onChange={({ checked }) => {
              void Application.setLaunchAtLogin(checked)
                .then(() => {
                  launchAtLogin.set(checked);
                  notify(checked ? "已开启开机自启动" : "已关闭开机自启动", "success");
                })
                .catch(() => {
                  notify("设置开机自启动失败", "error");
                });
            }}
          />
          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
            后台常驻托盘随时响应截图
          </Text>
        </View>
      </If>

      {/* In-app update */}
      <UpdatePanel />

      <Separator />

      {/* Shortcut info */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
          全局截图快捷键
        </Text>
        <Shortcut keys={Omarchy.shortcutLabel(captureShortcutLabel() || "Alt+A")} />
      </View>
    </View>
  );
}

export function TopBar() {
  return (
    <View
      class="bg-surface border-b border-border"
      style={{
        height: 48,
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 12,
        paddingRight: 14,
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
          <Text class="text-foreground" style={{ fontSize: 15, fontWeight: 700 }}>
            nshsnap
          </Text>
        </View>
        <Text
          class="text-muted-foreground"
          style={{
            fontSize: 11.5,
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
          tooltip={<Text style={{ fontSize: 11, color: token("foreground") }}>点击还原 100% 原始像素</Text>}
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
          hoverStyle={{ backgroundColor: token("accent") }}
        >
          <Text class="text-foreground" style={{ fontSize: 12, fontWeight: 600 }}>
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
        <Separator layout="vertical" />
        <IconButton
          icon="camera"
          label="截图"
          shortcut={captureShortcutLabel() || "Alt+A"}
          tone="primary"
          size="sm"
          onPress={() => void captureScreen()}
        />
        <Popover
          trigger={
            <OmarchyIconButton
              icon="settings"
              label="设置"
              variant="ghost"
              size="small"
              selected={settingsOpen()}
            />
          }
          title="设置"
          placement="bottom"
          align="end"
          open={settingsOpen()}
          onOpenChange={({ open }) => settingsOpen.set(open)}
        >
          <SettingsContent />
        </Popover>
      </View>
    </View>
  );
}
