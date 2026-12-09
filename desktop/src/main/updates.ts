import type { VerifiedDesktopPreviewContext } from "./preview-pair-context";
// Auto-update (FR-091): packaged builds download in the background. Once the
// update is ready, the renderer offers the explicit restart-and-install action.
import { app } from "electron";
import {
  DesktopReleaseNotesSchema,
  DesktopUpdateVersionSchema,
  MAX_DESKTOP_RELEASE_NOTES_LENGTH,
  type DesktopReleaseNotes,
  type DesktopUpdateSnapshot,
  type DesktopUpdateStatus,
} from "../shared/desktop-update";
import { resolveUpdateFeedConfig } from "./update-config";

export type UpdateStatus = DesktopUpdateStatus;

interface UpdateEvents {
  drainForUpdate?: () => Promise<void> | undefined;
  resumeAfterUpdateFailure?: () => void;
  onAvailable: (version: string) => void;
  onReady: (version: string) => void;
  onStateChanged?: (snapshot: DesktopUpdateSnapshot) => void;
  onReleaseReady?: (release: DesktopReleaseNotes) => Promise<void> | void;
  /** Linux: the update replaced the running AppImage under a new name; runs before the relaunch. */
  onAppImageRenamed?: (path: string) => void;
}

const UPDATER_EVENT_NAMES = [
  "update-available",
  "download-progress",
  "update-downloaded",
  "update-not-available",
  "error",
  "appimage-filename-updated",
] as const;

type ElectronAutoUpdater = typeof import("electron-updater")["autoUpdater"];

interface ElectronUpdaterModuleNamespace {
  autoUpdater?: unknown;
  default?: unknown;
}

export interface Updater {
  check(): Promise<void>;
  install(): Promise<boolean>;
  isInstallStarted(): boolean;
  snapshot(): DesktopUpdateSnapshot;
  status(): UpdateStatus;
}

function hasAutoUpdaterShape(value: unknown): value is ElectronAutoUpdater {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.checkForUpdates === "function" &&
    typeof candidate.quitAndInstall === "function" &&
    typeof candidate.setFeedURL === "function" &&
    typeof candidate.removeAllListeners === "function" &&
    typeof candidate.once === "function" &&
    typeof candidate.on === "function"
  );
}

async function loadAutoUpdater(): Promise<ElectronAutoUpdater> {
  const updaterModule = await import("electron-updater") as ElectronUpdaterModuleNamespace;
  const directAutoUpdater = "autoUpdater" in updaterModule
    ? updaterModule.autoUpdater
    : undefined;
  const defaultExport = "default" in updaterModule
    ? updaterModule.default
    : undefined;
  const defaultAutoUpdater = defaultExport && typeof defaultExport === "object"
    ? (defaultExport as Record<string, unknown>).autoUpdater
    : undefined;
  const autoUpdater = directAutoUpdater ?? defaultAutoUpdater;
  if (!hasAutoUpdaterShape(autoUpdater)) {
    throw new Error("Desktop updater module is unavailable");
  }
  return autoUpdater;
}

function readVersion(info: unknown): string | null {
  if (!info || typeof info !== "object") return null;
  const parsed = DesktopUpdateVersionSchema.safeParse((info as { version?: unknown }).version);
  return parsed.success ? parsed.data : null;
}

function releaseNotesText(value: unknown): string {
  let notes = "";
  if (typeof value === "string") {
    notes = value;
  } else if (Array.isArray(value)) {
    notes = value
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (!entry || typeof entry !== "object") return "";
        const note = (entry as { note?: unknown }).note;
        return typeof note === "string" ? note : "";
      })
      .filter(Boolean)
      .join("\n\n");
  }

  const fallback = "This update includes the latest improvements and fixes.";
  return (notes.trim() || fallback).slice(0, MAX_DESKTOP_RELEASE_NOTES_LENGTH);
}

function readRelease(info: unknown, version: string): DesktopReleaseNotes {
  const candidate = info && typeof info === "object" ? info as {
    releaseDate?: unknown;
    releaseNotes?: unknown;
  } : {};
  const releaseDate = typeof candidate.releaseDate === "string"
    ? candidate.releaseDate
    : undefined;
  const parsed = DesktopReleaseNotesSchema.safeParse({
    version,
    ...(releaseDate ? { releaseDate } : {}),
    notes: releaseNotesText(candidate.releaseNotes),
  });
  if (parsed.success) return parsed.data;
  return { version, notes: releaseNotesText(candidate.releaseNotes) };
}

export function createUpdater(events: UpdateEvents, options: { previewContext?: VerifiedDesktopPreviewContext } = {}): Updater {
  let current: DesktopUpdateSnapshot = { status: "disabled" };
  let activeAutoUpdater: ElectronAutoUpdater | null = null;
  let pendingReleaseSave: Promise<void> | null = null;
  let installStarted = false;
  let installPending = false;
  let checkInFlight = false;
  let verifiedVersion: string | null = null;
  const feed = options.previewContext ? { enabled: false as const } : resolveUpdateFeedConfig(process.env, app.isPackaged);

  const setSnapshot = (next: DesktopUpdateSnapshot): void => {
    current = next;
    events.onStateChanged?.({ ...current });
  };

  const updater: Updater = {
    async check() {
      if (!feed.enabled) {
        setSnapshot({ status: "disabled" });
        return;
      }
      if (checkInFlight || installStarted) {
        return;
      }
      if (current.status === "downloading") {
        return;
      }

      const staged = current.status === "ready" ? current : null;
      checkInFlight = true;
      verifiedVersion = null;
      setSnapshot({ status: "checking" });
      try {
        const autoUpdater = await loadAutoUpdater();
        activeAutoUpdater = autoUpdater;
        autoUpdater.autoDownload = staged === null;
        autoUpdater.autoInstallOnAppQuit = false;
        autoUpdater.allowPrerelease = feed.allowPrerelease;
        autoUpdater.setFeedURL({
          provider: "generic",
          url: feed.url,
          channel: feed.channel === "stable" ? "latest" : feed.channel,
        });
        for (const eventName of UPDATER_EVENT_NAMES) {
          autoUpdater.removeAllListeners(eventName);
        }
        autoUpdater.once("update-available", (info) => {
          const version = readVersion(info);
          if (!version) {
            setSnapshot({ status: "error" });
            return;
          }
          // electron-updater reads autoDownload after emitting this event.
          // Reuse the staged bytes only when this fresh manifest names them.
          if (staged?.version === version) return;
          autoUpdater.autoDownload = true;
          setSnapshot({ status: "downloading", version, progress: 0 });
          events.onAvailable(version);
        });
        autoUpdater.on("download-progress", (progress) => {
          if (current.status !== "downloading") return;
          const rawPercent = Number(progress.percent);
          const percent = Number.isFinite(rawPercent)
            ? Math.min(100, Math.max(0, rawPercent))
            : current.progress ?? 0;
          setSnapshot({ ...current, progress: percent });
        });
        autoUpdater.once("update-downloaded", (info) => {
          const version = readVersion(info);
          if (!version) {
            setSnapshot({ status: "error" });
            return;
          }
          const release = readRelease(info, version);
          const saveRelease = async () => {
            try {
              await events.onReleaseReady?.(release);
            } catch (err: unknown) {
              console.warn(
                "[updates] could not persist release notes:",
                err instanceof Error ? err.message : String(err),
              );
            }
          };
          pendingReleaseSave = pendingReleaseSave ? pendingReleaseSave.then(saveRelease) : saveRelease();
          setSnapshot({ status: "ready", version, progress: 100, release });
          events.onReady(version);
        });
        autoUpdater.once("update-not-available", () => {
          console.info("[updates] update check completed: up to date");
          setSnapshot({ status: "up-to-date" });
        });
        autoUpdater.once("error", (err) => {
          console.warn(
            "[updates] download failed:",
            err instanceof Error ? err.message : String(err),
          );
          setSnapshot({ status: "error" });
        });
        autoUpdater.on("appimage-filename-updated", (path) => events.onAppImageRenamed?.(path));
        const result = await autoUpdater.checkForUpdates();
        verifiedVersion = readVersion(result?.updateInfo);
        if (staged?.version === verifiedVersion && current.status === "checking") {
          setSnapshot(staged);
        }
        // Download completion is asynchronous relative to the manifest check.
        void result?.downloadPromise?.catch((error: unknown) => {
          console.warn("[updates] background download failed:", error instanceof Error ? error.message : String(error));
          if (current.status === "downloading") setSnapshot({ status: "error" });
        });
      } catch (err: unknown) {
        console.warn(
          "[updates] check failed:",
          err instanceof Error ? err.message : String(err),
        );
        setSnapshot({ status: "error" });
      } finally {
        checkInFlight = false;
      }
    },
    async install() {
      if (current.status !== "ready" || installStarted || installPending || checkInFlight) return false;
      installPending = true;
      try {
        await updater.check();
        if (current.status !== "ready" || !verifiedVersion || current.version !== verifiedVersion) return false;
        installStarted = true;
        await pendingReleaseSave;
        const installable = activeAutoUpdater ?? await loadAutoUpdater();
        activeAutoUpdater = installable;
        await events.drainForUpdate?.();
        installable.quitAndInstall(false, true);
        return true;
      } catch (error: unknown) {
        events.resumeAfterUpdateFailure?.();
        installStarted = false;
        throw error;
      } finally {
        installPending = false;
      }
    },
    isInstallStarted: () => installStarted,
    snapshot: () => ({ ...current }),
    status: () => current.status,
  };

  return updater;
}
