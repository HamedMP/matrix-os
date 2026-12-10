import type { ViewInstallPreview, ViewSummary } from "@matrix-os/contracts/view-registry";
import { AppWindow, LayoutGrid, Link2, Monitor, MoreHorizontal, Network, Palette, Puzzle, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button, Checkbox, ConfirmDialog, Dialog, Field, IconButton, InfoTip, Input, Menu, MenuItem, Pill, Switch, type Glyph,
} from "@matrix-os/studio-ui";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useWorkspace } from "@/platform/workspace";
import { viewLine, viewTag } from "../data/rest-model";
import { Card, Section, SkeletonRows } from "../parts";
import { CardNote, ListRow } from "./rest-parts";

type View = Pick<ViewSummary, "id" | "title" | "icon" | "tier" | "publisher" | "publisherVerified" | "version" | "enabled" | "isDefault" | "permissions" | "state"> & { killReason?: ViewSummary["killReason"] };

const ICONS: Record<string, Glyph> = { studio: LayoutGrid, canvas: Square, desktop: Monitor, "xp-classic": Monitor, win11: Monitor, agents: Network, palette: Palette };

/** DESIGN FIXTURE (`?fixture=figma`, Figma 21.2 `3115:64000`). */
const FIGMA_VIEWS: View[] = [
  { id: "studio", title: "Studio", icon: "studio", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", enabled: true, isDefault: true, permissions: [], state: "ready" },
  { id: "canvas", title: "Canvas", icon: "canvas", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", enabled: true, isDefault: false, permissions: [], state: "ready" },
  { id: "desktop", title: "Desktop", icon: "desktop", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", enabled: true, isDefault: false, permissions: [], state: "ready" },
  { id: "view:matrix.xp-classic", title: "XP Classic", icon: "xp-classic", tier: "first_party", publisher: "Matrix", publisherVerified: true, version: "1.2", enabled: true, isDefault: false, permissions: [], state: "ready" },
  {
    id: "view:nima-dev.agents-first", title: "Agents-first", icon: "agents", tier: "sandboxed", publisher: "nima-dev", publisherVerified: false, version: "1.1", enabled: true, isDefault: false, state: "update_available",
    permissions: [
      { scope: "agents:read", title: "See agents on all computers" }, { scope: "terminals:read", title: "Read terminal output" },
      { scope: "terminals:send", title: "Type into terminals" }, { scope: "windows:open", title: "Open tabs and windows" },
      { scope: "views:state", title: "Save its own layout (up to 256 KB)" },
    ],
  },
];

/**
 * 21.2 Settings · Views & plugins (`3115:64000`): the views this computer offers, on/off, uninstall,
 * and what a sandboxed view may do. Live through the Matrix API (`views.list`, `views.enable`,
 * `views.disable`, `views.uninstall`, `views.install.preview` / `.commit`). Per-scope revoke has no
 * operation yet, so granted permissions are listed without switches (studio-next-gaps.md).
 */
export function ViewsPluginsPage() {
  const client = useClient();
  const fixture = fixtureActive("figma");
  const [views, setViews] = useState<View[] | null>(fixture ? FIGMA_VIEWS : null);
  const [failed, setFailed] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const load = useCallback(async () => {
    try {
      setViews((await client.views.list({})).items);
      setFailed(null);
    } catch (error: unknown) {
      console.warn("[settings] views unavailable", error instanceof Error ? error.message : typeof error);
      setFailed("Couldn't list views. Try again in a moment.");
    }
  }, [client]);

  useEffect(() => {
    if (!fixture) void load();
  }, [fixture, load]);

  const act = async (run: () => Promise<unknown>, title: string) => {
    if (fixture) return;
    try {
      await run();
    } catch (error: unknown) {
      console.warn("[settings] view action failed", error instanceof Error ? error.message : typeof error);
      notify({ tone: "error", title, body: "Try again in a moment." });
    }
    await load();
  };

  const withPermissions = views?.filter((view) => view.tier === "sandboxed" && view.permissions.length > 0) ?? [];
  const focus = withPermissions.find((view) => view.id === selected) ?? withPermissions[0] ?? null;

  return (
    <>
      <div className="flex items-center gap-2">
        <p className="type-body m-0 flex-1 text-text-muted">Built on the Matrix API.</p>
        <Button size="sm" variant="outline" icon={Link2} onClick={() => { if (!fixture) setInstalling(true); }}>Install from URL</Button>
        <Button size="sm" variant="primary" icon={Puzzle} onClick={() => useWorkspace.getState().showRailHome("apps")}>Browse gallery</Button>
      </div>
      <Section title="Installed views" className="mt-7">
        <Card label="Installed views">
          {!views && !failed ? <SkeletonRows count={3} height={61} /> : null}
          {failed && !views ? <CardNote>{failed}</CardNote> : null}
          {views?.map((view) => (
            <ViewRow
              key={view.id}
              view={view}
              onToggle={(on) => void act(() => (on ? client.views.enable({ view: view.id }) : client.views.disable({ view: view.id })), on ? "Couldn't turn the view on" : "Couldn't turn the view off")}
              onUninstall={() => void act(() => client.views.uninstall({ view: view.id }), "Couldn't uninstall the view")}
              onPermissions={() => setSelected(view.id)}
            />
          ))}
        </Card>
      </Section>
      {focus ? (
        <Section
          title={`Permissions · ${focus.title}`}
          description="All actions logged · revoke anytime."
          className="mt-7"
          action={fixture ? undefined : <InfoTip label="About view permissions">To take a permission away, reinstall the view from its URL and leave it off.</InfoTip>}
        >
          <Card label={`Permissions for ${focus.title}`}>
            {focus.permissions.map((permission) => (
              <div key={permission.scope} className="flex min-h-[41px] items-center gap-3 border-b border-border-default px-4 py-2">
                <span className="type-mono-13 text-text-primary">{permission.scope}</span>
                <span className="type-small min-w-0 flex-1 truncate text-text-muted">{permission.title}</span>
                {fixture ? <Switch label={permission.scope} checked={permission.scope !== "terminals:send"} onChange={() => undefined} /> : <Pill tone="neutral">Granted</Pill>}
              </div>
            ))}
          </Card>
        </Section>
      ) : null}
      {installing ? <InstallDialog onClose={() => setInstalling(false)} onInstalled={() => { setInstalling(false); void load(); }} /> : null}
    </>
  );
}

function ViewRow({ view, onToggle, onUninstall, onPermissions }: { view: View; onToggle(on: boolean): void; onUninstall(): void; onPermissions(): void }) {
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const tag = viewTag(view);
  const icon = ICONS[view.icon] ?? AppWindow;
  return (
    <ListRow
      icon={icon}
      className="min-h-[61px]"
      title={<span className="flex items-center gap-2">{view.title}<Pill tone={tag.tone}>{tag.label}</Pill></span>}
      sub={viewLine(view)}
      trail={(
        <>
          {view.isDefault ? <span className="type-body text-text-muted">Default</span> : (
            <Switch label={`${view.title} on`} checked={view.enabled} disabled={view.state === "killed"} onChange={onToggle} />
          )}
          {view.tier !== "builtin" ? (
            <>
              <IconButton ref={more} icon={MoreHorizontal} label={`More for ${view.title}`} onClick={() => setMenu((open) => !open)} />
              <Menu label={`${view.title} actions`} anchor={more} open={menu} onClose={() => setMenu(false)} align="end">
                {view.permissions.length ? <MenuItem onSelect={() => { setMenu(false); onPermissions(); }}>Show permissions</MenuItem> : null}
                {view.tier === "sandboxed" ? <MenuItem destructive onSelect={() => { setMenu(false); setConfirm(true); }}>Uninstall</MenuItem> : null}
                {view.tier === "first_party" ? <MenuItem disabled onSelect={() => undefined}>Ships with Matrix</MenuItem> : null}
              </Menu>
              <ConfirmDialog
                open={confirm}
                title={`Uninstall ${view.title}?`}
                description="Its files are kept for 10 minutes in case you change your mind. Your chats, terminals and apps stay."
                confirmLabel="Uninstall"
                onConfirm={() => { setConfirm(false); onUninstall(); }}
                onCancel={() => setConfirm(false)}
              />
            </>
          ) : null}
        </>
      )}
    />
  );
}

/** B5 install: fetch a prebuilt view from Git, show what it gets, install with only the scopes left on. */
function InstallDialog({ onClose, onInstalled }: { onClose(): void; onInstalled(): void }) {
  const client = useClient();
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<ViewInstallPreview | null>(null);
  const [scopes, setScopes] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const look = async () => {
    const git = url.trim();
    if (!/^https:\/\/\S{4,290}$/.test(git)) { setError("Paste an https Git URL."); return; }
    setBusy(true);
    setError(undefined);
    try {
      const next = await client.views.install.preview({ source: { git } });
      setPreview(next);
      setScopes(Object.fromEntries(next.permissions.map((permission) => [permission.scope, permission.granted ?? !permission.risky])));
    } catch (failure: unknown) {
      console.warn("[settings] view preview failed", failure instanceof Error ? failure.message : typeof failure);
      setError("Couldn't read a view at that URL.");
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      await client.views.install.commit({ previewId: preview.previewId, scopes: Object.entries(scopes).filter(([, on]) => on).map(([scope]) => scope) });
      notify({ tone: "success", title: `${preview.title} installed`, body: "Find it in the view switcher." });
      onInstalled();
    } catch (failure: unknown) {
      console.warn("[settings] view install failed", failure instanceof Error ? failure.message : typeof failure);
      setError("Couldn't install it. The preview may have expired; look again.");
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={preview ? `Install ${preview.title}?` : "Install a view from a URL"}
      description={preview ? `${preview.publisher} · v${preview.version} · ${preview.sha.slice(0, 7)}${preview.update ? ` · replaces v${preview.update.fromVersion}` : ""}` : "Only views from allowed Git hosts install. Nothing changes until you confirm."}
      width={520}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          {preview ? <Button variant="primary" loading={busy} onClick={() => void install()}>Install</Button> : <Button variant="primary" loading={busy} onClick={() => void look()}>Look</Button>}
        </>
      )}
    >
      {preview ? (
        <div className="flex flex-col gap-1.5">
          <span className="type-small text-text-muted">It may:</span>
          {preview.permissions.length === 0 ? <span className="type-small text-text-muted">Nothing beyond showing itself.</span> : null}
          {preview.permissions.map((permission) => (
            <Checkbox key={permission.scope} label={permission.title} checked={scopes[permission.scope] ?? false} onChange={(on) => setScopes((current) => ({ ...current, [permission.scope]: on }))}>
              <span className="type-mono text-text-muted">{permission.scope}</span>{permission.risky ? <Pill tone="needs-you" className="ml-2">Risky</Pill> : null}
            </Checkbox>
          ))}
          {error ? <span className="type-small text-status-failed">{error}</span> : null}
        </div>
      ) : (
        <Field label="Git URL" {...(error ? { error } : {})}>
          {(id) => <Input id={id} value={url} placeholder="https://github.com/you/my-view" maxLength={300} autoFocus onChange={(event) => setUrl(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void look(); }} />}
        </Field>
      )}
    </Dialog>
  );
}
