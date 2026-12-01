import { Clipboard, Image, OffscreenCanvas, Picker } from "nsh";
import * as fs from "fs/promises";
import * as os from "os";
import type { CanvasProps } from "nsh";
import { Ocr, Screen } from "nshsnap-native";
import { paintScene } from "./draw";
import type { GalleryItem, OcrLine, Rect } from "./types";
import { activeItem, addImages, notify, selectItem, setOcr, view } from "./state";

type Ctx2D = Parameters<CanvasProps["draw"]>[0];

const IMAGE_FILTER = { name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] };

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x2000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

async function canvasToBytes(
  width: number,
  height: number,
  paint: (ctx: Ctx2D, size: { width: number; height: number }) => void,
): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建绘制上下文");
  paint(ctx, { width, height });
  const blob = await canvas.convertToBlob({ type: "image/png", scale: 1 });
  return new Uint8Array(await blob.arrayBuffer());
}

/** The image (or one region of it) as PNG bytes, at its own resolution. */
async function renderRegion(item: GalleryItem, roi: Rect | null): Promise<Uint8Array> {
  if (!roi) {
    return canvasToBytes(item.width, item.height, (ctx, size) =>
      paintScene(ctx, size, {
        item: { ...item, rotation: 0 },
        zoom: 1,
        pan: { x: 0, y: 0 },
        annotations: item.annotations,
        draft: null,
        region: null,
        ocrLines: [],
      }),
    );
  }
  const width = Math.max(1, Math.round(roi.width));
  const height = Math.max(1, Math.round(roi.height));
  return canvasToBytes(width, height, (ctx) => {
    ctx.fillStyle = "#131314";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(
      item.src,
      Math.round(roi.x),
      Math.round(roi.y),
      width,
      height,
      0,
      0,
      width,
      height,
    );
  });
}

/** The composited image with its annotations, as a PNG data URL. */
async function renderComposed(item: GalleryItem): Promise<Uint8Array> {
  return canvasToBytes(item.width, item.height, (ctx, size) =>
    paintScene(ctx, size, {
      item: { ...item, rotation: 0 },
      zoom: 1,
      pan: { x: 0, y: 0 },
      annotations: item.annotations,
      draft: null,
      region: null,
      ocrLines: [],
    }),
  );
}

export async function importImages() {
  try {
    const picked = await Picker.pickFiles({ multiple: true, filters: [IMAGE_FILTER] });
    const accepted: { name: string; src: string; width: number; height: number }[] = [];
    for (const file of picked) {
      if (file.status !== "read" || !file.file) continue;
      const bytes = new Uint8Array(await file.file.arrayBuffer());
      const mime = file.type && file.type.startsWith("image/") ? file.type : "image/png";
      const url = `data:${mime};base64,${bytesToBase64(bytes)}`;
      try {
        const size = await Image.getSize(url);
        accepted.push({ name: file.name, src: url, width: size.width, height: size.height });
      } catch {
        // Not an image this platform decodes: skip it, the rest still open.
      }
    }
    if (accepted.length === 0) {
      notify(picked.length === 0 ? "未选择图片" : "选中的文件不是图片", "error");
      return;
    }
    addImages(accepted);
    view.set("viewer");
    notify(`已打开 ${accepted.length} 张图片`, "success");
  } catch (error) {
    notify(error instanceof Error ? error.message : "打开图片失败", "error");
  }
}

/** Captures the screen once, adds it to the gallery and asks for the region. */
export async function captureScreen() {
  notify("正在截取屏幕…", "info");
  try {
    const raw = await Screen.capture();
    const result = JSON.parse(raw) as
      | { ok: true; dataUrl: string; width: number; height: number }
      | { ok: false; error: string };
    if (!result.ok) {
      notify(`截屏失败：${result.error}`, "error");
      return;
    }
    addImages([
      {
        name: `shot_${new Date().toTimeString().slice(0, 8).replace(/:/g, "")}.png`,
        src: result.dataUrl,
        width: result.width,
        height: result.height,
        source: "capture",
      },
    ]);
    view.set("viewer");
    notify("已截屏，拖出选区即可框选 OCR", "success");
  } catch (error) {
    notify(error instanceof Error ? error.message : "截屏失败", "error");
  }
}

/** Runs the bundled offline OCR over the whole image or over `roi`. */
export async function runOcr(item: GalleryItem, roi: Rect | null) {
  const id = item.id;
  setOcr(id, { status: "loading", progress: 0.1, statusText: "准备本地 OCR…", text: "", lines: [], roi });
  try {
    const bytes = await renderRegion(item, roi);
    setOcr(id, { status: "loading", progress: 0.5, statusText: "本地识别中…", text: "", lines: [], roi });
    const raw = await Ocr.recognize(bytesToBase64(bytes));
    const result = JSON.parse(raw) as
      | { ok: true; lines: OcrLine[] }
      | { ok: false; error: string };
    if (!result.ok) {
      setOcr(id, { status: "error", progress: 0, statusText: "", text: "", lines: [], roi, error: result.error });
      notify(`OCR 失败：${result.error}`, "error");
      return;
    }
    const offsetX = roi ? roi.x : 0;
    const offsetY = roi ? roi.y : 0;
    const lines = result.lines.map((line) => ({
      ...line,
      x: line.x + offsetX,
      y: line.y + offsetY,
    }));
    const text = lines.map((line) => line.text).join("\n");
    setOcr(id, {
      status: "ready",
      progress: 1,
      statusText: lines.length > 0 ? `识别 ${lines.length} 行` : "未检测到文字",
      text,
      lines,
      roi,
    });
    notify(lines.length > 0 ? `识别完成：${lines.length} 行` : "选区内未检测到文字", lines.length > 0 ? "success" : "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : "本地 OCR 失败";
    setOcr(id, { status: "error", progress: 0, statusText: "", text: "", lines: [], roi, error: message });
    notify(message, "error");
  }
}

export async function copyOcrText() {
  const item = activeItem();
  if (!item || !item.ocr.text) {
    notify("还没有识别结果", "info");
    return;
  }
  await Clipboard.writeText(item.ocr.text);
  notify("已复制识别文字", "success");
}

function exportDirectory(): string {
  return `${os.homedir()}/Pictures/nshsnap`;
}

function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(
    now.getMinutes(),
  )}${pad(now.getSeconds())}`;
}

export async function savePng() {
  const item = activeItem();
  if (!item) return;
  try {
    const bytes = await renderComposed(item);
    const directory = exportDirectory();
    await fs.mkdir(directory, { recursive: true });
    const base = item.name.replace(/\.[^.]+$/, "");
    const path = `${directory}/${base}_nshsnap_${stamp()}.png`;
    await fs.writeFile(path, bytes);
    notify(`已保存 ${path}`, "success");
  } catch (error) {
    notify(error instanceof Error ? error.message : "保存失败", "error");
  }
}

export async function copyImage() {
  const item = activeItem();
  if (!item) return;
  try {
    const bytes = await renderComposed(item);
    await Clipboard.writeImage(`data:image/png;base64,${bytesToBase64(bytes)}`);
    notify("已复制图像到剪贴板", "success");
  } catch (error) {
    notify(error instanceof Error ? error.message : "复制失败", "error");
  }
}

export async function saveOcrText() {
  const item = activeItem();
  if (!item || !item.ocr.text) {
    notify("还没有识别结果", "info");
    return;
  }
  try {
    const directory = exportDirectory();
    await fs.mkdir(directory, { recursive: true });
    const base = item.name.replace(/\.[^.]+$/, "");
    const path = `${directory}/${base}_ocr_${stamp()}.txt`;
    await fs.writeFile(path, item.ocr.text);
    notify(`已保存 ${path}`, "success");
  } catch (error) {
    notify(error instanceof Error ? error.message : "保存失败", "error");
  }
}

/** Opens the clipboard image, if it holds one. */
export async function pasteImage() {
  try {
    const image = await Clipboard.readImage();
    if (!image) {
      notify("剪贴板里没有图片", "info");
      return;
    }
    addImages([{ name: `paste_${stamp()}.png`, src: image.url, width: image.size.width, height: image.size.height }]);
    view.set("viewer");
    notify("已粘贴剪贴板图片", "success");
  } catch (error) {
    notify(error instanceof Error ? error.message : "粘贴失败", "error");
  }
}

export { selectItem };
