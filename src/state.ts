import { Image, Storage, computed, signal } from "nsh";
import { toast as showToast } from "nsh-omarchy";
import type { PixelSize } from "nsh/types";
import type {
  Annotation,
  CaptureSession,
  GalleryItem,
  ImportedFolder,
  ImportedImage,
  OcrLine,
  OcrState,
  PinnedImageRecord,
  Preset,
  Pt,
  Rect,
  Tool,
} from "./types";
import pavilionDusk from "../assets/pavilion_dusk.jpg";
import studioDesk from "../assets/studio_desk.jpg";

export type GalleryFilter = "all" | "capture" | "folders";

export const items = signal<GalleryItem[]>([]);
export const folders = signal<ImportedFolder[]>([]);
export const activeFolderPath = signal<string | null>(null);
/** The folder a picture was last opened from: ←/→ stay inside it while its picture is active. */
export const browseFolderPath = signal<string | null>(null);
export const activeId = signal<string | null>(null);
export const captureSession = signal<CaptureSession | null>(null);
export const view = signal<"viewer" | "annotate">("viewer");
export const galleryCollapsed = signal(false);
let galleryAutoCollapsed = false;
export const galleryFilter = signal<GalleryFilter>("all");
export const settingsOpen = signal(false);
export const launchAtLogin = signal(false);
/** The keystroke the system took for the global screenshot hotkey; empty until it knows. */
export const captureShortcutLabel = signal("");

export const tool = signal<Tool>("arrow");
/** Each tool's preset: the style the next mark of that tool is drawn with. */
export const toolPresets = signal<Partial<Record<Tool, Preset>>>({
  arrow: "arrow",
  rect: "outline",
  ellipse: "outline",
  pen: "solid",
  highlight: "brush",
  mosaic: "pixel",
  dot: "medium",
  text: "medium",
});
export const color = signal("#F28B82");
export const strokeWidth = signal(4);
export const textDraft = signal("标注");
export const stepCounter = signal(1);
export const zoom = signal(0.8);
export const pan = signal<Pt>({ x: 0, y: 0 });
/**
 * How each image opens once the stage knows its size: a screenshot at its own
 * pixels, everything else fitted to the stage. Showing a 1:1 grab shrunk into
 * the viewport is what makes a crisp screen look soft.
 */
const openMode = new Map<string, "fit" | "actual">();

export function openModeOf(id: string): "fit" | "actual" {
  return openMode.get(id) ?? "fit";
}

export const draft = signal<Annotation | null>(null);
export const region = signal<Rect | null>(null);
export const ocrMode = signal(false);
/** Interactive secondary crop state in the main window. */
export const cropMode = signal(false);
export const cropRect = signal<Rect | null>(null);
/** On-canvas inline text editor state (image coordinates + draft text). */
export const inlineText = signal<{ point: Pt; value: string } | null>(null);

export const stageSize = signal({ width: 0, height: 0 });
export const canUndo = signal(false);
export const canRedo = signal(false);

/** Whether Windows opens images with nshsnap now (`null`: not known or not a packaged app). */
export interface ImageDefaultState {
  packaged: boolean;
  allDefault: boolean;
  defaultFor: string[];
}

export const imageDefault = signal<ImageDefaultState | null>(null);

/** The active Omarchy theme (name + light/dark), mirrored from `Omarchy.onChange`. */
export const omarchyTheme = signal<{ name: string; mode: "dark" | "light" } | null>(null);

/** The last thing the app did, kept in the status pill so it stays readable. */
export const lastMessage = signal("");
export interface ScrollShotSession {
  area: Rect;
  screenWidth: number;
  screenHeight: number;
  barX: number;
  barY: number;
  panelWidth: number;
  panelHeight: number;
  preview: string;
  segments: number;
  height: number;
  warning: string | null;
  limitReached: boolean;
  /** What the finish step is doing (合成中、已复制…), shown instead of the live stitch line. */
  notice?: { text: string; tone: "info" | "success" | "error" };
}

/** Active long-screenshot session driving the click-through frame overlay. */
export const scrollShotSession = signal<ScrollShotSession | null>(null);
/** Whether a long screenshot is currently running. */
export const scrollShotActive = signal(false);
/** What the long capture is doing, for the tray tooltip (null when idle). */
export const scrollShotStatus = signal<string | null>(null);
/**
 * The last thing a tray menu action did (从剪贴板读文字、复制识别出的文字). It
 * shows in the tray tooltip for a few seconds, because the main window is
 * usually hidden while the tray is in use and its toast would go unseen.
 */
export const trayMessage = signal<string | null>(null);
let trayMessageTimer: number | undefined;

/** Announces a tray action's outcome in the tooltip, then goes back to the usual one. */
export function announceTrayAction(text: string) {
  trayMessage.set(text);
  if (trayMessageTimer !== undefined) clearTimeout(trayMessageTimer);
  trayMessageTimer = setTimeout(() => trayMessage.set(null), 6000);
}

let scrollShotStop: (() => void) | null = null;
let scrollShotCancel: (() => void) | null = null;

/** Registers finish and cancel hooks for the running long screenshot. */
export function setScrollShotActions(
  stop: (() => void) | null,
  cancel: (() => void) | null,
) {
  scrollShotStop = stop;
  scrollShotCancel = cancel;
}

/** Finishes the running long capture, keeping what it has joined so far. */
export function requestScrollShotStop() {
  scrollShotStop?.();
}

/** Cancels the running long capture and discards its frames. */
export function requestScrollShotCancel() {
  scrollShotCancel?.();
}

export const activeItem = computed(() => items().find((item) => item.id === activeId()) ?? null);
export const activeIndex = computed(() => items().findIndex((item) => item.id === activeId()));
export const activeFolder = computed(
  () => folders().find((entry) => entry.path === activeFolderPath()) ?? null,
);

export const filteredItems = computed(() => {
  const filter = galleryFilter();
  const list = items();
  if (filter === "all") {
    // 图片 is loose pictures the user opened — not captures, not imported folders,
    // and not the siblings a double-click quietly loaded for ←/→.
    const real = list.filter(
      (item) =>
        item.source !== "sample" && item.source !== "capture" && !item.folderPath && !item.autoLoaded,
    );
    return real.length > 0 ? real : list.filter((item) => item.source === "sample");
  }
  if (filter === "folders") {
    const selected = activeFolderPath();
    if (selected) return list.filter((item) => item.folderPath === selected);
    return list.filter((item) => Boolean(item.folderPath));
  }
  return list.filter((item) => item.source === "capture");
});

/** Enters annotation mode, auto-collapsing the gallery to focus on the canvas. */
export function enterAnnotate() {
  ocrMode.set(false);
  cropMode.set(false);
  cropRect.set(null);
  inlineText.set(null);
  if (!galleryCollapsed()) {
    galleryCollapsed.set(true);
    galleryAutoCollapsed = true;
  }
  view.set("annotate");
}

/** Leaves annotation mode and restores the gallery if it was auto-collapsed. */
export function exitAnnotate() {
  ocrMode.set(false);
  inlineText.set(null);
  draft.set(null);
  view.set("viewer");
  if (galleryAutoCollapsed) {
    galleryCollapsed.set(false);
    galleryAutoCollapsed = false;
  }
}

/** Toggles the gallery sidebar manually (clears any auto-collapse memory). */
export function toggleGallery() {
  galleryAutoCollapsed = false;
  galleryCollapsed.set(!galleryCollapsed());
}

/** Enters or cancels interactive secondary crop mode. */
export function startCrop() {
  if (!activeItem()) {
    notify("先打开一张图片", "info");
    return;
  }
  ocrMode.set(false);
  inlineText.set(null);
  cropRect.set(null);
  cropMode.set(true);
}

export function cancelCrop() {
  cropMode.set(false);
  cropRect.set(null);
}

export function notify(text: string, tone: "info" | "success" | "error" = "info") {
  lastMessage.set(text);
  showToast({
    title: text,
    kind: tone,
    // Errors stay until dismissed (Omarchy's default); other notices fade.
    timeout: tone === "error" ? null : 1800,
  });
}

export function emptyOcr(statusText = ""): OcrState {
  return { status: "idle", progress: 0, statusText, text: "", lines: [] };
}

/** The preset `tool` draws with now: each tool keeps its own. */
export function presetFor(tool: Tool): Preset {
  return toolPresets()[tool] ?? "outline";
}

/** Sets the preset one tool draws with, leaving the other tools as they were. */
export function setPreset(tool: Tool, preset: Preset) {
  toolPresets.set({ ...toolPresets(), [tool]: preset });
}

let sequence = 0;

export function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

interface HistoryStack {
  past: Annotation[][];
  future: Annotation[][];
}

const historyMap = new Map<string, HistoryStack>();

function getHistory(id: string): HistoryStack {
  let stack = historyMap.get(id);
  if (!stack) {
    stack = { past: [], future: [] };
    historyMap.set(id, stack);
  }
  return stack;
}

function syncHistory() {
  const id = activeId();
  const stack = id ? historyMap.get(id) : undefined;
  canUndo.set((stack?.past.length ?? 0) > 0);
  canRedo.set((stack?.future.length ?? 0) > 0);
}

export function addImages(
  images: ImportedImage[],
  select = true,
  mode: "fit" | "actual" = "fit",
) {
  const created: GalleryItem[] = images.map((image) => ({
    id: nextId("img"),
    name: image.name,
    source: image.source ?? "local",
    src: image.src,
    width: image.width,
    height: image.height,
    rotation: 0,
    annotations: image.annotations ?? [],
    ocr: emptyOcr(),
    folderPath: image.folderPath,
    openFolderPath: image.openFolderPath,
    autoLoaded: image.autoLoaded,
    filePath: image.filePath,
    pinned: image.pinned,
  }));
  for (const item of created) openMode.set(item.id, mode);

  const addingReal = created.some((item) => item.source !== "sample");
  // Once real user images or captures exist, retire bundled samples from the gallery.
  const existing = addingReal
    ? items().filter((item) => item.source !== "sample")
    : items();
  items.set([...created, ...existing]);
  if (select && created.length > 0) selectItem(created[0].id);
}

export function selectFolder(path: string | null) {
  activeFolderPath.set(path);
  const matching = path
    ? items().filter((item) => item.folderPath === path)
    : items().filter((item) => Boolean(item.folderPath));
  if (matching.length > 0 && !matching.some((item) => item.id === activeId())) {
    selectItem(matching[0].id);
  }
}

export function replaceFolderImages(
  folder: ImportedFolder,
  images: ImportedImage[],
  selectFirst: boolean,
) {
  const existing = folders().find((entry) => entry.path === folder.path);
  const nextFolder: ImportedFolder = {
    ...folder,
    pinned: existing ? existing.pinned || folder.pinned : folder.pinned,
    count: images.length,
  };
  folders.set([nextFolder, ...folders().filter((entry) => entry.path !== folder.path)]);

  const removedIds = new Set(
    items()
      .filter((item) => item.folderPath === folder.path)
      .map((item) => item.id),
  );
  for (const id of removedIds) historyMap.delete(id);

  const created: GalleryItem[] = images.map((image) => ({
    id: nextId("img"),
    name: image.name,
    source: "local",
    src: image.src,
    width: image.width,
    height: image.height,
    rotation: 0,
    annotations: [],
    ocr: emptyOcr(),
    folderPath: folder.path,
    filePath: image.filePath,
    // A folder is pinned as a whole: its pictures have no pin state of their own.
    pinned: false,
  }));

  const kept = items().filter(
    (item) => item.folderPath !== folder.path && (created.length === 0 || item.source !== "sample"),
  );
  items.set([...created, ...kept]);

  if (selectFirst || activeFolderPath() === null) {
    activeFolderPath.set(folder.path);
  }

  if ((selectFirst || (activeId() !== null && removedIds.has(activeId()!))) && created.length > 0) {
    selectItem(created[0].id);
  }
}

export function setFolderPinned(path: string, pinned: boolean) {
  folders.set(
    folders().map((entry) => (entry.path === path ? { ...entry, pinned } : entry)),
  );
}

const PINNED_IMAGES_KEY = "nshsnap.pinnedImages.v2";
const LEGACY_PINNED_IMAGES_KEY = "nshsnap.pinnedImages.v1";

/** The pictures kept across launches: loose files and pinned captures. */
export async function pinnedImages(): Promise<PinnedImageRecord[]> {
  try {
    const raw = await Storage.getItem(PINNED_IMAGES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      const records: PinnedImageRecord[] = [];
      for (const entry of parsed) {
        if (typeof entry === "string" && entry.length > 0) {
          records.push({ path: entry });
        } else if (entry && typeof entry === "object") {
          const value = entry as { path?: unknown; capture?: unknown; name?: unknown };
          if (typeof value.path !== "string" || value.path.length === 0) continue;
          const record: PinnedImageRecord = { path: value.path };
          if (value.capture === true) record.capture = true;
          if (typeof value.name === "string") record.name = value.name;
          records.push(record);
        }
      }
      return records;
    }
    const legacy = await Storage.getItem(LEGACY_PINNED_IMAGES_KEY);
    if (!legacy) return [];
    const parsed = JSON.parse(legacy) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((path): path is string => typeof path === "string" && path.length > 0)
      .map((path) => ({ path }));
  } catch {
    return [];
  }
}

async function savePinnedImages() {
  const records: PinnedImageRecord[] = items()
    .filter((item) => item.pinned && item.filePath)
    .map((item) => ({
      path: item.filePath!,
      ...(item.source === "capture" ? { capture: true, name: item.name } : {}),
    }));
  try {
    await Storage.setItem(PINNED_IMAGES_KEY, JSON.stringify(records));
  } catch {
    // Best-effort persistence.
  }
}

export async function setImagePinned(
  id: string,
  pinned: boolean,
  announce = true,
  filePath?: string | null,
) {
  const target = items().find((item) => item.id === id);
  if (!target) return;
  const nextPath = filePath === null ? undefined : (filePath ?? target.filePath);
  if (pinned && !nextPath) return;
  if (!pinned && !target.filePath) return;
  patchItem(id, (item) => ({ ...item, pinned, filePath: nextPath }));
  if (announce) {
    if (pinned) {
      notify(`已钉住「${target.name}」，下次启动自动打开`, "success");
    } else {
      notify(`已取消钉住「${target.name}」`, "info");
    }
  }
  await savePinnedImages();
}

export function removeFolderState(path: string) {
  const nextFolders = folders().filter((entry) => entry.path !== path);
  folders.set(nextFolders);

  if (activeFolderPath() === path) {
    activeFolderPath.set(nextFolders[0]?.path ?? null);
  }

  const removedIds = new Set(
    items()
      .filter((item) => item.folderPath === path)
      .map((item) => item.id),
  );
  for (const id of removedIds) historyMap.delete(id);

  const rest = items().filter((item) => item.folderPath !== path);
  const hadPinned = items().some(
    (item) => item.folderPath === path && item.pinned && item.filePath,
  );
  items.set(rest);
  if (hadPinned) void savePinnedImages();

  if (activeId() !== null && removedIds.has(activeId()!)) {
    const visible = filteredItems();
    activeId.set(visible[0]?.id ?? rest[0]?.id ?? null);
    region.set(null);
    draft.set(null);
    ocrMode.set(false);
    cropMode.set(false);
    cropRect.set(null);
    inlineText.set(null);
    syncHistory();
  }
}

export function selectItem(id: string) {
  activeId.set(id);
  region.set(null);
  draft.set(null);
  ocrMode.set(false);
  cropMode.set(false);
  cropRect.set(null);
  inlineText.set(null);
  syncHistory();
}

/** A picture loaded with its folder's siblings becomes one the user opened: 图片 lists it. */
export function markOpenedDirectly(id: string) {
  const item = items().find((entry) => entry.id === id);
  if (!item?.autoLoaded) return;
  patchItem(id, (entry) => ({ ...entry, autoLoaded: false }));
}

export function deleteItem(id: string) {
  historyMap.delete(id);
  const target = items().find((item) => item.id === id);
  const rest = items().filter((item) => item.id !== id);
  items.set(rest);
  if (target?.pinned && target.filePath) void savePinnedImages();
  if (target?.folderPath) {
    const remainingCount = rest.filter((item) => item.folderPath === target.folderPath).length;
    folders.set(
      folders().map((entry) =>
        entry.path === target.folderPath ? { ...entry, count: remainingCount } : entry,
      ),
    );
  }
  if (activeId() === id) {
    const visible = filteredItems();
    activeId.set(visible[0]?.id ?? rest[0]?.id ?? null);
    region.set(null);
    draft.set(null);
    ocrMode.set(false);
    cropMode.set(false);
    cropRect.set(null);
    inlineText.set(null);
    syncHistory();
  }
}

export function step(direction: 1 | -1) {
  const scope = browseFolderPath();
  const current = activeItem();
  const folderOfItem = (item: GalleryItem) => item.openFolderPath ?? item.folderPath;
  // After a double-click open, the arrows walk that picture's folder only.
  const list =
    scope && current && folderOfItem(current) === scope
      ? items().filter((item) => folderOfItem(item) === scope)
      : filteredItems();
  if (list.length === 0) return;
  const currentId = activeId();
  const index = list.findIndex((item) => item.id === currentId);
  if (index === -1) {
    selectItem(list[0].id);
    return;
  }
  const next = list[index + direction];
  if (next) selectItem(next.id);
}

function patchItem(id: string, patch: (item: GalleryItem) => GalleryItem) {
  items.set(items().map((item) => (item.id === id ? patch(item) : item)));
}

/** Replaces the active image's bitmap/dimensions after an interactive crop. */
export function replaceActiveCropped(
  src: string,
  width: number,
  height: number,
  annotations: Annotation[],
) {
  const id = activeId();
  if (!id) return;
  historyMap.delete(id);
  syncHistory();
  patchItem(id, (item) => ({
    ...item,
    src,
    width,
    height,
    annotations,
    ocr: emptyOcr(),
    cropped: true,
  }));
  cropMode.set(false);
  cropRect.set(null);
  fitToStage();
}

export function setOcr(id: string, ocr: OcrState) {
  patchItem(id, (item) => ({ ...item, ocr }));
}

export function rotateActive() {
  const id = activeId();
  if (!id) return;
  patchItem(id, (item) => ({
    ...item,
    rotation: (item.rotation + 90) % 360,
    ocr: emptyOcr(),
  }));
  fitToStage();
}

export function fitToStage() {
  const item = activeItem();
  const size = stageSize();
  if (!item || size.width === 0 || size.height === 0) return;
  const padX = 72;
  // Reserve generous vertical room so the floating bottom dock never overlaps the fitted picture.
  const padTop = 36;
  const padBottom = 140;
  const availW = Math.max(120, size.width - padX);
  const availH = Math.max(120, size.height - padTop - padBottom);
  const swapped = item.rotation % 180 !== 0;
  const width = swapped ? item.height : item.width;
  const height = swapped ? item.width : item.height;
  const next = Math.min(availW / width, availH / height, 1);
  zoom.set(Math.max(0.05, Math.round(next * 1000) / 1000));
  // Shift the fitted centre slightly up to sit squarely in the safe area above the dock.
  pan.set({ x: 0, y: -(padBottom - padTop) / 2 });
}

export function actualSize() {
  zoom.set(1);
  pan.set({ x: 0, y: -24 });
}

export function zoomIn() {
  zoom.set(Math.min(16, Math.round(zoom() * 1.2 * 1000) / 1000));
}

export function zoomOut() {
  zoom.set(Math.max(0.05, Math.round((zoom() / 1.2) * 1000) / 1000));
}

export function commitAnnotations(next: Annotation[]) {
  const id = activeId();
  const current = activeItem();
  if (!id || !current) return;
  const stack = getHistory(id);
  stack.past.push(current.annotations);
  if (stack.past.length > 50) stack.past.shift();
  stack.future = [];
  syncHistory();
  patchItem(id, (item) => ({ ...item, annotations: next }));
}

export function undo() {
  const id = activeId();
  const current = activeItem();
  if (!id || !current) return;
  const stack = historyMap.get(id);
  if (!stack) return;
  const previous = stack.past.pop();
  if (!previous) return;
  stack.future.unshift(current.annotations);
  syncHistory();
  patchItem(id, (item) => ({ ...item, annotations: previous }));
}

export function redo() {
  const id = activeId();
  const current = activeItem();
  if (!id || !current) return;
  const stack = historyMap.get(id);
  if (!stack) return;
  const next = stack.future.shift();
  if (!next) return;
  stack.past.push(current.annotations);
  syncHistory();
  patchItem(id, (item) => ({ ...item, annotations: next }));
}

export function clearAnnotations() {
  if ((activeItem()?.annotations.length ?? 0) === 0) return;
  commitAnnotations([]);
  notify("已清空本图标注", "info");
}

export function setOcrLines(lines: OcrLine[], text: string) {
  const id = activeId();
  if (!id) return;
  const current = activeItem();
  setOcr(id, {
    status: "ready",
    progress: 1,
    statusText: lines.length > 0 ? `已识别 ${lines.length} 行并复制` : "未检测到文字",
    text,
    lines,
    roi: current?.ocr.roi ?? null,
  });
}

async function loadSample(name: string, src: GalleryItem["src"]) {
  if (items().some((item) => item.name === name && item.source === "sample")) return;
  try {
    const size: PixelSize = await Image.getSize(src);
    addImages([{ name, src, width: size.width, height: size.height, source: "sample" }], false);
  } catch {
    // A sample that cannot be decoded is simply not offered.
  }
}

async function bootstrap() {
  await loadSample("pavilion_dusk.jpg", pavilionDusk);
  await loadSample("studio_desk.jpg", studioDesk);
  const first = items()[0];
  if (first && activeId() === null) selectItem(first.id);
}

void bootstrap();
