import { expect, open, test } from "nsh/test";
import { finishScrollCapture, togglePinImage } from "./src/io";
import { dotRadiusFor } from "./src/draw";
import { TOOL_PRESETS } from "./src/components/presets";
import {
  clearClipboardHistory,
  clipboardHistory,
  clipboardLabel,
  copyClipboardEntry,
  recordClipboardText,
} from "./src/clipboard";
import {
  activeItem,
  addImages,
  enterAnnotate,
  exitAnnotate,
  filteredItems,
  galleryFilter,
  items,
  ocrMode,
  pinnedImages,
  setImagePinned,
} from "./src/state";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAABGSURBVFhHY4iqWPB/IDEDugC98agDRh0w6gCCDjhx5xdFGN08dDzqgFEHjDpg1AGjDhh1wKgDBr8DaI1HHTDqgFEHDLgDALbw8JcIfmQrAAAAAElFTkSuQmCC";

interface TestFile {
  path: string;
  name: string;
  width: number;
  height: number;
}

const DEFAULT_FILE: TestFile = {
  path: "C:\\tmp\\tiny.png",
  name: "tiny.png",
  width: 32,
  height: 32,
};

// A window this app would really have (main window: 1280×840, min 940×640). Headless
// apps default to a 390-point phone viewport, where a desktop dock is clipped by design.
function openDesktopApp(
  files: TestFile[] = [DEFAULT_FILE],
  clipboard: {
    /** What the system clipboard holds as text (`Clipboard.readText`). */
    text?: string;
    /** What it answers when read (a thrown error stands in for a refusal). */
    readError?: string;
  } = {},
) {
  return open("./App.tsx", {
    width: 1280,
    height: 840,
    // The native picker, scanner and reader need Windows; the real 打开图片 flow is
    // kept, its three device calls answered with these files.
    modules: {
      "nshsnap-native": {
        "Folder.pickFiles": () => JSON.stringify({ ok: true, paths: [files[0]?.path ?? ""] }),
        "Folder.scan": () =>
          JSON.stringify({ ok: true, name: "tmp", path: "C:\\tmp", files }),
        "Folder.read": () => JSON.stringify({ ok: true, dataUrl: TINY_PNG }),
      },
      nsh: {
        "Image.getSize": () => ({ width: 32, height: 32 }),
        "Clipboard.readText": () => {
          if (clipboard.readError) throw new Error(clipboard.readError);
          return clipboard.text ?? "";
        },
      },
    },
  });
}

/** Opens one image through 打开图片, so the app itself owns the selected item. */
async function openOneImage(app: Awaited<ReturnType<typeof open>>) {
  await app.press("打开图片");
  expect(app.texts()).toContain("1 张");
}

test("opens on the unified viewer with streamlined top bar, gallery and compact dock", async () => {
  const app = await openDesktopApp();
  const texts = app.texts();
  for (const label of ["nshsnap", "图片", "截图", "文件夹"]) {
    expect(texts).toContain(label);
  }
  expect(texts).not.toContain("全部");
  // Low-frequency system setup and permanent tutorial pills are no longer cluttering the main canvas.
  expect(texts).not.toContain("设为默认看图");
  expect(texts).not.toContain("左键框选 OCR（自动复制）· 中键拖动平移 · 滚轮缩放");
  expect(texts).not.toContain("存 txt");
});

test("entering 标注 switches to the graphical icon dock and auto-collapses the gallery", async () => {
  const app = await openDesktopApp();
  await openOneImage(app);
  expect(app.shows("打开图片")).toBe(true);
  await app.press("标注");
  // The gallery auto-collapses out of the canvas...
  expect(app.shows("打开图片")).toBe(false);
  // Graphical dock uses vector icons instead of text pills for presets and tools.
  expect(app.texts()).not.toContain("双向箭头");
  expect(app.texts()).toContain("4px");
  await app.press("完成标注");
  expect(app.shows("打开图片")).toBe(true);
});

test("crop mode activates the crop dock cleanly", async () => {
  const app = await openDesktopApp();
  await openOneImage(app);
  await app.press("裁剪图片");
  expect(app.texts()).toContain("在图片上拖动框选裁剪区域");
  // Nothing is framed yet, so 应用裁剪 must do nothing and keep the crop dock up.
  await app.press("应用裁剪");
  expect(app.texts()).toContain("在图片上拖动框选裁剪区域");
  // nsh-omarchy's Toaster hears the first Escape while the "已打开 1 张图片"
  // toast is still showing (it dismisses the newest toast); the second one
  // reaches the app's keymap and cancels crop mode.
  await app.keyboard.press("escape");
  await app.wait(250);
  await app.keyboard.press("escape");
  expect(app.texts()).not.toContain("在图片上拖动框选裁剪区域");
});

test("opening one picture loads its folder and arrows stay inside it", async () => {
  const app = await openDesktopApp([
    { path: "C:\\tmp\\a.png", name: "a.png", width: 32, height: 32 },
    { path: "C:\\tmp\\b.png", name: "b.png", width: 32, height: 32 },
    { path: "C:\\tmp\\c.png", name: "c.png", width: 32, height: 32 },
  ]);
  await app.press("打开图片");
  // Only the file that was opened is listed; its siblings exist for ←/→.
  expect(app.texts()).toContain("1 张");
  expect(app.texts()).toContain("a.png · 32×32");
  expect(app.texts()).not.toContain("b.png");

  await app.press("下一张");
  expect(app.texts()).toContain("b.png · 32×32");
  expect(app.texts()).toContain("1 张");
  await app.press("下一张");
  expect(app.texts()).toContain("c.png · 32×32");
  // The last file is the end of this folder, not the start of the whole gallery.
  await app.press("下一张");
  expect(app.texts()).toContain("c.png · 32×32");
  await app.press("上一张");
  expect(app.texts()).toContain("b.png · 32×32");
});

test("图片 lists neither captures nor imported-folder pictures", () => {
  addImages(
    [{ name: "capture-filter-test.png", src: TINY_PNG, width: 1, height: 1, source: "capture" }],
    false,
  );
  addImages(
    [
      {
        name: "folder-filter-test.png",
        src: TINY_PNG,
        width: 1,
        height: 1,
        source: "local",
        folderPath: "C:\\album",
      },
    ],
    false,
  );
  addImages(
    [{ name: "loose-filter-test.png", src: TINY_PNG, width: 1, height: 1, source: "local" }],
    false,
  );
  galleryFilter.set("all");
  const names = filteredItems().map((entry) => entry.name);
  expect(names).toContain("loose-filter-test.png");
  expect(names).not.toContain("capture-filter-test.png");
  expect(names).not.toContain("folder-filter-test.png");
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

test("剪贴板历史：最新在前、重复项提前、只留 10 条", async () => {
  clearClipboardHistory();
  recordClipboardText("第一条");
  recordClipboardText("第二条");
  expect(clipboardHistory()).toEqual(["第二条", "第一条"]);

  // 再复制一次旧的，它回到最前面，不留副本。
  recordClipboardText("第一条");
  expect(clipboardHistory()).toEqual(["第一条", "第二条"]);

  // 空白不算一条。
  expect(recordClipboardText("   \n ")).toBe(false);
  expect(clipboardHistory()).toEqual(["第一条", "第二条"]);

  for (let index = 0; index < 14; index += 1) recordClipboardText(`第 ${index} 条`);
  expect(clipboardHistory()).toHaveLength(10);
  expect(clipboardHistory()[0]).toBe("第 13 条");
});

test("剪贴板历史：菜单只显示一行，太长就截断", async () => {
  expect(clipboardLabel("\n\n第一行有字\n第二行")).toBe("第一行有字");
  expect(clipboardLabel("  多个   空格  ")).toBe("多个 空格");
  const long = "啊".repeat(40);
  const label = clipboardLabel(long);
  expect(label).toHaveLength(31);
  expect(label.endsWith("…")).toBe(true);
});

test("剪贴板历史：点一条会真的写进剪贴板，并提到最前面", async () => {
  const app = await openDesktopApp();
  await openOneImage(app);

  clearClipboardHistory();
  recordClipboardText("要粘的东西");
  recordClipboardText("后来的");

  const said = await copyClipboardEntry("要粘的东西");
  expect(said.tone).toBe("success");
  expect(said.text).toContain("已复制到剪贴板");
  expect(clipboardHistory()[0]).toBe("要粘的东西");
});

test("圆点预设：小 / 中 / 大对应三档递增半径", () => {
  expect(TOOL_PRESETS.dot?.map((option) => option.id)).toEqual(["small", "medium", "large"]);
  expect(dotRadiusFor("small")).toBeLessThan(dotRadiusFor("medium"));
  expect(dotRadiusFor("medium")).toBeLessThan(dotRadiusFor("large"));
});

test("圆点工具：单击放置圆点，预设可选小 / 中 / 大", async () => {
  const app = await openDesktopApp();
  await openOneImage(app);
  await app.press("标注");
  await app.press("圆点");

  const stamp = async (x: number, y: number) => {
    await app.touch([
      {
        id: 1,
        actions: [
          { type: "down", target: "id:annotate-stage", position: { x, y } },
          { type: "up" },
        ],
      },
    ]);
  };

  await stamp(400, 300);
  expect(app.texts().some((text) => text.includes("1 处标注"))).toBe(true);

  await app.press("小点");
  await stamp(420, 320);
  expect(app.texts().some((text) => text.includes("2 处标注"))).toBe(true);

  await app.press("大点");
  await stamp(440, 340);
  expect(app.texts().some((text) => text.includes("3 处标注"))).toBe(true);
});

test("标注文字：点输入框不会把文字框挪走", async () => {
  const app = await openDesktopApp();
  await openOneImage(app);
  await app.press("标注");
  await app.press("文字");

  // Lay a text box down on the picture.
  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: "id:annotate-stage", position: { x: 400, y: 300 } },
        { type: "up" },
      ],
    },
  ]);
  const placed = app.layout("id:inline-text-editor");
  expect(placed).toBeTruthy();

  // Clicking inside the box is the input's: the stage underneath must not
  // hear it as a new click on the picture and move the box.
  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: "id:inline-text-editor", position: { x: 40, y: 18 } },
        { type: "up" },
      ],
    },
  ]);
  expect(app.layout("id:inline-text-editor")).toEqual(placed);

  // And what is typed goes into that same box.
  await app.type("id:inline-text-editor", "标注一下");
  expect(app.value("id:inline-text-editor")).toBe("标注一下");
});

test("剪贴板历史：清空后菜单回到空状态", async () => {
  clearClipboardHistory();
  recordClipboardText("会没的");
  expect(clipboardHistory()).toHaveLength(1);
  clearClipboardHistory();
  expect(clipboardHistory()).toEqual([]);
});
