import { useLayoutEffect, useRef, useState } from "react";
import {
  isHomeRelativeFolderPath, parseStudioListFoldersResult, StudioListFoldersRequestSchema,
  type StudioComputerId, type StudioListFoldersResult,
} from "@matrix-os/contracts/studio";
import type { StudioFolderBrowserBinding, StudioFolderBrowserOpenError } from "./folder-browser-host.js";

export type FolderListing = Extract<StudioListFoldersResult, { status: "ok" }>;

export interface FolderLocation {
  path: string;
  includeHidden: boolean;
  cursor?: string;
}

type DirectoryResult =
  | { status: "ready"; listing: FolderListing }
  | { status: "error"; code: StudioFolderBrowserOpenError; path: string };

const READ_TIMEOUT_MS = 10_000;

export function folderDisplayPath(path: string) {
  return path.startsWith("/") ? path : path ? `~/${path}` : "~";
}

export function parseFolderPathInput(value: string) {
  if (value.length > 4096 || value.startsWith("~//")) return null;
  if (value === "~" || value === "~/") return "";
  const path = value.startsWith("~/") ? value.slice(2) : value;
  return path.replace(/\/+$/, "") || (path.startsWith("/") ? "/" : "");
}

type WriteKind = "opening" | "creating";

export function useFolderBrowserWrite(signalForDirectory: () => AbortSignal, showError: (message: string | null) => void) {
  const pending = useRef<AbortSignal | null>(null);
  const [busy, setBusy] = useState<WriteKind | null>(null);

  function run(kind: WriteKind, write: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const signal = signalForDirectory();
    if (signal.aborted) return;
    pending.current = signal;
    setBusy(kind);
    showError(null);

    void write(signal).catch((failure: unknown) => {
      if (signal.aborted) return;
      console.warn("[studio] Folder action failed:", failure instanceof Error ? failure.name : "UnknownError");
      showError(folderBrowserError(kind === "opening" ? "register_failed" : "unavailable"));
    }).finally(() => {
      if (pending.current !== signal) return;
      pending.current = null;
      if (!signal.aborted) setBusy(null);
    });
  }

  return {
    busy, run,
    reset() {
      pending.current = null;
      setBusy(null);
    },
  };
}

export function folderChild(path: string, name: string) {
  return path ? `${path}/${name}` : name;
}

export function folderParent(path: string) {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
}

export function useFolderDirectory(
  computerId: StudioComputerId,
  binding: StudioFolderBrowserBinding,
  request: AbortSignal,
  location: FolderLocation,
) {
  const lifetime = useRef<AbortController | null>(null);
  const [read, setRead] = useState<{ location: FolderLocation; result: DirectoryResult } | null>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const scoped = AbortSignal.any([controller.signal, request, binding.signal]);
    if (scoped.aborted) return;
    const timeLimit = AbortSignal.timeout(READ_TIMEOUT_MS);
    const signal = AbortSignal.any([scoped, timeLimit]);
    let path = location.path;
    const publish = (result: DirectoryResult) => {
      if (!scoped.aborted) setRead({ location, result });
    };
    const fail = (code: StudioFolderBrowserOpenError) => publish({ status: "error", code, path });
    const onTimeout = () => fail("timeout");
    timeLimit.addEventListener("abort", onTimeout, { once: true });

    async function list() {
      if (path.startsWith("/")) {
        const canonical = await binding.normalizeAbsolutePath?.(path, signal);
        if (signal.aborted) return;
        if (!isHomeRelativeFolderPath(canonical)) { fail("invalid_path"); return; }
        path = canonical;
      }
      const input = StudioListFoldersRequestSchema.safeParse({
        computerId, path,
        ...(location.includeHidden ? { includeHidden: true } : {}),
        ...(location.cursor ? { cursor: location.cursor } : {}),
      });
      if (!input.success) { fail("invalid_path"); return; }
      const payload = await binding.listFolders(input.data, signal);
      if (signal.aborted) return;
      const result = parseStudioListFoldersResult(input.data, payload);
      if (result?.status === "ok") publish({ status: "ready", listing: result });
      else fail(result?.code ?? "target_changed");
    }

    void list().catch((error: unknown) => {
      if (signal.aborted) return;
      console.warn("[studio] Folder listing failed:", error instanceof Error ? error.name : "UnknownError");
      fail("unavailable");
    }).finally(() => timeLimit.removeEventListener("abort", onTimeout));

    return () => {
      controller.abort();
      timeLimit.removeEventListener("abort", onTimeout);
      if (lifetime.current === controller) lifetime.current = null;
    };
  }, [binding, computerId, location, request]);

  return {
    result: read?.location === location ? read.result : null,
    cancel: () => lifetime.current?.abort(),
    signal: () => {
      const current = lifetime.current;
      return current ? AbortSignal.any([current.signal, request, binding.signal]) : AbortSignal.abort();
    },
  };
}

const errors: Record<StudioFolderBrowserOpenError, string> = {
  invalid_request: "This folder request isn’t supported. Choose a folder again.",
  invalid_path: "Enter a folder path within this computer’s home.",
  invalid_cursor: "This folder list has changed. Reload the folder.",
  not_found: "That folder couldn’t be found. Check the path or choose another folder.",
  not_directory: "That path is a file. Choose a folder instead.",
  permission_denied: "Permission denied. Check your access on this computer or choose another folder.",
  forbidden: "You don’t have access to this folder. Choose a folder you can access.",
  ssh_auth_required: "SSH authentication needed. Reconnect in Computers, then try again.",
  offline: "This computer is offline. Reconnect it and try again.",
  timeout: "The folder listing timed out. Try again on this computer.",
  target_changed: "The computer connection changed. Choose the computer again.",
  unavailable: "Folder browsing is unavailable. Check the computer and try again.",
  folder_conflict: "A folder with that name already exists.",
  request_conflict: "This folder changed. Reload it and try again.",
  register_failed: "Couldn’t open this Project. Check that the folder is still available and try again.",
};

export function folderBrowserError(code: StudioFolderBrowserOpenError) {
  return Object.hasOwn(errors, code) ? errors[code] : errors.unavailable;
}
