"use client";

import { useEffect, useState } from "react";
import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient } from "./client.js";

/** Images kept per client as data URLs (no object URLs to revoke); the oldest is dropped past this many. */
export const AVATAR_CACHE_MAX = 64;

interface AvatarCache { urls: Map<string, Promise<string | null>> }
const caches = new WeakMap<ControlTowerClient, AvatarCache>();

function cacheFor(client: ControlTowerClient): AvatarCache {
  let cache = caches.get(client);
  if (!cache) {
    cache = { urls: new Map() };
    caches.set(client, cache);
  }
  return cache;
}

/**
 * The uploaded avatar's image as a data URL (fetched once per etag with the
 * surface's credentials, so Electron Desktop's bearer applies), or null for a
 * generated avatar or while it loads. A failed load falls back to the generated one.
 */
export function loadAvatarUrl(client: ControlTowerClient, employeeId: string, etag: string): Promise<string | null> {
  const { urls } = cacheFor(client);
  const key = `${employeeId}:${etag}`;
  const cached = urls.get(key);
  if (cached) {
    urls.delete(key);
    urls.set(key, cached);
    return cached;
  }
  const pending = client.loadEmployeeAvatar(employeeId, etag).then(
    (blob) => blobToDataUrl(blob),
    (error: unknown) => {
      console.warn("[control-tower] avatar unavailable:", error instanceof Error ? error.name : typeof error);
      urls.delete(key);
      return null;
    },
  );
  urls.set(key, pending);
  while (urls.size > AVATAR_CACHE_MAX) urls.delete(urls.keys().next().value as string);
  return pending;
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => {
      console.warn("[control-tower] avatar could not be read:", reader.error?.name ?? "unknown");
      resolve(null);
    };
    reader.readAsDataURL(blob);
  });
}

export function useEmployeeAvatarSrc(client: ControlTowerClient, employee: Pick<FactoryEmployee, "id" | "avatar">): string | null {
  const etag = employee.avatar.kind === "uploaded" ? employee.avatar.etag : null;
  const [loaded, setLoaded] = useState<{ key: string; src: string | null } | null>(null);
  const key = etag ? `${employee.id}:${etag}` : null;
  useEffect(() => {
    if (!etag || !key) return undefined;
    let alive = true;
    void loadAvatarUrl(client, employee.id, etag).then((src) => { if (alive) setLoaded({ key, src }); });
    return () => { alive = false; };
  }, [client, employee.id, etag, key]);
  return key && loaded?.key === key ? loaded.src : null;
}
