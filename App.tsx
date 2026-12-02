import { keymap, mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Gallery } from "./src/components/Gallery";
import { Stage } from "./src/components/Stage";
import { AnnotateDock, ViewerDock } from "./src/components/Toolbar";
import { TopBar } from "./src/components/TopBar";
import { restorePinnedFolders, savePng } from "./src/io";
import { redo, step, toast, undo, view } from "./src/state";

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
  // Restore any pinned local folders saved in Storage.
  void restorePinnedFolders();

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

mount(() => (
  <Window
    id="main"
    title="nshsnap"
    defaultSize={{ width: 1280, height: 840 }}
    minSize={{ width: 940, height: 640 }}
  >
    <App />
  </Window>
));
