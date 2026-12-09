import { effect, keymap, mount, Text, View } from "nsh";
import { Application, Tray, Window, isAvailable as desktopAvailable } from "nsh/desktop";
import trayIcon from "./assets/tray.svg";
import { CaptureOverlay } from "./src/components/CaptureOverlay";
import { ScrollShotOverlay } from "./src/components/ScrollShotOverlay";
import { Gallery } from "./src/components/Gallery";
import { Stage, commitInlineText } from "./src/components/Stage";
import { AnnotateDock, CropDock, ViewerDock } from "./src/components/Toolbar";
import { SettingsPopover, TopBar } from "./src/components/TopBar";
import {
  applyCrop,
  cancelCapture,
  captureScreen,
  copyRecognizedText,
  hideMainWindow,
  imagePathsFromArgs,
  openImagePaths,
  readClipboardText,
  refreshImageDefault,
  registerImageApp,
  registerCaptureShortcut,
  restorePinned,
  savePng,
  showMainWindow,
} from "./src/io";
import {
  activeItem,
  announceTrayAction,
  cancelCrop,
  captureSession,
  captureShortcutLabel,
  cropMode,
  exitAnnotate,
  inlineText,
  launchAtLogin,
  notify,
  ocrMode,
  redo,
  scrollShotSession,
  scrollShotStatus,
  settingsOpen,
  step,
  toast,
  tool,
  trayMessage,
  undo,
  view,
} from "./src/state";

let backgroundServiceStarted = false;

/**
 * Runs one tray menu clipboard action and says what it did, in the tooltip (the
 * main window is usually hidden while the tray is in use) and, when it is up,
 * in its toast too. A failure says why instead of disappearing. Text only: the
 * tray hands text between the clipboard and the app, never pictures.
 */
async function trayClipboardAction(
  action: () => Promise<{ text: string; tone: "info" | "success" | "error" }>,
) {
  let result: { text: string; tone: "info" | "success" | "error" };
  try {
    result = await action();
  } catch (error) {
    result = { text: error instanceof Error ? error.message : "操作失败", tone: "error" };
  }
  announceTrayAction(result.text);
  const mainWin = Window.get("main");
  if (mainWin?.state()?.visible) notify(result.text, result.tone);
}

function setupBackgroundService() {
  if (!desktopAvailable) return;

  Application.setQuitMode("explicit");

  Application.on("reopen", () => showMainWindow());
  Application.on("secondInstance", ({ args, cwd }) => {
    showMainWindow();
    const files = imagePathsFromArgs(args, cwd);
    if (files.length > 0) void openImagePaths(files);
  });
  Application.on("openFiles", ({ paths }) => {
    showMainWindow();
    void openImagePaths(paths);
  });

  void registerImageApp();

  void Application.launchAtLogin()
    .then((enabled) => launchAtLogin.set(enabled))
    .catch(() => {});

  void registerCaptureShortcut().then((label) => {
    if (label) captureShortcutLabel.set(label);
  });

  effect(() => {
    const autoStart = launchAtLogin();
    const shortcutText = captureShortcutLabel();
    const running = scrollShotStatus();
    const active = activeItem();
    const recognized = (active?.ocr.text ?? "").trim().length;
    const said = trayMessage();
    Tray.set({
      icon: trayIcon,
      tooltip: said
        ? `nshsnap · ${said}`
        : running
          ? `nshsnap · ${running}`
          : shortcutText
            ? `nshsnap · 后台常驻 (${shortcutText} 截图)`
            : "nshsnap · 后台常驻",
      onClick: () => showMainWindow(),
      menu: [
        {
          label: shortcutText ? `自定义截图 (${shortcutText})` : "自定义截图",
          onSelect: () => void captureScreen(),
        },
        {
          label: "显示主窗口",
          onSelect: () => showMainWindow(),
        },
        { type: "separator" },
        {
          label: "从剪贴板读文字",
          onSelect: () => void trayClipboardAction(readClipboardText),
        },
        {
          label: recognized
            ? `复制识别出的文字（${recognized} 字）`
            : "复制识别出的文字（暂无）",
          disabled: !recognized,
          onSelect: () => void trayClipboardAction(copyRecognizedText),
        },
        { type: "separator" },
        {
          label: "开机自启动",
          checked: autoStart,
          onSelect: () => {
            const next = !launchAtLogin();
            void Application.setLaunchAtLogin(next)
              .then(() => {
                launchAtLogin.set(next);
                notify(next ? "已开启开机自启动" : "已关闭开机自启动", "success");
              })
              .catch(() => {
                notify("设置开机自启动失败", "error");
              });
          },
        },
        { type: "separator" },
        {
          label: "退出 nshsnap",
          onSelect: () => Application.quit(),
        },
      ],
    });
  });
}

function Toast() {
  return (
    <If when={toast()}>
      {(value) => (
        <View
          style={{
            position: "absolute",
            left: 16,
            right: 16,
            top: 16,
            alignItems: "center",
            pointerEvents: "none",
          }}
        >
          <View
            style={{
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 7,
              paddingBottom: 7,
              borderRadius: 999,
              borderWidth: 1,
              backgroundColor:
                value().tone === "error"
                  ? "#2C1E1E"
                  : value().tone === "success"
                    ? "#1E2620"
                    : "#282A2C",
              borderColor:
                value().tone === "error"
                  ? "rgba(242,139,130,0.35)"
                  : value().tone === "success"
                    ? "rgba(129,201,149,0.3)"
                    : "rgba(255,255,255,0.12)",
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: 600,
                color:
                  value().tone === "error"
                    ? "#F28B82"
                    : value().tone === "success"
                      ? "#C4EED0"
                      : "#E3E3E3",
              }}
            >
              {value().text}
            </Text>
          </View>
        </View>
      )}
    </If>
  );
}

function App() {
  void restorePinned();
  void registerCaptureShortcut();

  // Keyboard shortcuts (ignored while typing inside text inputs).
  keymap.bind("left", () => step(-1), { repeat: true, when: "notEditing" });
  keymap.bind("right", () => step(1), { repeat: true, when: "notEditing" });
  keymap.bind(
    "mod+z",
    () => {
      if (view() === "annotate") undo();
    },
    { when: "notEditing" },
  );
  keymap.bind(
    "mod+y",
    () => {
      if (view() === "annotate") redo();
    },
    { when: "notEditing" },
  );
  keymap.bind(
    "mod+shift+z",
    () => {
      if (view() === "annotate") redo();
    },
    { when: "notEditing" },
  );
  keymap.bind(
    "mod+s",
    () => {
      void savePng();
    },
    { when: "notEditing" },
  );
  keymap.bind(
    "o",
    () => {
      if (!cropMode()) {
        ocrMode.set(!ocrMode());
        if (ocrMode()) notify("在图片上拖框即可识别并复制文字", "info");
      }
    },
    { when: "notEditing" },
  );

  // Quick single-key tool switching while annotating.
  const toolKeys: [string, Parameters<typeof tool.set>[0]][] = [
    ["a", "arrow"],
    ["r", "rect"],
    ["e", "ellipse"],
    ["p", "pen"],
    ["h", "highlight"],
    ["m", "mosaic"],
    ["n", "step"],
    ["t", "text"],
  ];
  for (const [key, target] of toolKeys) {
    keymap.bind(
      key,
      () => {
        if (view() === "annotate" && !cropMode()) {
          ocrMode.set(false);
          tool.set(target);
        }
      },
      { when: "notEditing" },
    );
  }

  keymap.bind(
    "enter",
    () => {
      if (cropMode()) void applyCrop();
      else if (inlineText()) commitInlineText();
    },
    { when: "notEditing" },
  );
  keymap.bind(
    "escape",
    () => {
      if (settingsOpen()) settingsOpen.set(false);
      else if (inlineText()) inlineText.set(null);
      else if (cropMode()) cancelCrop();
      else if (ocrMode()) ocrMode.set(false);
      else if (view() === "annotate") exitAnnotate();
    },
    { when: "notEditing" },
  );

  return (
    <View style={{ flex: 1, flexDirection: "column", backgroundColor: "#131314", position: "relative" }}>
      <TopBar />
      <View style={{ flex: 1, flexDirection: "row" }}>
        <Gallery />
        <View style={{ flex: 1, position: "relative" }}>
          <Stage />
          <If when={cropMode()}>
            <CropDock />
          </If>
          <If when={!cropMode() && view() === "annotate"}>
            <AnnotateDock />
          </If>
          <If when={!cropMode() && view() === "viewer"}>
            <ViewerDock />
          </If>
          <Toast />
        </View>
      </View>
      <SettingsPopover />
    </View>
  );
}

function Root() {
  if (!backgroundServiceStarted) {
    backgroundServiceStarted = true;
    setupBackgroundService();
  }

  return (
    <>
      <Window
        id="main"
        title="nshsnap"
        defaultSize={{ width: 1280, height: 840 }}
        minSize={{ width: 940, height: 640 }}
        closeOnPress={false}
        onClosePress={hideMainWindow}
        onFocusChange={({ focused }) => {
          if (focused) void refreshImageDefault();
        }}
        ref={(win) => {
          setTimeout(() => win.focus(), 80);
        }}
      >
        <App />
      </Window>
      <If when={captureSession()}>
        {(session) => (
          <Window
            id="capture"
            title="nshsnap 截图"
            frame="none"
            defaultMode="fullScreen"
            level="aboveDock"
            taskbar={false}
            resizable={false}
            movable={false}
            closeOnEscape
            onClosePress={cancelCapture}
            ref={(win) => {
              setTimeout(() => win.focus(), 60);
            }}
          >
            <CaptureOverlay session={session} />
          </Window>
        )}
      </If>
      <If when={scrollShotSession()}>
        {(session) => (
          <Window
            id="scrollshot"
            title="nshsnap 长截图"
            kind="normal"
            frame="none"
            defaultSize={{ width: session().panelWidth, height: session().panelHeight }}
            defaultPosition={{ x: session().barX, y: session().barY }}
            level="aboveDock"
            taskbar={false}
            resizable={false}
            movable={true}
            focusable={false}
            activate={false}
          >
            <ScrollShotOverlay session={session} />
          </Window>
        )}
      </If>
    </>
  );
}

mount(Root);
