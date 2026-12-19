import { Text, View } from "nsh";
import { Chip } from "./Chip";
import {
  checkUpdate,
  currentVersion,
  downloadUpdateForInstall,
  installUpdateNow,
  installUpdateOnQuit,
  openUpdatePage,
  updateState,
} from "../update";

function progressText(progress: number | null): string {
  if (progress === null) return "正在下载更新…";
  const percent = Math.round(Math.min(1, Math.max(0, progress)) * 100);
  return `正在下载更新… ${percent}%`;
}

/** 设置面板里的「应用更新」一节：检查、下载、重启安装或退出时安装。 */
export function UpdatePanel() {
  const state = () => updateState();
  const showUpdate = () => {
    const s = state();
    return (
      s.update !== null &&
      (s.phase === "available" ||
        s.phase === "downloading" ||
        s.phase === "ready" ||
        s.phase === "installing" ||
        s.phase === "onquit")
    );
  };

  return (
    <View
      style={{
        gap: 8,
        paddingTop: 8,
        borderTopWidth: 1,
        borderTopColor: "rgba(255,255,255,0.08)",
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 12.5, fontWeight: 600, color: "#E3E3E3" }}>应用更新</Text>
          <Text style={{ fontSize: 11, color: "#8E918F" }}>
            {currentVersion() ? `当前版本 v${currentVersion()}` : "开发运行 · 打包版可用"}
          </Text>
        </View>
        <If
          when={
            state().phase !== "downloading" &&
            state().phase !== "ready" &&
            state().phase !== "installing" &&
            state().phase !== "onquit"
          }
        >
          <Chip
            label={
              state().phase === "checking"
                ? "检查中…"
                : state().phase === "uptodate"
                  ? "再次检查"
                  : state().phase === "error"
                    ? "重试"
                    : "检查更新"
            }
            tone="subtle"
            disabled={state().phase === "checking"}
            onPress={() => void checkUpdate()}
          />
        </If>
      </View>

      <If when={state().phase === "checking"}>
        <Text style={{ fontSize: 11.5, color: "#8E918F" }}>正在查询新版本…</Text>
      </If>
      <If when={state().phase === "uptodate"}>
        <Text style={{ fontSize: 11.5, color: "#81C995" }}>已是最新版本</Text>
      </If>
      <If when={state().phase === "error" && Boolean(state().error)}>
        <Text style={{ fontSize: 11.5, color: "#F28B82", numberOfLines: 4 }}>
          {`更新失败：${state().error ?? ""}`}
        </Text>
      </If>

      <If when={showUpdate()}>
        <View
          style={{
            gap: 6,
            padding: 10,
            borderRadius: 10,
            backgroundColor: "rgba(168,199,250,0.08)",
            borderWidth: 1,
            borderColor: "rgba(168,199,250,0.25)",
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: 700, color: "#A8C7FA" }}>
            {`新版本 v${state().update?.version ?? ""}`}
          </Text>
          <If when={Boolean(state().update?.shell)}>
            <Text style={{ fontSize: 11, color: "#8E918F" }}>包含运行时与原生外壳更新</Text>
          </If>
          <If when={Boolean(state().update?.notes)}>
            <Text style={{ fontSize: 11.5, color: "#C4C7C5", numberOfLines: 5 }}>
              {state().update?.notes ?? ""}
            </Text>
          </If>

          <If when={state().phase === "available"}>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <If
                when={Boolean(state().update?.canInstall)}
                else={
                  <Chip
                    label="前往下载页"
                    tone="primary"
                    onPress={() => void openUpdatePage()}
                  />
                }
              >
                <Chip
                  label="下载更新"
                  tone="primary"
                  onPress={() => void downloadUpdateForInstall()}
                />
              </If>
            </View>
          </If>

          <If when={state().phase === "downloading"}>
            <Text style={{ fontSize: 11.5, color: "#C4C7C5" }}>
              {progressText(state().progress)}
            </Text>
          </If>

          <If when={state().phase === "ready"}>
            <Text style={{ fontSize: 11.5, color: "#81C995" }}>更新已下载并通过校验</Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Chip
                label="立即重启安装"
                tone="primary"
                onPress={() => void installUpdateNow()}
              />
              <Chip
                label="退出时安装"
                tone="subtle"
                onPress={() => void installUpdateOnQuit()}
              />
            </View>
          </If>

          <If when={state().phase === "installing"}>
            <Text style={{ fontSize: 11.5, color: "#C4C7C5" }}>正在安装并重启…</Text>
          </If>
          <If when={state().phase === "onquit"}>
            <Text style={{ fontSize: 11.5, color: "#81C995" }}>
              已准备好，退出 nshsnap 后自动安装新版本
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}
