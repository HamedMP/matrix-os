import { APP_OS_SCOPES, type AppOsScope } from "@matrix-os/contracts/app-os";

export interface AppPermissionCopy {
  title: string;
  permission: string;
  warning: string;
  note: string;
  allow: string;
  deny: string;
}

/** Prompt text for every host, native dialogs included. Only the registry and the host's app name, which went through `appOsDisplayName`, feed it. */
export function appPermissionCopy(request: { name: string; scope: AppOsScope }): AppPermissionCopy {
  const { title, warning } = APP_OS_SCOPES[request.scope];
  return {
    title: `Allow ${request.name}?`, permission: title, warning,
    note: "You can revoke this later in Settings, under App permissions.", allow: "Allow", deny: "Don't allow",
  };
}
