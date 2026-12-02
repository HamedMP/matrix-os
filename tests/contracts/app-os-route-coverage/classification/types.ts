import type { AppOsOperationName } from "@matrix-os/contracts/app-os";

/** `planned` is the project number in specs/2732-app-os-api/spec.md. */
export type RouteClassification = { exposed: AppOsOperationName } | { planned: 2 | 3 | 4 | 5 } | { notForApps: string };
export interface ClassificationGroup { entry: RouteClassification; routes: string[] }

export const exposed = (operation: AppOsOperationName, routes: string[]): ClassificationGroup => ({ entry: { exposed: operation }, routes });
export const planned = (project: 2 | 3 | 4 | 5, routes: string[]): ClassificationGroup => ({ entry: { planned: project }, routes });
export const notForApps = (reason: string, routes: string[]): ClassificationGroup => ({ entry: { notForApps: reason }, routes });
