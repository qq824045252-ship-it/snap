import { expect, open, test } from "nsh/test";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAABGSURBVFhHY4iqWPB/IDEDugC98agDRh0w6gCCDjhx5xdFGN08dDzqgFEHjDpg1AGjDhh1wKgDBr8DaI1HHTDqgFEHDLgDALbw8JcIfmQrAAAAAElFTkSuQmCC";

interface UpdaterMocks {
  version?: string | null;
  checkForUpdate?: () => unknown;
  downloadUpdate?: (onProgress?: (progress: { received: number; total?: number | null }) => void) => unknown;
  installAndRestart?: () => unknown;
  installOnQuit?: () => unknown;
}

/** Opens the app with `nsh/updater` answered by the test instead of a real release feed. */
function openWithUpdater(mocks: UpdaterMocks = {}) {
  return open("./App.tsx", {
    width: 1280,
    height: 840,
    modules: {
      "nshsnap-native": {
        "Folder.pickFiles": () => JSON.stringify({ ok: true, paths: [] }),
      },
      nsh: {
        "Image.getSize": () => ({ width: 32, height: 32 }),
      },
      "nsh/updater": {
        shellInfo: () => ({
          version: "version" in mocks ? mocks.version : "0.3.2",
          build: 6,
          nshVersion: "0.10.0",
          packages: false,
        }),
        checkForUpdate: mocks.checkForUpdate ?? (() => null),
        downloadUpdate: mocks.downloadUpdate ?? (() => undefined),
        installAndRestart: mocks.installAndRestart ?? (() => undefined),
        installOnQuit: mocks.installOnQuit ?? (() => undefined),
      },
    },
  });
}

test("设置面板：显示当前版本，检查后提示已是最新版本", async () => {
  const app = await openWithUpdater({ checkForUpdate: () => null });
  await app.press("设置");
  expect(app.texts()).toContain("应用更新");
  expect(app.texts()).toContain("当前版本 v0.3.2");

  await app.press("检查更新");
  expect(app.texts()).toContain("已是最新版本");
  expect(app.texts()).toContain("再次检查");
});

test("设置面板：发现新版本 → 下载进度 → 立即重启安装", async () => {
  const app = await openWithUpdater({
    checkForUpdate: () => ({
      version: "0.4.0",
      notes: "修复截图边缘问题",
      url: "https://github.com/qq824045252-ship-it/snap/releases/download/v0.4.0/nshsnap-0.4.0-windows-x86_64.zip",
      canInstall: true,
      shell: false,
    }),
    downloadUpdate: (onProgress) => {
      onProgress?.({ received: 50, total: 100 });
    },
  });
  await app.press("设置");
  await app.press("检查更新");
  expect(app.texts()).toContain("新版本 v0.4.0");
  expect(app.texts()).toContain("修复截图边缘问题");

  await app.press("下载更新");
  expect(app.texts()).toContain("更新已下载并通过校验");
  expect(app.texts()).toContain("立即重启安装");
  expect(app.texts()).toContain("退出时安装");

  await app.press("立即重启安装");
  expect(app.texts()).toContain("正在安装并重启…");
});

test("设置面板：不能就地安装时提供下载页入口", async () => {
  const app = await openWithUpdater({
    checkForUpdate: () => ({
      version: "0.4.0",
      notes: null,
      url: "https://example.com/nshsnap",
      canInstall: false,
      shell: false,
    }),
  });
  await app.press("设置");
  await app.press("检查更新");
  expect(app.texts()).toContain("前往下载页");
  expect(app.shows("下载更新")).toBe(false);
});

test("设置面板：检查失败时显示原因并提供重试", async () => {
  const app = await openWithUpdater({
    checkForUpdate: () => {
      throw new Error("manifest 404");
    },
  });
  await app.press("设置");
  await app.press("检查更新");
  expect(app.texts()).toContain("更新失败：manifest 404");
  expect(app.texts()).toContain("重试");
});

test("设置面板：退出时安装后提示退出生效", async () => {
  const app = await openWithUpdater({
    checkForUpdate: () => ({
      version: "0.4.0",
      notes: null,
      url: "https://example.com/nshsnap-0.4.0.zip",
      canInstall: true,
      shell: false,
    }),
  });
  await app.press("设置");
  await app.press("检查更新");
  await app.press("下载更新");
  await app.press("退出时安装");
  expect(app.texts()).toContain("已准备好，退出 nshsnap 后自动安装新版本");
});
