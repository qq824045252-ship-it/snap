import { Image, computed, signal } from "nsh";
import type { PixelSize } from "nsh/types";
import type { Annotation, GalleryItem, ImportedImage, OcrLine, OcrState, Pt, Rect, Tool } from "./types";
import pavilionDusk from "../assets/pavilion_dusk.jpg";
import studioDesk from "../assets/studio_desk.jpg";

export const items = signal<GalleryItem[]>([]);
export const activeId = signal<string | null>(null);
export const view = signal<"viewer" | "annotate">("viewer");
export const tool = signal<Tool>("arrow");
export const color = signal("#F28B82");
export const strokeWidth = signal(4);
export const textDraft = signal("标注");
export const stepCounter = signal(1);
export const zoom = signal(0.8);
export const pan = signal<Pt>({ x: 0, y: 0 });
export const draft = signal<Annotation | null>(null);
export const region = signal<Rect | null>(null);
export const ocrMode = signal(false);
export const stageSize = signal({ width: 0, height: 0 });
export const canUndo = signal(false);
export const canRedo = signal(false);
export const ocrLanguage = signal("中英");

export const toast = signal<{ text: string; tone: "info" | "success" | "error" } | null>(null);
/** The last thing the app did, kept in the status row so it stays readable. */
export const lastMessage = signal("");

export const activeItem = computed(() => items().find((item) => item.id === activeId()) ?? null);
export const activeIndex = computed(() => items().findIndex((item) => item.id === activeId()));

let toastTimer: number | undefined;

export function notify(text: string, tone: "info" | "success" | "error" = "info") {
  toast.set({ text, tone });
  lastMessage.set(text);
  if (toastTimer !== undefined) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.set(null), 2800);
}

export function emptyOcr(statusText = ""): OcrState {
  return { status: "idle", progress: 0, statusText, text: "", lines: [] };
}

let sequence = 0;

export function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

export function addImages(images: ImportedImage[], select = true) {
  const created: GalleryItem[] = images.map((image) => ({
    id: nextId("img"),
    name: image.name,
    source: image.source ?? "local",
    src: image.src,
    width: image.width,
    height: image.height,
    rotation: 0,
    annotations: [],
    ocr: emptyOcr(),
  }));
  items.set([...created, ...items()]);
  if (select && created.length > 0) selectItem(created[0].id);
}

export function selectItem(id: string) {
  activeId.set(id);
  region.set(null);
  draft.set(null);
  history.past = [];
  history.future = [];
  syncHistory();
  fitToStage();
}

export function deleteItem(id: string) {
  const rest = items().filter((item) => item.id !== id);
  items.set(rest);
  if (activeId() === id) activeId.set(rest[0]?.id ?? null);
  fitToStage();
}

export function step(direction: 1 | -1) {
  const list = items();
  const index = activeIndex();
  const next = list[index + direction];
  if (next) selectItem(next.id);
}

function patchItem(id: string, patch: (item: GalleryItem) => GalleryItem) {
  items.set(items().map((item) => (item.id === id ? patch(item) : item)));
}

export function setOcr(id: string, ocr: OcrState) {
  patchItem(id, (item) => ({ ...item, ocr }));
}

export function rotateActive() {
  const id = activeId();
  if (!id) return;
  patchItem(id, (item) => ({ ...item, rotation: (item.rotation + 90) % 360 }));
  fitToStage();
}

export function fitToStage() {
  const item = activeItem();
  const size = stageSize();
  if (!item || size.width === 0 || size.height === 0) return;
  const padX = view() === "annotate" ? 150 : 130;
  const padY = view() === "annotate" ? 230 : 180;
  const availW = Math.max(120, size.width - padX);
  const availH = Math.max(120, size.height - padY);
  const swapped = item.rotation % 180 !== 0;
  const width = swapped ? item.height : item.width;
  const height = swapped ? item.width : item.height;
  const next = Math.min(availW / width, availH / height, 1);
  zoom.set(Math.max(0.05, Math.round(next * 1000) / 1000));
  pan.set({ x: 0, y: 0 });
}

export function actualSize() {
  zoom.set(1);
  pan.set({ x: 0, y: 0 });
}

const history: { past: Annotation[][]; future: Annotation[][] } = { past: [], future: [] };

function syncHistory() {
  canUndo.set(history.past.length > 0);
  canRedo.set(history.future.length > 0);
}

export function commitAnnotations(next: Annotation[]) {
  const id = activeId();
  const current = activeItem();
  if (!id || !current) return;
  history.past.push(current.annotations);
  if (history.past.length > 50) history.past.shift();
  history.future = [];
  syncHistory();
  patchItem(id, (item) => ({ ...item, annotations: next }));
}

export function undo() {
  const id = activeId();
  const current = activeItem();
  if (!id || !current) return;
  const previous = history.past.pop();
  if (!previous) return;
  history.future.unshift(current.annotations);
  syncHistory();
  patchItem(id, (item) => ({ ...item, annotations: previous }));
}

export function redo() {
  const id = activeId();
  const current = activeItem();
  if (!id || !current) return;
  const next = history.future.shift();
  if (!next) return;
  history.past.push(current.annotations);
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
    statusText: lines.length > 0 ? `识别 ${lines.length} 行` : "未检测到文字",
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
