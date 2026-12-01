import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Gallery } from "./src/components/Gallery";
import { Stage } from "./src/components/Stage";
import { Toolbar } from "./src/components/Toolbar";
import { TopBar } from "./src/components/TopBar";
import { toast } from "./src/state";

function Toast() {
  return (
    <If when={toast()}>
      {(value) => (
        <View
          style={{
            position: "absolute",
            left: 232,
            bottom: 132,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 7,
            paddingBottom: 7,
            borderRadius: 10,
            borderWidth: 1,
            backgroundColor:
              value().tone === "error" ? "#2C1E1E" : value().tone === "success" ? "#1E2620" : "#282A2C",
            borderColor:
              value().tone === "error"
                ? "rgba(242,139,130,0.35)"
                : value().tone === "success"
                  ? "rgba(129,201,149,0.3)"
                  : "rgba(255,255,255,0.1)",
          }}
        >
          <Text
            style={{
              fontSize: 11.5,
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
      )}
    </If>
  );
}

function App() {
  return (
    <View style={{ flex: 1, flexDirection: "column", backgroundColor: "#131314", position: "relative" }}>
      <TopBar />
      <View style={{ flex: 1, flexDirection: "row" }}>
        <Gallery />
        <View style={{ flex: 1, flexDirection: "column" }}>
          <Stage />
          <Toolbar />
        </View>
      </View>
      <Toast />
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
