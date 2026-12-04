import { effect, keymap, mount, signal, Text, View } from "nsh";
import { Application, Tray, Window, isAvailable as desktopAvailable } from "nsh/desktop";
import trayIcon from "./assets/tray.svg";
import { CaptureOverlay } from "./src/components/CaptureOverlay";
import { ScrollShotOverlay } from "./src/components/ScrollShotOverlay";
import { Gallery } from "./src/components/Gallery";
import { Stage } from "./src/components/Stage";
import { AnnotateDock, ViewerDock } from "./src/components/Toolbar";
import { TopBar } from "./src/components/TopBar";
import {
  cancelCapture,
  captureScreen,
  hideMainWindow,
  imagePathsFromArgs,
  openImagePaths,
  refreshImageDefault,
  registerImageApp,
  registerCaptureShortcut,
  restorePinned,
  savePng,
  showMainWindow,
} from "./src/io";
import { captureSession, notify, redo, scrollShotSession, scrollShotStatus, step, toast, undo, view } from "./src/state";

const launchAtLogin = signal(false);
/** The keystroke the system took for the global screenshot hotkey; empty until it knows. */
const captureShortcutLabel = signal("");

let backgroundServiceStarted = false;

function setupBackgroundService() {
  if (!desktopAvailable) return;

  // Keep the process, the loaded OCR engine and the gallery alive in the tray
  // when the main window is closed; quitting is the tray menu's business.
  Application.setQuitMode("explicit");

  Application.on("reopen", () => showMainWindow());
  Application.on("secondInstance", ({ args, cwd }) => {
    showMainWindow();
    const files = imagePathsFromArgs(args, cwd);
    if (files.length > 0) void openImagePaths(files);
  });
  // A double-click, "Open with" or a drop on the exe: Windows launches the app
  // with the file's path, or hands it to the one already running.
  Application.on("openFiles", ({ paths }) => {
    showMainWindow();
    void openImagePaths(paths);
  });

  // Packaged builds add themselves to Open With and Settings > Default apps.
  void registerImageApp();

  void Application.launchAtLogin()
    .then((enabled) => launchAtLogin.set(enabled))
    .catch(() => {});

  // The hotkey works from any app, including while this window sits in the tray.
  void registerCaptureShortcut().then((label) => {
    if (label) captureShortcutLabel.set(label);
  });

  effect(() => {
    const autoStart = launchAtLogin();
    const shortcutText = captureShortcutLabel();
    // A long shot runs with the overlay off the screen: the tooltip is where
    // its progress can be seen while it scrolls.
    const running = scrollShotStatus();
    Tray.set({
      icon: trayIcon,
      tooltip: running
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
  // Restore the folders and single pictures pinned in Storage.
  void restorePinned();

  // Alt+A works from any app, including while this window is in the background.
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

  return (
    <View style={{ flex: 1, flexDirection: "column", backgroundColor: "#131314" }}>
      <TopBar />
      <View style={{ flex: 1, flexDirection: "row" }}>
        <Gallery />
        <View style={{ flex: 1, position: "relative" }}>
          <Stage />
          <If when={view() === "annotate"}>
            <AnnotateDock />
          </If>
          <If when={view() === "viewer"}>
            <ViewerDock />
          </If>
          <Toast />
        </View>
      </View>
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
        // The close button hides the window into the tray instead of quitting,
        // so the loaded model and the gallery stay in memory.
        closeOnPress={false}
        onClosePress={hideMainWindow}
        onFocusChange={({ focused }) => {
          // The user may have changed the default image app in Settings or in
          // an Open With dialog while this window was in the background.
          if (focused) void refreshImageDefault();
        }}
        ref={(win) => {
          // Opened from a terminal, the window can come up behind it; take the
          // keyboard so the in-app shortcuts work without a click first.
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
              // Opened from the tray's hotkey, the overlay shows while another
              // app still has the keyboard: take it, so Enter confirms and Esc
              // cancels instead of going to the app underneath.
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
