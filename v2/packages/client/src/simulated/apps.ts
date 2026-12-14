import { FilePath, type ComputerId, type FileErrorCode } from "@mos/contracts";

import {
  AppFolderRequest,
  AppRequest,
  StoreApp,
  type AppError,
  type AppResult,
  type AppsPort,
  type InstalledApp,
} from "../apps/index.ts";
import storeJson from "../apps/catalog.json";
import type { FilesPort } from "../files/port.ts";
import type { WorldSnapshot } from "../index.ts";
import type { TerminalsPort } from "../local/port.ts";

const catalog = StoreApp.array().parse(storeJson);
export const maxInstalledApps = 256;

const fail = (error: AppError) => ({ ok: false, error }) as const;
const ok = <T>(value: T) => ({ ok: true, value }) as const;

const installedStoreApp = (app: StoreApp, computerId: ComputerId): InstalledApp => ({
  kind: "built-in",
  id: app.id,
  name: app.name,
  computerId,
  lastOpenedAt: null,
  sharing: app.sharing,
});

export const defaultApps = (world: WorldSnapshot): readonly InstalledApp[] => {
  const computer = world.computers.find((candidate) => candidate.isThisComputer);
  return computer
    ? catalog
        .filter((app) => app.id === "notes" || app.id === "computers")
        .map((app) => installedStoreApp(app, computer.id))
    : [];
};

const fileError = (error: FileErrorCode): AppError => {
  if (error === "failed" || error === "unavailable") return error;
  return "invalid-folder";
};

const launchFolder = async (files: FilesPort, path: string) => {
  const index = FilePath.safeParse(`${path.replace(/[\\/]$/, "")}/index.html`);
  if (!index.success) return fail("invalid-folder");
  const entry = await files.stat({ path: index.data });
  if (!entry.ok) return fail(fileError(entry.error));
  if (entry.value.kind !== "file" || entry.value.size === 0 || entry.value.mime !== "text/html") {
    return fail("invalid-folder");
  }
  const media = await files.mediaUrl({ path: index.data });
  if (!media.ok) return fail(fileError(media.error));
  const url = media.value.url;
  if (!/^mos-file:\/\/media\/[a-zA-Z0-9_-]+\/index\.html$/.test(url)) return fail("failed");
  return ok({ kind: "folder", url } as const);
};

export const simulatedApps = (
  snapshot: () => WorldSnapshot,
  publish: (apps: readonly InstalledApp[]) => void,
  files: FilesPort,
  terminals: TerminalsPort,
): AppsPort => {
  const computer = (id: ComputerId) => snapshot().computers.find((candidate) => candidate.id === id);
  const here = (id: ComputerId) => computer(id)?.isThisComputer === true;
  const available = (id: ComputerId) =>
    catalog.filter(
      (app) =>
        computer(id) &&
        app.integrations.every(
          (integration) =>
            here(id) &&
            (integration === "files" ? files.availability === "available" : terminals.availability === "desktop"),
        ),
    );
  const canInstallFolder = (id: ComputerId) => here(id) && files.availability === "available";
  const installationError = (id: ComputerId) => {
    const target = computer(id);
    if (!target) return "unavailable";
    if (target.reachability !== "online") return "offline";
    return undefined;
  };
  const installed = () => snapshot().appInstallations ?? [];
  const find = ({ computerId, appId }: AppRequest) =>
    installed().find((app) => app.computerId === computerId && app.id === appId);

  const add = (app: InstalledApp): AppResult<InstalledApp> => {
    const list = installed();
    const existing = list.find(
      (current) =>
        current.computerId === app.computerId &&
        (current.id === app.id || (current.kind === "folder" && app.kind === "folder" && current.path === app.path)),
    );
    if (existing) return ok(existing);
    const error = installationError(app.computerId);
    if (error) return fail(error);
    if (list.length >= maxInstalledApps) return fail("limit");
    publish([...list, app]);
    return ok(app);
  };

  return {
    catalog: available,
    canInstallFolder,
    install: async (request) => {
      const parsed = AppRequest.safeParse(request);
      if (!parsed.success) return fail("invalid");
      const { computerId, appId } = parsed.data;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return fail("offline");
      const app = available(computerId).find((candidate) => candidate.id === appId);
      return app ? add(installedStoreApp(app, computerId)) : fail("unavailable");
    },
    installFolder: async (request) => {
      const parsed = AppFolderRequest.safeParse(request);
      if (!parsed.success) return fail("invalid");
      const { computerId, path } = parsed.data;
      if (!canInstallFolder(computerId)) return fail("unavailable");
      const folder = await files.stat({ path });
      if (!folder.ok) return fail(fileError(folder.error));
      if (folder.value.kind !== "folder") return fail("invalid-folder");
      const launch = await launchFolder(files, folder.value.path);
      if (!launch.ok) return launch;
      return add({
        kind: "folder",
        id: `folder-${crypto.randomUUID()}`,
        computerId,
        name: folder.value.name.trim().slice(0, 80).toWellFormed() || "Local app",
        path: folder.value.path,
        lastOpenedAt: null,
        sharing: { kind: "personal" },
      });
    },
    resolve: async (request) => {
      const parsed = AppRequest.safeParse(request);
      if (!parsed.success) return fail("invalid");
      const app = find(parsed.data);
      if (!app) return fail("not-found");
      const target = computer(app.computerId);
      if (!target) return fail("unavailable");
      if (!target.isThisComputer && target.reachability !== "online") return fail("offline");
      if (app.kind === "folder") {
        return canInstallFolder(app.computerId) ? launchFolder(files, app.path) : fail("unavailable");
      }
      return available(app.computerId).some((candidate) => candidate.id === app.id)
        ? ok({ kind: "built-in", id: app.id })
        : fail("unavailable");
    },
    markOpened: (request) => {
      const app = find(request);
      if (!app) return;
      const lastOpenedAt = new Date().toISOString();
      publish(installed().map((entry) => (entry === app ? { ...entry, lastOpenedAt } : entry)));
    },
    uninstall: (request) => {
      const parsed = AppRequest.safeParse(request);
      if (!parsed.success) return fail("invalid");
      const app = find(parsed.data);
      if (!app) return fail("not-found");
      publish(installed().filter((entry) => entry !== app));
      return ok(app);
    },
  };
};
