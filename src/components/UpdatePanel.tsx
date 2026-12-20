import { Text, View, token } from "nsh";
import { Badge, Button, Panel, Progress } from "nsh-omarchy";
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
    <Panel title="应用更新">
      <View style={{ gap: 8 }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
            {currentVersion() ? `当前版本 v${currentVersion()}` : "开发运行 · 打包版可用"}
          </Text>
          <If
            when={
              state().phase !== "downloading" &&
              state().phase !== "ready" &&
              state().phase !== "installing" &&
              state().phase !== "onquit"
            }
          >
            <Button
              label={
                state().phase === "checking"
                  ? "检查中…"
                  : state().phase === "uptodate"
                    ? "再次检查"
                    : state().phase === "error"
                      ? "重试"
                      : "检查更新"
              }
              size="small"
              disabled={state().phase === "checking"}
              onPress={() => void checkUpdate()}
            />
          </If>
        </View>

        <If when={state().phase === "checking"}>
          <Text class="text-muted-foreground" style={{ fontSize: 11.5 }}>
            正在查询新版本…
          </Text>
        </If>
        <If when={state().phase === "uptodate"}>
          <View style={{ flexDirection: "row" }}>
            <Badge label="已是最新版本" variant="success" size="small" />
          </View>
        </If>
        <If when={state().phase === "error" && Boolean(state().error)}>
          <Text class="text-destructive" style={{ fontSize: 11.5, numberOfLines: 4 }}>
            {`更新失败：${state().error ?? ""}`}
          </Text>
        </If>

        <If when={showUpdate()}>
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text class="text-foreground" style={{ fontSize: 12, fontWeight: 700 }}>
                {`新版本 v${state().update?.version ?? ""}`}
              </Text>
              <Badge label="可更新" variant="primary" size="small" />
            </View>
            <If when={Boolean(state().update?.shell)}>
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                包含运行时与原生外壳更新
              </Text>
            </If>
            <If when={Boolean(state().update?.notes)}>
              <Text
                class="text-muted-foreground"
                style={{ fontSize: 11.5, numberOfLines: 5 }}
              >
                {state().update?.notes ?? ""}
              </Text>
            </If>

            <If when={state().phase === "available"}>
              <View style={{ flexDirection: "row", gap: 6 }}>
                <If
                  when={Boolean(state().update?.canInstall)}
                  else={
                    <Button
                      label="前往下载页"
                      variant="primary"
                      size="small"
                      onPress={() => void openUpdatePage()}
                    />
                  }
                >
                  <Button
                    label="下载更新"
                    variant="primary"
                    size="small"
                    onPress={() => void downloadUpdateForInstall()}
                  />
                </If>
              </View>
            </If>

            <If when={state().phase === "downloading"}>
              <Text class="text-muted-foreground" style={{ fontSize: 11.5 }}>
                {progressText(state().progress)}
              </Text>
              <Progress
                value={Math.round((state().progress ?? 0) * 100)}
                showValue
                label="下载进度"
              />
            </If>

            <If when={state().phase === "ready"}>
              <Badge label="更新已下载并通过校验" variant="success" size="small" />
              <View style={{ flexDirection: "row", gap: 6 }}>
                <Button
                  label="立即重启安装"
                  variant="primary"
                  size="small"
                  onPress={() => void installUpdateNow()}
                />
                <Button
                  label="退出时安装"
                  size="small"
                  onPress={() => void installUpdateOnQuit()}
                />
              </View>
            </If>

            <If when={state().phase === "installing"}>
              <Text class="text-muted-foreground" style={{ fontSize: 11.5 }}>
                正在安装并重启…
              </Text>
            </If>
            <If when={state().phase === "onquit"}>
              <Text style={{ fontSize: 11.5, color: token("success") }}>
                已准备好，退出 nshsnap 后自动安装新版本
              </Text>
            </If>
          </View>
        </If>
      </View>
    </Panel>
  );
}
