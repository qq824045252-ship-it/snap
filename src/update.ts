import { appInfo, openUrl, signal } from "nsh";
import {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
} from "nsh/updater";
import type { AppUpdate } from "nsh/updater";
import { notify } from "./state";

/**
 * In-app update state, driven by `nsh/updater` (see nsh.json `"updater"`).
 *
 * `checkForUpdate` asks the GitHub Releases manifest for a newer version,
 * `downloadUpdate` fetches the archive and checks its size and SHA-256, and
 * `installAndRestart` / `installOnQuit` swap the installed app for it. In a
 * development run `checkForUpdate` resolves null, so the panel simply stays on
 * "no update" and the app works as before.
 */
export type UpdatePhase =
  | "idle"
  | "checking"
  | "uptodate"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "onquit"
  | "error";

export interface UpdateState {
  phase: UpdatePhase;
  /** The newer version the last check found. */
  update: AppUpdate | null;
  /** 0..1 while downloading; null when the server did not send a total size. */
  progress: number | null;
  error: string | null;
}

export const updateState = signal<UpdateState>({
  phase: "idle",
  update: null,
  progress: null,
  error: null,
});

/** The version this build was made from (`nsh.json` `"version"`). */
export function currentVersion(): string | null {
  try {
    return appInfo().version ?? null;
  } catch {
    return null;
  }
}

function errorText(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return String(err);
}

/** True while an update operation owns the state; a second action is ignored. */
let busy = false;

function inFlight(phase: UpdatePhase): boolean {
  return phase === "checking" || phase === "downloading" || phase === "installing";
}

/**
 * Asks the configured source for a newer version. `quiet` is the startup check:
 * it says nothing when up to date or when the network fails, and only mentions
 * an available version in a toast.
 */
export async function checkUpdate(options: { quiet?: boolean } = {}) {
  const current = updateState();
  if (busy || inFlight(current.phase)) return;
  busy = true;
  updateState.set({ ...current, phase: "checking", error: null });
  try {
    // The UI is Chinese; ask for Chinese notes when the manifest has them and
    // fall back to the untagged notes otherwise.
    const update = await checkForUpdate({ locale: "zh-CN" });
    if (update) {
      updateState.set({ phase: "available", update, progress: null, error: null });
      if (options.quiet) notify(`发现新版本 v${update.version}，可在设置里更新`, "info");
    } else {
      updateState.set({ phase: "uptodate", update: null, progress: null, error: null });
      if (!options.quiet) notify("已是最新版本", "success");
    }
  } catch (err) {
    const message = errorText(err);
    updateState.set({ phase: "error", update: null, progress: null, error: message });
    if (!options.quiet) notify(`检查更新失败：${message}`, "error");
  } finally {
    busy = false;
  }
}

/** Downloads the version the last check found, reporting progress 0..1. */
export async function downloadUpdateForInstall() {
  const current = updateState();
  const update = current.update;
  if (!update || busy || inFlight(current.phase)) return;
  busy = true;
  updateState.set({ ...current, phase: "downloading", progress: 0, error: null });
  try {
    await downloadUpdate(({ received, total }) => {
      const progress = total && total > 0 ? Math.min(1, received / total) : null;
      updateState.set({ ...updateState(), progress });
    });
    updateState.set({ ...updateState(), phase: "ready", progress: 1, error: null });
  } catch (err) {
    const message = errorText(err);
    updateState.set({ ...updateState(), phase: "error", progress: null, error: message });
    notify(`下载更新失败：${message}`, "error");
  } finally {
    busy = false;
  }
}

/**
 * Installs the downloaded update and restarts the app. The promise settles only
 * on failure, so reaching the catch means the app stays as it was.
 */
export async function installUpdateNow() {
  const current = updateState();
  if (busy || current.phase !== "ready") return;
  busy = true;
  updateState.set({ ...current, phase: "installing", error: null });
  try {
    await installAndRestart();
  } catch (err) {
    const message = errorText(err);
    updateState.set({ ...updateState(), phase: "error", progress: null, error: message });
    notify(`安装更新失败：${message}`, "error");
  } finally {
    busy = false;
  }
}

/** Replaces the app with the downloaded update on the next quit, without restarting. */
export async function installUpdateOnQuit() {
  const current = updateState();
  if (busy || current.phase !== "ready") return;
  busy = true;
  try {
    await installOnQuit();
    updateState.set({ ...updateState(), phase: "onquit", error: null });
    notify("更新将在退出 nshsnap 时安装", "success");
  } catch (err) {
    const message = errorText(err);
    updateState.set({ ...updateState(), phase: "error", progress: null, error: message });
    notify(`安装更新失败：${message}`, "error");
  } finally {
    busy = false;
  }
}

/** Where to get the update by hand (iOS, Android, or an app the user cannot write to). */
export async function openUpdatePage() {
  const update = updateState().update;
  if (!update) return;
  try {
    const result = await openUrl(update.url);
    if (!result.opened) notify("没有能打开下载页的应用", "error");
  } catch (err) {
    notify(`打不开下载页：${errorText(err)}`, "error");
  }
}
