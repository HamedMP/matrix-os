/**
 * `apps.list` and `apps.open`, backed by `apps.ts` `listApps` (spec 2797 →
 * Operations to add). `apps.open` is a host operation: the gateway only
 * confirms the app is installed, then the host opens its window or view.
 */
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import { listApps } from "../../apps.js";
import { OpError, type CallHandler } from "./types.js";

const SLUG = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export interface AppsPort {
  list(): Promise<ReadonlyArray<{ slug?: string; file?: string; name: string; description?: string; category?: string }>>;
}

export function appsFromHome(homePath: string): AppsPort {
  return { list: () => listApps(homePath) };
}

function rows(apps: Awaited<ReturnType<AppsPort["list"]>>) {
  return apps.flatMap((app) => {
    const slug = app.slug ?? app.file?.replace(/\.html$/, "");
    if (!slug || !SLUG.test(slug)) return [];
    return [{
      slug,
      name: app.name.slice(0, 120),
      description: (app.description ?? "").slice(0, 500),
      category: (app.category ?? "").slice(0, 60),
    }];
  });
}

export function appsOperations(port: AppsPort | undefined): Record<string, CallHandler> {
  const apps = () => {
    if (!port) throw new OpError("unavailable");
    return port.list();
  };
  return {
    "apps.list": {
      kind: "call",
      run: async () => rows(await apps()).slice(0, 500),
    },
    "apps.open": {
      kind: "call",
      run: async (input: AppOsInput<"apps.open">) => {
        if (!rows(await apps()).some((app) => app.slug === input.slug)) throw new OpError("not_found");
        return { ok: true };
      },
    },
  };
}
