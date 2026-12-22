import type { ImageAsset } from "nsh/types";

/** A point in image pixels. */
export interface Pt {
  x: number;
  y: number;
}

/** A rectangle in image pixels. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Tool =
  | "arrow"
  | "rect"
  | "ellipse"
  | "pen"
  | "highlight"
  | "mosaic"
  | "step"
  | "dot"
  | "text";

/** How the arrow tool draws its line: plain, one head, or two. */
export type ArrowHead = "line" | "arrow" | "double";

/** The arrow tool's presets, each a common line-and-head combination. */
export type ArrowStyle = "line" | "arrow" | "double" | "dashed" | "dashedArrow";

/** A tool's common style preset: one meaning per tool that offers it. */
export type Preset =
  | ArrowStyle
  | "outline"
  | "filled"
  | "dashedRect"
  | "solid"
  | "soft"
  | "brush"
  | "block"
  | "pixel"
  | "blur"
  | "small"
  | "medium"
  | "large";

export type Source = "sample" | "local" | "capture";

/** One annotation, kept in image pixel space so zoom, pan and rotation never rewrite it. */
export interface Annotation {
  id: string;
  tool: Tool;
  color: string;
  width: number;
  points: Pt[];
  text?: string;
  step?: number;
  /** The tool preset it was drawn with (a line style, fill style, size...). */
  preset?: Preset;
}

/** One recognised line, in image pixels. */
export interface OcrLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type OcrStatus = "idle" | "loading" | "ready" | "error";

export interface OcrState {
  status: OcrStatus;
  progress: number;
  statusText: string;
  text: string;
  lines: OcrLine[];
  roi?: Rect | null;
  error?: string;
}

export interface GalleryItem {
  id: string;
  name: string;
  source: Source;
  /** A `file:`/`blob:`/`asset:` URL, or an imported image asset. */
  src: string | ImageAsset;
  width: number;
  height: number;
  /** 0, 90, 180 or 270 degrees clockwise. */
  rotation: number;
  annotations: Annotation[];
  ocr: OcrState;
  /** Set when imported from a local folder (one-off or pinned). */
  folderPath?: string;
  /** The folder a double-click opened: its pictures are what ←/→ walk, apart from imported folders. */
  openFolderPath?: string;
  /** Loaded with a double-clicked file's folder rather than opened by the user: kept for ←/→, hidden from 图片. */
  autoLoaded?: boolean;
  /** The image file this came from, when it has one: what pinning reloads. */
  filePath?: string;
  /** Its pixels were replaced by a crop, so `filePath` no longer matches `src`. */
  cropped?: boolean;
  /** Kept across launches: its path is saved and read again at startup. */
  pinned?: boolean;
}

export interface ImportedImage {
  name: string;
  src: string | ImageAsset;
  width: number;
  height: number;
  source?: Source;
  folderPath?: string;
  openFolderPath?: string;
  autoLoaded?: boolean;
  filePath?: string;
  pinned?: boolean;
  /** Annotations that already belong to the picture (a capture taken with some). */
  annotations?: Annotation[];
}

export interface ImportedFolder {
  path: string;
  name: string;
  pinned: boolean;
  count: number;
}

/**
 * One picture kept across launches: a loose image file, or a capture whose
 * pixels were copied into the app's data directory (there is no source file).
 */
export interface PinnedImageRecord {
  path: string;
  /** A capture lives in the app's data directory; it belongs in 截图 on restore. */
  capture?: boolean;
  /** The capture's gallery name, which the pinned PNG's file name does not carry. */
  name?: string;
}

/** One visible desktop window rect in captured screen pixel coordinates (top-most first). */
export interface DetectedWindow {
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  appName: string;
}

export interface CaptureSession {
  /** The frame in Rust's slot; the pixels never come over to JS. */
  id: number;
  width: number;
  height: number;
  windows: DetectedWindow[];
}
