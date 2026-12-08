import { expect, open, test } from "nsh/test";
import { finishScrollCapture, togglePinImage } from "./src/io";
import {
  addImages,
  enterAnnotate,
  exitAnnotate,
  items,
  ocrMode,
  pinnedImages,
  setImagePinned,
} from "./src/state";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAABGSURBVFhHY4iqWPB/IDEDugC98agDRh0w6gCCDjhx5xdFGN08dDzqgFEHjDpg1AGjDhh1wKgDBr8DaI1HHTDqgFEHDLgDALbw8JcIfmQrAAAAAElFTkSuQmCC";

// A window this app would really have (main window: 1280×840, min 940×640). Headless
// apps default to a 390-point phone viewport, where a desktop dock is clipped by design.
const OPEN_OPTIONS = {
  width: 1280,
  height: 840,
  // The native picker and reader need Windows; the real 打开图片 flow is kept, its
  // two device calls answered with one small PNG.
  modules: {
    "nshsnap-native": {
      "Folder.pickFiles": () => JSON.stringify({ ok: true, paths: ["C:\\tmp\\tiny.png"] }),
      "Folder.read": () => JSON.stringify({ ok: true, dataUrl: TINY_PNG }),
    },
    nsh: {
      "Image.getSize": () => ({ width: 32, height: 32 }),
    },
  },
};

function openDesktopApp() {
  return open("./App.tsx", OPEN_OPTIONS);
}

/** Opens one image through 打开图片, so the app itself owns the selected item. */
async function openOneImage(app: Awaited<ReturnType<typeof open>>) {
  await app.press("打开图片");
  expect(app.texts()).toContain("1 张");
}

test("opens on the unified viewer with streamlined top bar, gallery and compact dock", async () => {
  const app = await openDesktopApp();
  const texts = app.texts();
  for (const label of ["nshsnap", "全部", "截图", "文件夹", "全部图片", "标注"]) {
    expect(texts).toContain(label);
  }
  // Low-frequency system setup and permanent tutorial pills are no longer cluttering the main canvas.
  expect(texts).not.toContain("设为默认看图");
  expect(texts).not.toContain("左键框选 OCR（自动复制）· 中键拖动平移 · 滚轮缩放");
  expect(texts).not.toContain("存 txt");
});

test("entering 标注 switches to the graphical icon dock and auto-collapses the gallery", async () => {
  const app = await openDesktopApp();
  await openOneImage(app);
  expect(app.shows("全部图片")).toBe(true);
  await app.press("标注");
  // The gallery auto-collapses out of the canvas...
  expect(app.shows("全部图片")).toBe(false);
  // Graphical dock uses vector icons instead of text pills for presets and tools.
  expect(app.texts()).not.toContain("双向箭头");
  expect(app.texts()).toContain("4px");
  await app.press("完成标注");
  expect(app.shows("全部图片")).toBe(true);
});

test("crop mode activates the crop dock cleanly", async () => {
  const app = await openDesktopApp();
  await openOneImage(app);
  await app.press("裁剪图片");
  expect(app.texts()).toContain("在图片上拖动框选裁剪区域");
  // Nothing is framed yet, so 应用裁剪 must do nothing and keep the crop dock up.
  await app.press("应用裁剪");
  expect(app.texts()).toContain("在图片上拖动框选裁剪区域");
  await app.keyboard.press("escape");
  expect(app.texts()).not.toContain("在图片上拖动框选裁剪区域");
});

test("adding a real image retires bundled samples from the gallery", async () => {
  addImages(
    [{ name: "bundled.jpg", src: TINY_PNG, width: 32, height: 32, source: "sample" }],
    false,
  );
  expect(items().some((entry) => entry.source === "sample")).toBe(true);
  addImages(
    [{ name: "real-photo.png", src: TINY_PNG, width: 32, height: 32, source: "local" }],
    true,
  );
  expect(items().some((entry) => entry.source === "sample")).toBe(false);
  expect(items().some((entry) => entry.name === "real-photo.png")).toBe(true);
});

test("entering annotate clears ocrMode", () => {
  ocrMode.set(true);
  enterAnnotate();
  expect(ocrMode()).toBe(false);
  exitAnnotate();
});

test("pinning a picture stores its path and unpinning clears it", async () => {
  const filePath = "C:\\pins\\pin-test.png";
  addImages(
    [{ name: "pin-test.png", src: TINY_PNG, width: 1, height: 1, source: "local", filePath }],
    false,
  );
  const item = items().find((entry) => entry.filePath === filePath);
  expect(item).toBeTruthy();
  await setImagePinned(item!.id, true, false);
  expect((await pinnedImages()).some((record) => record.path === filePath)).toBe(true);
  await setImagePinned(item!.id, false, false);
  expect((await pinnedImages()).some((record) => record.path === filePath)).toBe(false);
});

test("a pinned capture is recorded as a capture so it restores into 截图", async () => {
  const filePath = "C:\\pins\\shot-test.png";
  addImages(
    [
      {
        name: "shot_test.png",
        src: TINY_PNG,
        width: 1,
        height: 1,
        source: "capture",
      },
    ],
    false,
  );
  const item = items().find(
    (entry) => entry.name === "shot_test.png" && entry.source === "capture",
  );
  expect(item).toBeTruthy();
  await setImagePinned(item!.id, true, false, filePath);
  expect((await pinnedImages()).find((record) => record.path === filePath)).toEqual({
    path: filePath,
    capture: true,
    name: "shot_test.png",
  });
  await setImagePinned(item!.id, false, false, null);
  expect((await pinnedImages()).some((record) => record.path === filePath)).toBe(false);
});

test("pinning a capture copies it to disk and unpinning removes the copy", async () => {
  addImages(
    [
      {
        name: "shot_copy_test.png",
        src: TINY_PNG,
        width: 1,
        height: 1,
        source: "capture",
      },
    ],
    false,
  );
  const item = items().find(
    (entry) => entry.name === "shot_copy_test.png" && entry.source === "capture",
  );
  expect(item).toBeTruthy();

  await togglePinImage(item!.id);
  const pinned = items().find((entry) => entry.id === item!.id)!;
  expect(pinned.pinned).toBe(true);
  expect(pinned.filePath).toBeTruthy();
  expect((await pinnedImages()).find((record) => record.path === pinned.filePath)).toEqual({
    path: pinned.filePath!,
    capture: true,
    name: "shot_copy_test.png",
  });

  await togglePinImage(item!.id);
  const unpinned = items().find((entry) => entry.id === item!.id)!;
  expect(unpinned.pinned).toBe(false);
  expect(unpinned.filePath).toBeUndefined();
  expect((await pinnedImages()).some((record) => record.path === pinned.filePath)).toBe(false);
});

test("a finished long shot says where its copy and file went", async () => {
  const copied = finishScrollCapture(
    { dataUrl: TINY_PNG, width: 1200, height: 3400, frames: 4 },
    "C:\\Pictures\\nshsnap\\long_120000.png",
    { ok: true },
  );
  expect(copied.text).toContain("已拼接 4 帧 · 1200×3400");
  expect(copied.text).toContain("已复制到剪贴板并保存到 C:\\Pictures\\nshsnap\\long_120000.png");
  expect(copied.tone).toBe("success");

  const notCopied = finishScrollCapture(
    { dataUrl: TINY_PNG, width: 800, height: 1600, frames: 2 },
    "C:\\Pictures\\nshsnap\\long_120001.png",
    { ok: false, error: "剪贴板被其他程序占用" },
  );
  expect(notCopied.text).toContain("图片已存入图库并保存到 C:\\Pictures\\nshsnap\\long_120001.png");
  expect(notCopied.text).toContain("复制到剪贴板失败：剪贴板被其他程序占用");
  expect(notCopied.tone).toBe("error");
});
