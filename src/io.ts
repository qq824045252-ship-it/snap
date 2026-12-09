import { Clipboard, Image, OffscreenCanvas, Storage } from "nsh";
import { GlobalShortcut, Window } from "nsh/desktop";
import * as fs from "fs/promises";
import * as os from "os";
import process from "process";
import type { CanvasProps } from "nsh";
import { ClipboardImage, Folder, Ocr, Screen, Shell } from "nshsnap-native";
import { paintScene } from "./draw";
import { cropCapture } from "./region";
import type { Annotation, DetectedWindow, GalleryItem, ImportedImage, OcrLine, Rect } from "./types";
import {
  activeFolderPath,
  activeItem,
  addImages,
  browseFolderPath,
  captureSession,
  cropRect,
  deleteItem,
  folders,
  galleryFilter,
  imageDefault,
  items,
  markOpenedDirectly,
  notify,
  ocrMode,
  pinnedImages,
  removeFolderState,
  replaceActiveCropped,
  replaceFolderImages,
  requestScrollShotStop,
  scrollShotActive,
  selectItem,
  setFolderPinned,
  setImagePinned,
  setOcr,
  view,
} from "./state";

type Ctx2D = Parameters<CanvasProps["draw"]>[0];

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "bmp", "gif"];
const PINNED_FOLDERS_KEY = "nshsnap.pinnedFolders.v1";

/** Whether a path names an image this app opens. */
export function isImagePath(path: string): boolean {
  const clean = path.split(/[?#]/)[0] ?? path;
  const extension = clean.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTENSIONS.includes(extension);
}

/** A path key that compares equal for `C:\A.png` and `c:/a.png`. */
function pathKey(path: string): string {
  return path.replace(/\//g, "\\").toLowerCase();
}

/** The folder a file lives in, in the same spelling the path came in. */
function folderOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return cut > 0 ? path.slice(0, cut) : path;
}

/**
 * The image files a launch's arguments name: absolute ones as they are, relative
 * ones resolved against `cwd`. Windows hands a double-clicked file to the app as
 * a quoted argument to the command its ProgID registers.
 */
export function imagePathsFromArgs(args: string[], cwd: string): string[] {
  const found: string[] = [];
  for (const raw of args) {
    if (!raw || raw.startsWith("-")) continue;
    let path = raw.replace(/^"(.*)"$/, "$1");
    if (!/^[A-Za-z]:[\\/]/.test(path) && !path.startsWith("\\\\")) {
      if (!cwd) continue;
      path = `${cwd.replace(/[\\/]+$/, "")}\\${path}`;
    }
    if (isImagePath(path)) found.push(path);
  }
  return found;
}

export function bytesToBase64(bytes: Uint8Array): string {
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

/** Clamp a region rect to valid image pixel bounds. */
export function clampRect(rect: Rect, width: number, height: number): Rect {
  const x = Math.max(0, Math.min(width - 1, Math.floor(rect.x)));
  const y = Math.max(0, Math.min(height - 1, Math.floor(rect.y)));
  const right = Math.max(x + 1, Math.min(width, Math.ceil(rect.x + rect.width)));
  const bottom = Math.max(y + 1, Math.min(height, Math.ceil(rect.y + rect.height)));
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Windows OCR reads reliably from roughly 24px glyph height and struggles on small
 * crops, so a selection is upscaled before recognition instead of being sent at its
 * native size. A full screenshot is already large enough and stays at 1x; any crop
 * gets at least 2x, and a short one (a single line, a small label) up to 4x. The
 * scale is capped so the result never exceeds the engine's accepted dimensions.
 */
const OCR_MIN_SIDE = 96;
const OCR_MAX_SIDE = 4096;

function ocrScale(width: number, height: number): number {
  const shortSide = Math.min(width, height);
  const longSide = Math.max(width, height);
  let scale = 2;
  if (shortSide < OCR_MIN_SIDE) {
    scale = Math.max(2, Math.min(4, OCR_MIN_SIDE / Math.max(1, shortSide)));
  }
  if (shortSide >= 900 && longSide >= 1600) scale = 1;
  return Math.max(1, Math.min(4, scale, OCR_MAX_SIDE / Math.max(1, longSide)));
}

/**
 * The clean image (or one clamped region of it) without annotations, upscaled for OCR.
 * `scale` maps recognised pixels back: `imageX = (ocrX - pad) / scale + area.x`.
 */
async function renderRegion(
  src: GalleryItem["src"],
  width: number,
  height: number,
  roi: Rect | null,
): Promise<{ bytes: Uint8Array; effectiveRoi: Rect | null; scale: number; pad: number }> {
  const area = roi
    ? clampRect(roi, width, height)
    : { x: 0, y: 0, width, height };
  const scale = ocrScale(area.width, area.height);
  // A small margin keeps text that touches the crop edge from being clipped away.
  const pad = Math.max(6, Math.round(8 * scale));
  const contentWidth = Math.max(1, Math.round(area.width * scale));
  const contentHeight = Math.max(1, Math.round(area.height * scale));
  const outWidth = Math.min(OCR_MAX_SIDE, contentWidth + pad * 2);
  const outHeight = Math.min(OCR_MAX_SIDE, contentHeight + pad * 2);
  const bytes = await canvasToBytes(outWidth, outHeight, (ctx) => {
    ctx.fillStyle = "#131314";
    ctx.fillRect(0, 0, outWidth, outHeight);
    ctx.drawImage(
      src,
      area.x,
      area.y,
      area.width,
      area.height,
      pad,
      pad,
      contentWidth,
      contentHeight,
    );
  });
  return { bytes, effectiveRoi: roi ? area : null, scale, pad };
}

/**
 * Recognised lines of one picture region, in the picture's own pixels, with the
 * crop offset and the OCR upscale already undone. `onStage` hears progress.
 */
export async function recognizeImageRegion(
  src: GalleryItem["src"],
  width: number,
  height: number,
  roi: Rect | null,
  onStage?: (statusText: string, progress: number) => void,
): Promise<{ lines: OcrLine[]; roi: Rect | null }> {
  onStage?.("准备本地 OCR…", 0.1);
  const { bytes, effectiveRoi, scale, pad } = await renderRegion(src, width, height, roi);
  onStage?.("本地识别中…", 0.5);
  const raw = await Ocr.recognize(bytesToBase64(bytes));
  const result = JSON.parse(raw) as
    | { ok: true; lines: OcrLine[] }
    | { ok: false; error: string };
  if (!result.ok) throw new Error(result.error);
  const offsetX = effectiveRoi ? effectiveRoi.x : 0;
  const offsetY = effectiveRoi ? effectiveRoi.y : 0;
  // Recognised coordinates are in the upscaled, padded image: undo both.
  const lines = result.lines.map((line) => ({
    ...line,
    x: (line.x - pad) / scale + offsetX,
    y: (line.y - pad) / scale + offsetY,
    width: line.width / scale,
    height: line.height / scale,
  }));
  return { lines, roi: effectiveRoi };
}

/** The composited image with its annotations and rotation applied, as PNG bytes. */
async function renderComposed(item: GalleryItem): Promise<Uint8Array> {
  const swapped = item.rotation % 180 !== 0;
  const outWidth = swapped ? item.height : item.width;
  const outHeight = swapped ? item.width : item.height;
  return canvasToBytes(outWidth, outHeight, (ctx, size) =>
    paintScene(ctx, size, {
      item,
      zoom: 1,
      pan: { x: 0, y: 0 },
      annotations: item.annotations,
      draft: null,
      region: null,
      ocrLines: [],
      includeImage: true,
    }),
  );
}

interface ReadImage {
  name: string;
  src: string;
  width: number;
  height: number;
  filePath: string;
}

/** Paths a call is already reading, so two reports of one open cannot duplicate. */
const openingPaths = new Set<string>();

/** Reads one image file through the native module (no fs capability needed). */
async function readImageFile(path: string): Promise<ReadImage | null> {
  const raw = await Folder.read(path);
  const parsed = JSON.parse(raw) as
    | { ok: true; dataUrl: string }
    | { ok: false; error: string };
  if (!parsed.ok) {
    console.warn(`read image failed (${path}): ${parsed.error}`);
    return null;
  }
  const size = await Image.getSize(parsed.dataUrl);
  return {
    name: path.split(/[\\/]/).pop() || path,
    src: parsed.dataUrl,
    width: size.width,
    height: size.height,
    filePath: path,
  };
}

/**
 * Opens image files by their paths: the ones already in the gallery are only
 * selected, the rest are read from disk. This is what a double-click, an Open
 * With or a second launch hands the app, so it shows the window and switches to
 * the 图片 tab.
 */
export async function openImagePaths(paths: string[]): Promise<number> {
  const wanted: string[] = [];
  const claimed = new Set<string>();
  let busy = false;
  for (const path of paths) {
    if (!path || !isImagePath(path)) continue;
    const key = pathKey(path);
    if (claimed.has(key)) continue;
    // openFiles and secondInstance can both report one double-click; only one
    // call reads the file, the other returns without a second copy.
    if (openingPaths.has(key)) {
      busy = true;
      continue;
    }
    openingPaths.add(key);
    claimed.add(key);
    wanted.push(path);
  }
  if (wanted.length === 0) {
    if (!busy) notify("没有可打开的图片", "error");
    return 0;
  }

  try {
    // A file opened by double-click brings its folder with it: every picture
    // next to it joins the gallery, and ←/→ then walk only that folder.
    const dirs = new Map<string, string>();
    for (const path of wanted) {
      const dir = folderOf(path);
      if (!dirs.has(pathKey(dir))) dirs.set(pathKey(dir), dir);
    }
    for (const [key, dir] of dirs) {
      const covered = items().some(
        (item) =>
          (item.openFolderPath && pathKey(item.openFolderPath) === key) ||
          (item.folderPath && pathKey(item.folderPath) === key),
      );
      if (covered) continue;
      const direct = new Set(
        wanted.filter((path) => pathKey(folderOf(path)) === key).map((path) => pathKey(path)),
      );
      await loadOpenFolder(dir, direct);
    }

    // A scan can miss the file that was opened (a folder it cannot list, a new
    // file): read it directly so the one picture still opens.
    for (const path of wanted) {
      if (items().some((item) => item.filePath && pathKey(item.filePath) === pathKey(path))) {
        continue;
      }
      try {
        const read = await readImageFile(path);
        if (read) {
          addImages(
            [{ ...read, source: "local", openFolderPath: folderOf(path) }],
            false,
          );
        }
      } catch {
        // Counted as unreadable below.
      }
    }

    const target = items().find((item) =>
      wanted.some((path) => item.filePath && pathKey(item.filePath) === pathKey(path)),
    );
    if (!target) {
      notify("图片打不开：格式不支持或文件已不存在", "error");
      return 0;
    }

    selectItem(target.id);
    if (target.folderPath) {
      // A file 文件夹 already imported: show it where its folder lives.
      activeFolderPath.set(target.folderPath);
      galleryFilter.set("folders");
    } else {
      markOpenedDirectly(target.id);
      browseFolderPath.set(target.openFolderPath ?? folderOf(wanted[0] ?? ""));
      galleryFilter.set("all");
    }
    view.set("viewer");
    ocrMode.set(false);
    showMainWindow();

    const present = wanted.filter((path) =>
      items().some((item) => item.filePath && pathKey(item.filePath) === pathKey(path)),
    ).length;
    const missing = wanted.length - present;
    notify(
      missing > 0 ? `已打开 ${present} 张，另有 ${missing} 张读不了` : `已打开 ${present} 张图片`,
      missing > 0 ? "info" : "success",
    );
    return present;
  } finally {
    for (const key of claimed) openingPaths.delete(key);
  }
}

/** The picker half of 打开图片: paths first, so each picture stays pinnable. */
export async function importImages() {
  try {
    const raw = await Folder.pickFiles();
    const parsed = JSON.parse(raw) as
      | { ok: true; paths: string[] }
      | { ok: false; error: string };
    if (!parsed.ok) throw new Error(parsed.error);
    if (parsed.paths.length === 0) return;
    await openImagePaths(parsed.paths);
  } catch (error) {
    notify(error instanceof Error ? error.message : "打开图片失败", "error");
  }
}

async function savePinnedFolders() {
  const pinnedPaths = folders()
    .filter((entry) => entry.pinned)
    .map((entry) => entry.path);
  try {
    await Storage.setItem(PINNED_FOLDERS_KEY, JSON.stringify(pinnedPaths));
  } catch {
    // Best-effort persistence.
  }
}

async function loadFolder(
  dirPath: string,
  options: { pinned: boolean; selectFirst: boolean; silent?: boolean },
): Promise<number> {
  const raw = await Folder.scan(dirPath);
  const parsed = JSON.parse(raw) as
    | {
        ok: true;
        name: string;
        path: string;
        files: { path: string; name: string; width: number; height: number }[];
      }
    | { ok: false; error: string };

  if (!parsed.ok) {
    if (!options.silent) notify(`导入文件夹失败：${parsed.error}`, "error");
    return 0;
  }

  const loaded: ImportedImage[] = [];
  for (const file of parsed.files) {
    try {
      const imgRaw = await Folder.read(file.path);
      const imgResult = JSON.parse(imgRaw) as
        | { ok: true; dataUrl: string }
        | { ok: false; error: string };
      if (!imgResult.ok) continue;
      loaded.push({
        name: file.name,
        src: imgResult.dataUrl,
        width: file.width,
        height: file.height,
        source: "local",
        folderPath: parsed.path,
        filePath: file.path,
      });
    } catch {
      // Skip unreadable file.
    }
  }

  if (loaded.length === 0) {
    if (!options.silent) notify("该文件夹内未找到支持的图片", "info");
    return 0;
  }

  replaceFolderImages(
    {
      path: parsed.path,
      name: parsed.name,
      pinned: options.pinned,
      count: loaded.length,
    },
    loaded,
    options.selectFirst,
  );
  return loaded.length;
}

/**
 * Loads the folder a double-click opened. Only the file the user opened (or
 * picked) is listed in 图片; every sibling is kept for ←/→ and stays hidden
 * from the tabs, which is why these pictures carry `openFolderPath` instead of
 * the `folderPath` an explicit 文件夹 import uses.
 */
async function loadOpenFolder(dirPath: string, direct: Set<string>): Promise<void> {
  let parsed:
    | {
        ok: true;
        name: string;
        path: string;
        files: { path: string; name: string; width: number; height: number }[];
      }
    | { ok: false; error: string };
  try {
    parsed = JSON.parse(await Folder.scan(dirPath)) as typeof parsed;
  } catch {
    return;
  }
  if (!parsed.ok) return;

  const known = new Set(
    items()
      .filter((item) => item.filePath)
      .map((item) => pathKey(item.filePath!)),
  );
  const loaded: ImportedImage[] = [];
  for (const file of parsed.files) {
    const key = pathKey(file.path);
    if (known.has(key)) continue;
    try {
      const imgResult = JSON.parse(await Folder.read(file.path)) as
        | { ok: true; dataUrl: string }
        | { ok: false; error: string };
      if (!imgResult.ok) continue;
      loaded.push({
        name: file.name,
        src: imgResult.dataUrl,
        width: file.width,
        height: file.height,
        source: "local",
        openFolderPath: parsed.path,
        autoLoaded: !direct.has(key),
        filePath: file.path,
      });
    } catch {
      // Skip unreadable file; the opened one is read again below if needed.
    }
  }
  if (loaded.length > 0) addImages(loaded, false);
}

/** One-off folder import; auto-switches to 文件夹 tab and selects the newly imported folder. */
export async function importFolder() {
  try {
    const raw = await Folder.pick();
    const picked = JSON.parse(raw) as { ok: true; path: string | null };
    if (!picked.path) return;

    notify("正在导入文件夹…", "info");
    const count = await loadFolder(picked.path, { pinned: false, selectFirst: true });
    if (count > 0) {
      galleryFilter.set("folders");
      view.set("viewer");
      ocrMode.set(false);
      notify(`已导入 ${count} 张图片，可在左侧点击「钉住」保持`, "success");
    }
  } catch (error) {
    notify(error instanceof Error ? error.message : "导入文件夹失败", "error");
  }
}

export async function togglePinFolder(path: string) {
  const target = folders().find((entry) => entry.path === path);
  if (!target) return;
  const nextPinned = !target.pinned;
  setFolderPinned(path, nextPinned);
  await savePinnedFolders();
  notify(
    nextPinned ? `已钉住「${target.name}」，下次启动自动加载` : `已取消钉住「${target.name}」`,
    "info",
  );
}

export async function removeFolder(path: string) {
  const target = folders().find((entry) => entry.path === path);
  removeFolderState(path);
  await savePinnedFolders();
  if (target) notify(`已移除文件夹「${target.name}」`, "info");
}

let restoredPinned = false;

export async function restorePinnedFolders() {
  if (restoredPinned) return;
  restoredPinned = true;
  try {
    const raw = await Storage.getItem(PINNED_FOLDERS_KEY);
    if (!raw) return;
    const paths = JSON.parse(raw) as unknown;
    if (!Array.isArray(paths)) return;
    for (const entry of paths) {
      if (typeof entry !== "string" || !entry) continue;
      await loadFolder(entry, { pinned: true, selectFirst: false, silent: true });
    }
  } catch {
    // Ignore corrupt storage or headless environments without folder access.
  }
}

let restoredPinnedImages = false;

/**
 * Reads back the loose pictures the user pinned: image files as they are, and
 * captures from the copies kept in the app's data directory. A picture a
 * pinned folder brought in is left to the folder.
 */
export async function restorePinnedImages() {
  if (restoredPinnedImages) return;
  restoredPinnedImages = true;
  try {
    const records = await pinnedImages();
    if (records.length === 0) return;

    const byPath = new Map<string, GalleryItem>();
    for (const item of items()) {
      if (item.filePath) byPath.set(pathKey(item.filePath), item);
    }

    const accepted: ImportedImage[] = [];
    const missing: string[] = [];
    for (const record of records) {
      const existing = byPath.get(pathKey(record.path));
      if (existing) {
        if (!existing.folderPath && !existing.pinned) {
          void setImagePinned(existing.id, true, false);
        }
        continue;
      }
      try {
        const read = await readImageFile(record.path);
        if (!read) {
          missing.push(record.path);
          continue;
        }
        accepted.push({
          ...read,
          name: record.name ?? read.name,
          source: record.capture ? "capture" : "local",
          pinned: true,
        });
      } catch (error) {
        console.warn(`pinned image read failed: ${record.path}`, error);
        missing.push(record.path);
      }
    }
    if (accepted.length > 0) addImages(accepted, false);
    if (missing.length > 0) {
      console.warn(`pinned images unavailable: ${missing.join(", ")}`);
    }
  } catch (error) {
    console.warn("restore pinned images failed", error);
  }
}

/** Restores folders first, so a pinned file inside one is not read twice. */
export async function restorePinned() {
  await restorePinnedFolders();
  await restorePinnedImages();
}

/** Where a pinned capture's copy lives: the app's own data directory. */
function pinnedDirectory(): string {
  const dataDir = process.dataDir;
  if (dataDir) return `${dataDir}/pinned`;
  return `${os.homedir()}/Pictures/nshsnap/pinned`;
}

function dataUrlBytes(dataUrl: string): Uint8Array {
  const payload = dataUrl.split("base64,")[1] ?? "";
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** Copies a capture's pixels into the app's data directory and returns the path. */
async function savePinnedCapture(item: GalleryItem): Promise<string> {
  if (typeof item.src !== "string" || !item.src.startsWith("data:")) {
    throw new Error("这张截图没有可保存的图像数据");
  }
  const directory = pinnedDirectory();
  await fs.mkdir(directory, { recursive: true });
  const path = `${directory}/pin_${stamp()}_${item.id}.png`;
  await fs.writeFile(path, dataUrlBytes(item.src));
  return path;
}

/** Removes a pinned capture's copy, but only from the app's own pinned folder. */
async function removePinnedFile(path: string) {
  const directory = pinnedDirectory().replace(/\\/g, "/").toLowerCase();
  const target = path.replace(/\\/g, "/").toLowerCase();
  if (!target.startsWith(`${directory}/`)) return;
  try {
    await fs.unlink(path);
  } catch {
    // Already gone.
  }
}

/** Deletes a gallery picture, and a pinned capture's file with it. */
export async function deleteGalleryItem(id: string) {
  const item = items().find((entry) => entry.id === id);
  if (item?.source === "capture" && item.filePath) {
    await removePinnedFile(item.filePath);
  }
  deleteItem(id);
}

/**
 * Pins or unpins one loose picture: a file-backed image keeps its path, a
 * capture gets a PNG copied into the app's data directory first (and its copy
 * removed again when unpinned). Folder pictures follow their folder's pin.
 */
export async function togglePinImage(id: string) {
  const item = items().find((entry) => entry.id === id);
  if (!item) return;
  if (item.pinned) {
    await setImagePinned(id, false, true, item.source === "capture" ? null : undefined);
    if (item.source === "capture" && item.filePath) await removePinnedFile(item.filePath);
    return;
  }
  if (item.folderPath || item.source === "sample") return;
  let filePath = item.filePath;
  if (!filePath) {
    if (item.source !== "capture") return;
    try {
      filePath = await savePinnedCapture(item);
    } catch (error) {
      notify(error instanceof Error ? error.message : "保存截图失败", "error");
      return;
    }
  }
  await setImagePinned(id, true, true, filePath);
}

export function showMainWindow() {
  const mainWin = Window.get("main");
  if (mainWin) {
    mainWin.show();
    mainWin.focus();
  }
}

export function hideMainWindow() {
  Window.get("main")?.hide();
}

let mainWasVisibleBeforeCapture = false;
let captureInFlight = false;

/**
 * Hides the main window if it is showing, captures desktop + visible window
 * rects, and opens the fullscreen selector. A capture started from the tray's
 * hotkey with the window already hidden leaves it hidden until it finishes.
 */
export async function captureScreen() {
  if (captureInFlight || captureSession()) return;
  captureInFlight = true;
  try {
    const mainWin = Window.get("main");
    const state = mainWin?.state();
    mainWasVisibleBeforeCapture = Boolean(state && state.visible && !state.minimized);
    if (mainWasVisibleBeforeCapture) {
      mainWin?.hide();
      await new Promise((resolve) => setTimeout(resolve, 160));
    }

    const raw = await Screen.capture();
    const result = JSON.parse(raw) as
      | { ok: true; id: number; width: number; height: number; windows?: DetectedWindow[] }
      | { ok: false; error: string };
    if (!result.ok) {
      if (mainWasVisibleBeforeCapture) showMainWindow();
      notify(`截屏失败：${result.error}`, "error");
      return;
    }
    captureSession.set({
      id: result.id,
      width: result.width,
      height: result.height,
      windows: result.windows ?? [],
    });
  } catch (error) {
    if (mainWasVisibleBeforeCapture) showMainWindow();
    notify(error instanceof Error ? error.message : "截屏失败", "error");
  } finally {
    captureInFlight = false;
  }
}

export function cancelCapture() {
  captureSession.set(null);
  // The frame is the overlay's only while it is up: free it here, not when the
  // next capture happens to replace it.
  void Screen.release();
  // Esc in the hidden-in-the-tray state cancels the shot without pulling the
  // main window over whatever the user is doing.
  if (mainWasVisibleBeforeCapture) showMainWindow();
}

let captureShortcutRegistered: string | null = null;

/**
 * The keystrokes tried for the global screenshot hotkey, in order: Alt+A
 * unless another app holds it, then Ctrl+Shift+X.
 */
const CAPTURE_SHORTCUTS = [
  { shortcut: "alt+a", label: "Alt+A" },
  { shortcut: "mod+shift+x", label: "Ctrl+Shift+X" },
] as const;

/**
 * Registers the screenshot hotkey with the system, so it fires while another
 * app has the keyboard and the main window is hidden in the tray. Resolves with
 * the keystroke the system took, or "" when another app held all of them.
 */
export async function registerCaptureShortcut(): Promise<string> {
  if (captureShortcutRegistered !== null) return captureShortcutRegistered;
  captureShortcutRegistered = "";
  for (const { shortcut, label } of CAPTURE_SHORTCUTS) {
    const taken = await GlobalShortcut.register(shortcut, () => {
      // While a long shot scrolls by itself, the same keystroke ends it: the
      // overlay that would hear Esc is off the screen.
      if (scrollShotActive()) {
        requestScrollShotStop();
        return;
      }
      if (!captureSession()) void captureScreen();
    });
    if (taken) {
      captureShortcutRegistered = label;
      break;
    }
  }
  if (!captureShortcutRegistered) {
    notify("全局截图快捷键被其他程序占用（Alt+A / Ctrl+Shift+X）", "error");
  }
  return captureShortcutRegistered;
}

/** A `shot_HHMMSS.png` name for a capture, as the gallery shows it. */
function captureName(): string {
  return `shot_${new Date().toTimeString().slice(0, 8).replace(/:/g, "")}.png`;
}

/** Moves annotations drawn on the desktop image into a crop's own pixels. */
function shiftAnnotations(annotations: Annotation[], dx: number, dy: number): Annotation[] {
  if (dx === 0 && dy === 0) return annotations;
  return annotations.map((annotation) => ({
    ...annotation,
    points: annotation.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
  }));
}

/**
 * Crops the chosen screen region (custom drag, auto-snapped window, or full
 * screen) together with `annotations` drawn over it, adds it to 截图 and opens
 * it in `targetView`.
 */
export async function finishCapture(
  rect: Rect | null,
  targetView: "viewer" | "annotate" = "viewer",
  annotations: Annotation[] = [],
) {
  const session = captureSession();
  if (!session) return;
  captureSession.set(null);

  try {
    const area = rect
      ? clampRect(rect, session.width, session.height)
      : { x: 0, y: 0, width: session.width, height: session.height };
    // Rust cuts the shot out of the frame it kept. The marks stay vectors here:
    // the gallery and the 标注 page draw them again over a clean picture, so
    // baking them in would show each one twice and make undo a no-op.
    const composed = await cropCapture(session, area, []);
    const finalDataUrl = composed.dataUrl;
    const finalW = composed.width;
    const finalH = composed.height;
    // The gallery keeps the marks in the shot's own pixels.
    const finalAnnotations = shiftAnnotations(annotations, -area.x, -area.y);

    // A capture opens at its own pixels, not shrunk to the viewport.
    addImages([
      {
        name: captureName(),
        src: finalDataUrl,
        width: finalW,
        height: finalH,
        source: "capture",
        annotations: finalAnnotations,
      },
    ], true, "actual");
    if (galleryFilter() === "folders") {
      galleryFilter.set("capture");
    }
    view.set(targetView);
    ocrMode.set(targetView === "viewer");
    showMainWindow();
    notify(
      targetView === "annotate"
        ? `已截取 ${finalW}×${finalH}，已进入标注`
        : `已截取 ${finalW}×${finalH}，左键拖框即可 OCR`,
      "success",
    );
  } catch (error) {
    showMainWindow();
    notify(error instanceof Error ? error.message : "裁剪截图失败", "error");
  } finally {
    // The screen's pixels are gone the moment the shot leaves the overlay.
    void Screen.release();
  }
}

/**
 * Keeps a shot the capture overlay copied or saved in 截图, without pulling the
 * main window over what the user is doing: the gallery is the app's history.
 */
export function rememberCapture(dataUrl: string, width: number, height: number) {
  addImages(
    [{ name: captureName(), src: dataUrl, width, height, source: "capture" }],
    false,
    "actual",
  );
  if (galleryFilter() === "folders") {
    galleryFilter.set("capture");
  }
}

/** A `long_HHMMSS.png` name for a long screenshot, as the gallery shows it. */
function longShotName(): string {
  return `long_${new Date().toTimeString().slice(0, 8).replace(/:/g, "")}.png`;
}

/** What the long-shot panel and the toast say when the shot has ended. */
export interface ScrollCaptureResult {
  text: string;
  tone: "info" | "success" | "error";
}

/**
 * Ends a long screenshot: the overlay closes and the joined picture is selected
 * in 截图 and fitted to the window (a long picture is unreadable at its own
 * pixels). The main window is deliberately not raised: the next move after
 * 完成 is Ctrl+V into the chat or document the user was scrolling, and the
 * still-open scroll panel says what happened.
 */
export function finishScrollCapture(
  shot: { dataUrl: string; width: number; height: number; frames: number },
  path: string,
  copied: { ok: boolean; error?: string },
): ScrollCaptureResult {
  captureSession.set(null);
  addImages(
    [{ name: longShotName(), src: shot.dataUrl, width: shot.width, height: shot.height, source: "capture" }],
    true,
    "fit",
  );
  galleryFilter.set("capture");
  view.set("viewer");
  ocrMode.set(false);

  const size = `${shot.width}×${shot.height}`;
  const failedCopy = `复制到剪贴板失败：${copied.error ?? "未知原因"}`;
  let result: ScrollCaptureResult;
  if (shot.frames > 1) {
    result = copied.ok
      ? {
          text: `已拼接 ${shot.frames} 帧 · ${size}，已复制到剪贴板并保存到 ${path}`,
          tone: "success",
        }
      : {
          text: `已拼接 ${shot.frames} 帧 · ${size}，图片已存入图库并保存到 ${path}；${failedCopy}`,
          tone: "error",
        };
  } else {
    // Only the first frame: nothing under the selection took a wheel turn.
    const noScroll = `这段内容没有滚动，只截了一屏（${size}）· 窗口可能不响应滚轮，或选区里没有可滚内容`;
    result = copied.ok
      ? { text: `${noScroll}；已复制到剪贴板并保存到 ${path}`, tone: "info" }
      : { text: `${noScroll}；图片已存入图库并保存到 ${path}；${failedCopy}`, tone: "error" };
  }
  notify(result.text, result.tone);
  return result;
}

/**
 * Puts a PNG data URL on the system clipboard so the apps people paste into
 * (WeChat, QQ, Office, Paint) accept it. The platform's own `writeImage` only
 * sets the registered "PNG" format on Windows, which those apps ignore, so the
 * native writer sets the bitmap formats too; the platform write stays the
 * fallback for a build without it.
 */
export async function copyPngToClipboard(dataUrl: string): Promise<{ ok: boolean; error?: string }> {
  let nativeError: string | undefined;
  try {
    const raw = await ClipboardImage.write(dataUrl);
    const result = JSON.parse(raw) as { ok: boolean; error?: string };
    if (result.ok) return { ok: true };
    nativeError = result.error;
  } catch (error) {
    nativeError = error instanceof Error ? error.message : "原生剪贴板写入失败";
  }
  try {
    await Clipboard.writeImage(dataUrl);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : (nativeError ?? "复制失败"),
    };
  }
}

/** What a clipboard action did, in words: the tray menu and the status pill show it. */
export interface ClipboardResult {
  text: string;
  tone: "info" | "success" | "error";
}

/** A clipboard's text shortened for one line of the tooltip. */
function previewText(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 24 ? `${flat.slice(0, 24)}…` : flat;
}

/**
 * Puts text the user copied elsewhere into the active picture's OCR result: the
 * body of the tray's 「从剪贴板读文字」, kept apart from the clipboard call so it
 * is decided (and tested) without a clipboard. Blank text changes nothing.
 */
export function applyClipboardText(text: string): ClipboardResult {
  const body = text.trim();
  if (body.length === 0) return { text: "剪贴板里没有文字", tone: "info" };
  const lines = body.split(/\r?\n/);
  const item = activeItem();
  if (item) {
    setOcr(item.id, {
      status: "ready",
      progress: 1,
      statusText: `剪贴板文字 ${body.length} 字`,
      text: body,
      lines: lines.map((line) => ({ text: line, x: 0, y: 0, width: 0, height: 0 })),
      roi: null,
    });
  }
  return {
    text: `已读入剪贴板文字 ${body.length} 字：${previewText(body)}`,
    tone: "success",
  };
}

/**
 * Reads the clipboard's text into the active picture's OCR result: the tray's
 * 「从剪贴板读文字」. The main window stays as it is until the user opens it, so
 * the text lands quietly in 截图's OCR panel while another app is in front.
 */
export async function readClipboardText(): Promise<ClipboardResult> {
  let text = "";
  try {
    text = await Clipboard.readText();
  } catch (error) {
    return { text: error instanceof Error ? error.message : "读不出剪贴板文字", tone: "error" };
  }
  return applyClipboardText(text);
}

/** The active picture's recognized text, trimmed, or "" when it has none yet. */
export function recognizedText(): string {
  return (activeItem()?.ocr.text ?? "").trim();
}

/**
 * Puts the picture's recognised text back on the clipboard (the tray's
 * 「复制识别出的文字」), so a shot read in the app can be pasted elsewhere
 * without switching windows first.
 */
export async function copyRecognizedText(): Promise<ClipboardResult> {
  const text = recognizedText();
  if (text.length === 0) return { text: "还没有识别出的文字", tone: "info" };
  try {
    await Clipboard.writeText(text);
    return { text: `已复制识别出的 ${text.length} 字到剪贴板`, tone: "success" };
  } catch (error) {
    return { text: error instanceof Error ? error.message : "写入剪贴板失败", tone: "error" };
  }
}

/** Writes one PNG data URL into `~/Pictures/nshsnap` and resolves with its path. */
export async function savePngDataUrl(dataUrl: string, base = "capture"): Promise<string> {
  const bytes = dataUrlBytes(dataUrl);
  const directory = exportDirectory();
  await fs.mkdir(directory, { recursive: true });
  const path = `${directory}/${base}_nshsnap_${stamp()}.png`;
  await fs.writeFile(path, bytes);
  return path;
}

/** Runs the bundled offline OCR over the whole image or `roi`, and copies recognized text straight to clipboard. */
export async function runOcr(item: GalleryItem, roi: Rect | null) {
  const id = item.id;
  setOcr(id, { status: "loading", progress: 0.1, statusText: "准备本地 OCR…", text: "", lines: [], roi });
  try {
    const { lines, roi: effectiveRoi } = await recognizeImageRegion(
      item.src,
      item.width,
      item.height,
      roi,
      (statusText, progress) =>
        setOcr(id, { status: "loading", progress, statusText, text: "", lines: [], roi }),
    );
    const text = lines.map((line) => line.text).join("\n").trim();

    if (text.length > 0) {
      let copied = false;
      try {
        await Clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
      setOcr(id, {
        status: "ready",
        progress: 1,
        statusText: copied ? `识别 ${lines.length} 行 · 已复制` : `识别 ${lines.length} 行`,
        text,
        lines,
        roi: effectiveRoi,
      });
      notify(
        copied ? `已识别 ${lines.length} 行，文字已复制到剪贴板` : `识别完成（${lines.length} 行），写入剪贴板失败`,
        copied ? "success" : "error",
      );
    } else {
      setOcr(id, {
        status: "ready",
        progress: 1,
        statusText: "未检测到文字",
        text: "",
        lines: [],
        roi: effectiveRoi,
      });
      notify("选区内未检测到文字", "info");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "本地 OCR 失败";
    setOcr(id, { status: "error", progress: 0, statusText: "", text: "", lines: [], roi, error: message });
    notify(message, "error");
  }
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

/** Crops the active image to `cropRect()`, shifting annotations into the new frame. */
export async function applyCrop() {
  const item = activeItem();
  const rect = cropRect();
  if (!item || !rect || rect.width < 4 || rect.height < 4) return;
  try {
    const area = clampRect(rect, item.width, item.height);
    const bytes = await canvasToBytes(area.width, area.height, (ctx) => {
      ctx.drawImage(
        item.src,
        area.x,
        area.y,
        area.width,
        area.height,
        0,
        0,
        area.width,
        area.height,
      );
    });
    const dataUrl = `data:image/png;base64,${bytesToBase64(bytes)}`;
    const shifted = shiftAnnotations(item.annotations, -area.x, -area.y);
    replaceActiveCropped(dataUrl, area.width, area.height, shifted);
    notify(`已裁剪为 ${area.width}×${area.height}`, "success");
  } catch (error) {
    notify(error instanceof Error ? error.message : "裁剪失败", "error");
  }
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
    const result = await copyPngToClipboard(`data:image/png;base64,${bytesToBase64(bytes)}`);
    notify(result.ok ? "已复制图像到剪贴板" : `复制失败：${result.error ?? ""}`, result.ok ? "success" : "error");
  } catch (error) {
    notify(error instanceof Error ? error.message : "复制失败", "error");
  }
}

/**
 * Re-reads which image types Windows opens with nshsnap. Only a packaged build
 * can own associations, so the development host leaves the chip hidden.
 */
export async function refreshImageDefault() {
  try {
    const raw = await Shell.imageDefaults();
    const parsed = JSON.parse(raw) as {
      ok: boolean;
      packaged?: boolean;
      allDefault?: boolean;
      defaultFor?: string[];
    };
    if (!parsed.ok || !parsed.packaged) {
      imageDefault.set(null);
      return;
    }
    imageDefault.set({
      packaged: true,
      allDefault: Boolean(parsed.allDefault),
      defaultFor: Array.isArray(parsed.defaultFor) ? parsed.defaultFor : [],
    });
  } catch {
    imageDefault.set(null);
  }
}

/**
 * Writes nshsnap's Open With entries and its Settings > Default apps listing
 * once per launch, then refreshes what the top bar shows.
 */
export async function registerImageApp() {
  try {
    await Shell.registerImageApp();
  } catch {
    // Best effort: opening files from a command line still works.
  }
  await refreshImageDefault();
}

/**
 * The one-time "make me the image viewer" flow. Windows does not let an app set
 * itself as the default, so this opens the system surface that does: the Open
 * With dialog for the picture on screen (its "always use" sets that extension),
 * or Settings > Default apps when no local file is open.
 */
export async function becomeDefaultViewer() {
  const item = activeItem();
  try {
    await Shell.registerImageApp();
    if (item?.filePath) {
      const opened = await Shell.openWith(item.filePath);
      notify(
        opened
          ? "在「选取应用」里选 nshsnap，并勾选「始终使用」——之后双击图片就归它"
          : "系统的「打开方式」没有打开",
        opened ? "info" : "error",
      );
    } else {
      const opened = await Shell.openDefaultApps();
      notify(
        opened
          ? "已打开「默认应用」：搜索 nshsnap，把 PNG / JPG 等图片类型设为它"
          : "系统的「默认应用」没有打开",
        opened ? "info" : "error",
      );
    }
  } catch (error) {
    notify(error instanceof Error ? error.message : "设置默认看图程序失败", "error");
  }
  // The pick lands after the dialog or Settings closes; look again for a while.
  for (const delay of [1200, 3000, 6000]) {
    setTimeout(() => void refreshImageDefault(), delay);
  }
}

export { selectItem };
