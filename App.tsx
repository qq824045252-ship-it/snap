import { effect, keymap, mount, View } from "nsh";
import { Application, Tray, Window, isAvailable as desktopAvailable } from "nsh/desktop";
import { Omarchy, Toaster } from "nsh-omarchy";
import trayIcon from "./assets/tray.svg";
import { CaptureOverlay } from "./src/components/CaptureOverlay";
import { ScrollShotOverlay } from "./src/components/ScrollShotOverlay";
import { Gallery } from "./src/components/Gallery";
import { Stage, commitInlineText } from "./src/components/Stage";
import { AnnotateDock, CropDock, ViewerDock } from "./src/components/Toolbar";
import { TopBar } from "./src/components/TopBar";
import {
  applyCrop,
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
import {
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
  omarchyTheme,
  redo,
  scrollShotSession,
  scrollShotStatus,
  settingsOpen,
  step,
  tool,
  trayMessage,
  undo,
  view,
} from "./src/state";
import {
  clearClipboardHistory,
  clipboardHistory,
  clipboardLabel,
  copyClipboardEntry,
  startClipboardWatch,
  stopClipboardWatch,
} from "./src/clipboard";
import { checkUpdate, updateState } from "./src/update";

let backgroundServiceStarted = false;
let omarchyStarted = false;

/** Follows the Omarchy system theme and mirrors it into a reactive signal. */
function startOmarchyTheme() {
  if (omarchyStarted) return;
  omarchyStarted = true;
  Omarchy.followSystem();
  const current = Omarchy.current();
  if (current) omarchyTheme.set({ name: current.name, mode: current.mode });
  Omarchy.onChange((theme) => omarchyTheme.set({ name: theme.name, mode: theme.mode }));
}

/**
 * Says what a tray menu action did, in the tooltip (the main window is usually
 * hidden while the tray is in use) and, when it is up, in its toast too. A
 * failure says why instead of disappearing.
 */
function sayTrayAction(result: { text: string; tone: "info" | "success" | "error" }) {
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

  startClipboardWatch();

  // Check GitHub Releases for a newer release a few seconds after start. Quiet:
  // a failure shows only when the user checks from 设置 or the tray menu.
  setTimeout(() => {
    void checkUpdate({ quiet: true });
  }, 3000);

  effect(() => {
    const autoStart = launchAtLogin();
    const shortcutText = captureShortcutLabel();
    const running = scrollShotStatus();
    const said = trayMessage();
    const history = clipboardHistory();
    const update = updateState();
    const hasUpdate = update.phase === "available" && update.update !== null;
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
        {
          label: "剪贴板",
          submenu: [
            ...(history.length > 0
              ? history.map((entry) => ({
                  label: clipboardLabel(entry),
                  onSelect: () => {
                    void copyClipboardEntry(entry).then(sayTrayAction);
                  },
                }))
              : [{ label: "（还没有复制过文字）", disabled: true }]),
            { type: "separator" as const },
            {
              label: "清空历史",
              disabled: history.length === 0,
              onSelect: () => {
                clearClipboardHistory();
                sayTrayAction({ text: "已清空剪贴板历史", tone: "success" });
              },
            },
          ],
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
          label: hasUpdate
            ? `有可用更新 v${update.update?.version ?? ""}`
            : "检查更新",
          onSelect: () => {
            showMainWindow();
            settingsOpen.set(true);
            const phase = updateState().phase;
            if (phase === "idle" || phase === "uptodate" || phase === "error") {
              void checkUpdate();
            }
          },
        },
        { type: "separator" },
        {
          label: "退出 nshsnap",
          onSelect: () => {
            stopClipboardWatch();
            Application.quit();
          },
        },
      ],
    });
  });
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
    ["d", "dot"],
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
    <View
      class="flex-1 bg-background text-foreground"
      style={{ flex: 1, flexDirection: "column", position: "relative" }}
    >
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
        </View>
      </View>
      <Toaster />
    </View>
  );
}

function Root() {
  startOmarchyTheme();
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
            movable={false}
            closeOnEscape
            onClosePress={cancelCapture}
            ref={(win) => {
              setTimeout(() => {
                // Linux (GTK) does not always honor defaultMode on a window
                // created while another one is hidden; asking again makes the
                // selector cover the display instead of sitting small, which
                // would scale the whole capture down inside the overlay.
                win.setMode("fullScreen");
                win.focus();
              }, 60);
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
