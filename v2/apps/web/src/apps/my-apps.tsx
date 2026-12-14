import type { AppsPort, InstalledApp, StoreApp } from "@mos/client";
import type { Computer } from "@mos/contracts";
import { AppActionMenu, type AppAction } from "@mos/ui/components/app-action-menu";
import { Button } from "@mos/ui/components/button";
import { Kbd } from "@mos/ui/components/kbd";
import { Select } from "@mos/ui/components/select";
import { StateMessage } from "@mos/ui/components/state-message";
import { Tag } from "@mos/ui/components/tag";
import { AppWindow, FolderPlus, Info, LayoutGrid, Monitor, Store, Trash2 } from "lucide-react";
import { Fragment, useState } from "react";

import { AppArtwork, appErrorCopy, integrationCopy, lastOpenedLabel, sharingLabel } from "./app-presentation";
import { LocalAppFolder } from "./local-app-folder";

export const MyApps = ({
  apps,
  computer,
  installed,
  catalog,
  onOpenApp,
  onStore,
  onDetails,
}: {
  readonly apps: AppsPort;
  readonly computer: Computer;
  readonly installed: readonly InstalledApp[];
  readonly catalog: readonly StoreApp[];
  readonly onOpenApp: (app: InstalledApp) => void;
  readonly onStore: () => void;
  readonly onDetails: (app: StoreApp) => void;
}) => {
  const [sort, setSort] = useState<"recent" | "name">("recent");
  const [addFolder, setAddFolder] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const [error, setError] = useState("");
  const byName = (a: InstalledApp, b: InstalledApp) => a.name.localeCompare(b.name);
  const ordered = installed.toSorted(
    sort === "name" ? byName : (a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? "") || byName(a, b),
  );
  const remove = (app: InstalledApp) => {
    const result = apps.uninstall({ computerId: app.computerId, appId: app.id });
    if (result.ok) setConfirm(undefined);
    else setError(appErrorCopy(result.error));
  };
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-small text-muted-foreground">
          <Monitor className="size-4" />
          {installed.length} {installed.length === 1 ? "app" : "apps"} on {computer.name}
        </p>
        {apps.canInstallFolder(computer.id) ? (
          <Button title="Add app folder · ↵" aria-expanded={addFolder} onClick={() => setAddFolder(!addFolder)}>
            <FolderPlus />
            Add app folder
          </Button>
        ) : null}
      </header>
      {addFolder ? <LocalAppFolder apps={apps} computerId={computer.id} onClose={() => setAddFolder(false)} /> : null}
      {installed.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-heading">Installed on {computer.name}</h1>
            <Select
              label="Sort installed apps"
              hideLabel
              variant="chip"
              options={[
                { value: "recent", label: "Sort: last opened" },
                { value: "name", label: "Sort: name" },
              ]}
              value={sort}
              onValueChange={setSort}
            />
          </div>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-left">
              <thead className="border-b border-border bg-muted text-caption text-muted-foreground">
                <tr>
                  <th scope="col" className="w-3/10 px-4 py-2 font-medium">
                    App
                  </th>
                  <th scope="col" className="w-2/10 px-4 py-2 font-medium">
                    Integrations
                  </th>
                  <th scope="col" className="w-2/10 px-4 py-2 font-medium">
                    Shared
                  </th>
                  <th scope="col" className="w-2/10 px-4 py-2 font-medium whitespace-nowrap">
                    Last opened
                  </th>
                  <th scope="col" className="px-4 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {ordered.map((app) => {
                  const storeApp = catalog.find((entry) => entry.id === app.id);
                  const actions: AppAction[] = [{ label: "Open", icon: <AppWindow />, run: () => onOpenApp(app) }];
                  if (storeApp)
                    actions.push({
                      label: "Integrations and permissions",
                      icon: <Info />,
                      run: () => onDetails(storeApp),
                    });
                  actions.push({
                    label: "Uninstall",
                    icon: <Trash2 />,
                    danger: true,
                    run: () => {
                      setError("");
                      setConfirm(app.id);
                    },
                  });
                  return (
                    <Fragment key={app.id}>
                      <tr className="hover:bg-muted">
                        <th scope="row" className="px-4 py-2 font-medium">
                          <div className="flex min-w-32 items-center gap-3">
                            <span className="grid size-7 shrink-0 place-items-center text-muted-foreground">
                              <AppArtwork app={app} />
                            </span>
                            <div>
                              <p>{app.name}</p>
                              <p className="text-caption font-normal text-muted-foreground">
                                {app.kind === "folder" ? "Local folder" : "Matrix"}
                              </p>
                            </div>
                          </div>
                        </th>
                        <td className="px-4 py-2 text-small text-muted-foreground">
                          {storeApp?.integrations.map((integration) => integrationCopy[integration].name).join(", ") ||
                            "None needed"}
                        </td>
                        <td className="px-4 py-2 text-small">
                          {app.sharing.kind === "personal" ? <Tag>Only you</Tag> : sharingLabel(app.sharing)}
                        </td>
                        <td className="px-4 py-2 text-small text-muted-foreground whitespace-nowrap">
                          {lastOpenedLabel(app.lastOpenedAt)}
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex justify-end gap-3">
                            <Button variant="ghost" title={`Open ${app.name} · ↵`} onClick={() => onOpenApp(app)}>
                              Open
                            </Button>
                            <AppActionMenu name={app.name} actions={actions} />
                          </div>
                        </td>
                      </tr>
                      {confirm === app.id ? (
                        <tr>
                          <td colSpan={5} className="bg-muted p-3">
                            <form
                              aria-label={`Uninstall ${app.name}`}
                              className="flex flex-wrap items-center justify-between gap-3"
                              onSubmit={(event) => event.preventDefault()}
                              onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                  event.stopPropagation();
                                  setConfirm(undefined);
                                }
                                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  remove(app);
                                }
                              }}
                            >
                              <div>
                                <p className="font-medium">
                                  Uninstall {app.name} on {computer.name}?
                                </p>
                                <p className="text-small text-muted-foreground">
                                  Its entry is removed from this computer’s Apps list. Your files and app data stay
                                  here.
                                </p>
                                {error ? (
                                  <p role="alert" className="text-small text-status-failed-text">
                                    {error}
                                  </p>
                                ) : null}
                              </div>
                              <div className="flex gap-2">
                                <Button autoFocus type="button" onClick={() => setConfirm(undefined)}>
                                  Cancel <Kbd>Esc</Kbd>
                                </Button>
                                <Button
                                  type="button"
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey)
                                      event.preventDefault();
                                  }}
                                  onClick={() => remove(app)}
                                >
                                  <span className="text-destructive">Uninstall</span>
                                  <Kbd>⌘↵</Kbd>
                                </Button>
                              </div>
                            </form>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <StateMessage
          title="No apps installed"
          body="Apps you add on this computer appear here."
          icon={<LayoutGrid />}
          action={
            <Button variant="primary" title="Browse Matrix Store · ↵" onClick={onStore}>
              <Store />
              Browse Matrix Store
            </Button>
          }
        />
      )}
    </div>
  );
};
