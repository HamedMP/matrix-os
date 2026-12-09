import { APP_OS_SCOPES, appOsScopeSatisfied, type AppOsScope } from "@matrix-os/contracts/app-os";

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

/** After a revoke: what the app can still do through a broader permission it holds. Null: it has to ask again. */
export function broaderPermissionCopy({ name, scope, held }: { name: string; scope: AppOsScope; held: readonly AppOsScope[] }): string | null {
  const broader = held.find((other) => other !== scope && appOsScopeSatisfied([other], scope));
  return broader
    ? `${APP_OS_SCOPES[scope].title}. ${name} can still do this through “${APP_OS_SCOPES[broader].title}”. Revoke that permission too to stop it.`
    : null;
}
