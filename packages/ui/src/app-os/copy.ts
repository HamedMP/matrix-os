import { APP_OS_SCOPES, type AppOsScope } from "@matrix-os/contracts/app-os";

const MAX_NAME_CHARS = 80;

/** An installed name is the app author's text: keep it on one short line. */
export function appPermissionName(name: string): string {
  const clean = name.replace(/[\p{C}\p{Z}\s]+/gu, " ").trim();
  const chars = [...clean];
  return chars.length > MAX_NAME_CHARS ? `${chars.slice(0, MAX_NAME_CHARS - 1).join("")}…` : clean || "This app";
}

export interface AppPermissionCopy {
  title: string;
  permission: string;
  warning: string;
  allow: string;
  deny: string;
}

/** Prompt text for every host, native dialogs included. Only the registry and the host's app name feed it. */
export function appPermissionCopy(request: { name: string; scope: AppOsScope }): AppPermissionCopy {
  const { title, warning } = APP_OS_SCOPES[request.scope];
  return { title: `Allow ${appPermissionName(request.name)}?`, permission: title, warning, allow: "Allow", deny: "Don't allow" };
}
