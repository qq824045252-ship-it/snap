import { Clipboard, Storage, signal } from "nsh";

/**
 * The clipboard history the tray's 「剪贴板」 submenu lists: the texts copied
 * anywhere on the desktop, newest first. Text only — an image the clipboard
 * holds is not a history entry and is never read here.
 *
 * nsh's clipboard has no "changed" event, so the desktop is polled; the poll
 * compares against the last text it saw and only records a real change, so a
 * clipboard nobody touches costs one read a second and nothing else.
 */

const STORAGE_KEY = "nshsnap.clipboardHistory.v1";
/** How many entries the menu keeps, newest first. */
export const MAX_CLIPBOARD_ENTRIES = 10;
/** How long the menu waits between two looks at the clipboard. */
const POLL_MS = 900;

export const clipboardHistory = signal<string[]>([]);

/** One line of `text` short enough for a menu item. */
export function clipboardLabel(text: string): string {
  const line = (text.split(/\r?\n/).find((part) => part.trim().length > 0) ?? text)
    .replace(/\s+/g, " ")
    .trim();
  return line.length > 30 ? `${line.slice(0, 30)}…` : line;
}

async function persist() {
  try {
    await Storage.setItem(STORAGE_KEY, JSON.stringify(clipboardHistory()));
  } catch {
    // Best effort: the history still lives for this run.
  }
}

/** Reads the history saved by an earlier run (once). */
export async function loadClipboardHistory() {
  try {
    const raw = await Storage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    const entries = parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .slice(0, MAX_CLIPBOARD_ENTRIES);
    // The poll may have recorded something already: keep it first.
    const known = new Set(clipboardHistory());
    clipboardHistory.set([...clipboardHistory(), ...entries.filter((e) => !known.has(e))]);
  } catch {
    // A broken record starts an empty history.
  }
}

/**
 * Puts `text` at the top of the history, dropping an earlier copy of it and the
 * entries past the limit. Blank text (a clipboard holding no text) records
 * nothing. Answers whether the history changed.
 */
export function recordClipboardText(text: string): boolean {
  const body = text.trim();
  if (body.length === 0) return false;
  const current = clipboardHistory();
  if (current[0] === body) return false;
  clipboardHistory.set([body, ...current.filter((entry) => entry !== body)].slice(0, MAX_CLIPBOARD_ENTRIES));
  void persist();
  return true;
}

/** Empties the history and the saved record. */
export function clearClipboardHistory() {
  clipboardHistory.set([]);
  void persist();
}

/**
 * Puts a history entry back on the clipboard, so the next `Ctrl+V` anywhere
 * pastes it: what choosing a line in the tray's 剪贴板 submenu does.
 */
export async function copyClipboardEntry(text: string): Promise<{ text: string; tone: "info" | "success" | "error" }> {
  try {
    await Clipboard.writeText(text);
    recordClipboardText(text);
    return { text: `已复制到剪贴板：${clipboardLabel(text)}`, tone: "success" };
  } catch (error) {
    return { text: error instanceof Error ? error.message : "写入剪贴板失败", tone: "error" };
  }
}

let watching = false;
let poll: number | undefined;
/** The text the poll saw last: `undefined` until the first look. */
let seen: string | undefined;

/**
 * Starts watching the desktop clipboard for the tray's history. Runs once; the
 * first look only remembers what is already there, so a text copied before the
 * app started is not added behind the user's back.
 */
export function startClipboardWatch() {
  if (watching) return;
  watching = true;
  void loadClipboardHistory();

  const tick = async () => {
    let text = "";
    try {
      text = await Clipboard.readText();
    } catch {
      return; // A clipboard another app holds for a moment is looked at again.
    }
    if (seen === undefined) {
      seen = text;
      // Already on the clipboard when the app started: kept, not added.
      if (text.trim().length > 0) recordClipboardText(text);
      return;
    }
    if (text === seen) return;
    seen = text;
    recordClipboardText(text);
  };

  void tick();
  poll = setInterval(() => void tick(), POLL_MS);
}

/** Stops watching (the app quits). */
export function stopClipboardWatch() {
  if (poll !== undefined) clearInterval(poll);
  poll = undefined;
  watching = false;
}
