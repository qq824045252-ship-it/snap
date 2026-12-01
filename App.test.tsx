import { expect, open, test } from "nsh/test";

test("opens on the viewer with the gallery and floating viewer dock", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("nshsnap");
  expect(app.texts()).toContain("打开图片");
  expect(app.texts()).toContain("图库");
  expect(app.texts()).toContain("框选 OCR");
  expect(app.texts()).toContain("保存 PNG");
  expect(app.texts()).not.toContain("存 txt");
});

test("the mode tabs switch the dock between 看图 and 标注", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("拖动画布平移 · 滚轮缩放");
  await app.press("标注");
  expect(app.texts()).toContain("在图上拖动即可标注");
  expect(app.texts()).toContain("箭头");
});

test("region OCR works directly inside 看图 mode", async () => {
  const app = await open("./App.tsx");
  await app.press("框选 OCR");
  expect(app.texts()).toContain("拖出选区即运行本地 OCR（自动复制）");
});
