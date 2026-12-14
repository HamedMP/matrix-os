import type { ComputerId } from "@mos/contracts";

import type {
  AppFolderRequest,
  AppRequest,
  AppResult,
  AppRuntime,
  InstalledApp,
  StoreApp,
} from "../../../contracts/src/apps.ts";

export * from "../../../contracts/src/apps.ts";

export type AppsPort = {
  readonly catalog: (computerId: ComputerId) => readonly StoreApp[];
  readonly canInstallFolder: (computerId: ComputerId) => boolean;
  readonly install: (request: AppRequest) => Promise<AppResult<InstalledApp>>;
  readonly installFolder: (request: AppFolderRequest) => Promise<AppResult<InstalledApp>>;
  readonly resolve: (request: AppRequest) => Promise<AppResult<AppRuntime>>;
  readonly markOpened: (request: AppRequest) => void;
  readonly uninstall: (request: AppRequest) => AppResult<InstalledApp>;
};

export const appsOn = (installed: readonly InstalledApp[] | undefined, computerId: ComputerId | undefined) =>
  installed?.filter((app) => app.computerId === computerId) ?? [];
