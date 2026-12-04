import { expect, open, test } from "nsh/test";
import { togglePinImage } from "./src/io";
import { addImages, items, pinnedImages, setImagePinned } from "./src/state";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAABGSURBVFhHY4iqWPB/IDEDugC98agDRh0w6gCCDjhx5xdFGN08dDzqgFEHjDpg1AGjDhh1wKgDBr8DaI1HHTDqgFEHDLgDALbw8JcIfmQrAAAAAElFTkSuQmCC";

test("opens on the viewer with the gallery and floating viewer dock", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("nshsnap");
  expect(app.texts()).toContain("打开图片");
  expect(app.texts()).toContain("导入文件夹");
  expect(app.texts()).toContain("图片");
  expect(app.texts()).toContain("文件夹");
  expect(app.texts()).toContain("图库 · 单张图片");
  expect(app.texts()).toContain("框选 OCR");
  expect(app.texts()).toContain("保存 PNG");
  expect(app.texts()).not.toContain("存 txt");
});

test("the mode tabs switch the dock between 看图 and 标注", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("左键框选 OCR（自动复制）· 中键拖动平移 · 滚轮缩放");
  await app.press("标注");
  expect(app.texts()).toContain("左键拖动标注 · 中键拖动平移 · 滚轮缩放");
  expect(app.texts()).toContain("箭头");
});

test("region OCR stays active inside 看图 mode", async () => {
  const app = await open("./App.tsx");
  await app.press("框选 OCR");
  expect(app.texts()).toContain("左键框选 OCR（自动复制）· 中键拖动平移 · 滚轮缩放");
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
