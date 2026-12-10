import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AvailableIntegration, ConnectedIntegration } from "@matrix-os/contracts";
import { BrandLogo, Button, ConfirmDialog, isBrandName, Pill, SearchField } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { appLists, disconnectApp, fetchAvailableApps, fetchConnectedApps, startConnect, waitForConnection } from "../data/connect-apps";
import { openExternal } from "../data/rest-links";
import { useRemote } from "../data/use-remote";
import { Card, Section, SkeletonRows } from "../parts";

/** DESIGN FIXTURE (`?fixture=figma`, 3g.4 `3048:12110`). */
const FIGMA_AVAILABLE: AvailableIntegration[] = [
  { id: "gmail", name: "Gmail", category: "email", description: "Read, label and draft · used by Inbox triage" },
  { id: "github", name: "GitHub", category: "dev", description: "Repos, issues and PRs" },
  { id: "google_calendar", name: "Google Calendar", category: "calendar", description: "Events and availability" },
  { id: "linear", name: "Linear", category: "dev", description: "Issues and projects" },
  { id: "notion", name: "Notion", category: "docs", description: "Pages and databases" },
  { id: "slack", name: "Slack", category: "chat", description: "Channels and DMs" },
];
const FIGMA_CONNECTED: ConnectedIntegration[] = [
  { id: "c1", service: "gmail", accountLabel: "Gmail", accountEmail: null, status: "active", connectedAt: "" },
  { id: "c2", service: "github", accountLabel: "GitHub", accountEmail: null, status: "active", connectedAt: "" },
];

/**
 * 3g.4 Settings · Connect apps (`3048:12110`): search, Connected (Manage → disconnect), Popular
 * (Connect opens the provider's consent page outside Studio and waits for the connection).
 * Live from the Main computer's `/api/integrations*`; when the broker isn't reachable the page says so.
 */
export function ConnectAppsPage() {
  const fixture = fixtureActive("figma");
  const available = useRemote("connect-apps:available", fetchAvailableApps, !fixture);
  const connected = useRemote("connect-apps:connected", fetchConnectedApps, !fixture);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const waiting = useRef<AbortController | null>(null);
  useEffect(() => () => waiting.current?.abort(), []);

  const apps = fixture ? FIGMA_AVAILABLE : available.data ?? [];
  const connections = fixture ? FIGMA_CONNECTED : connected.data ?? [];
  const lists = appLists(apps, connections, query);
  const loading = !fixture && (available.status === "loading" || connected.status === "loading");
  const unreachable = !fixture && !loading && (available.status !== "ready" || connected.status !== "ready");

  const connect = async (app: AvailableIntegration) => {
    if (fixture) return;
    setBusy(app.id);
    waiting.current?.abort();
    const controller = new AbortController();
    waiting.current = controller;
    try {
      const url = await startConnect(app.id);
      openExternal(url);
      notify({ id: "connect-app", tone: "info", title: `Finish connecting ${app.name}`, body: "Approve access in the page that opened. This updates by itself." });
      const done = await waitForConnection(app.id, connections, controller.signal);
      if (done) {
        await connected.reload();
        notify({ id: "connect-app", tone: "success", title: `${app.name} is connected` });
      } else if (!controller.signal.aborted) {
        notify({ id: "connect-app", tone: "warning", title: `${app.name} isn't connected yet`, body: "If you approved it, it shows here in a moment." });
      }
    } catch (error: unknown) {
      console.warn("[settings] connect failed", app.id, error instanceof Error ? error.message : typeof error);
      notify({ id: "connect-app", tone: "error", title: `Couldn't connect ${app.name}`, body: "Try again in a moment." });
    } finally {
      if (waiting.current === controller) setBusy(null);
    }
  };

  const disconnect = async () => {
    if (!removing) return;
    const target = removing;
    setRemoving(null);
    try {
      await disconnectApp(target.id);
      await connected.reload();
      notify({ tone: "success", title: `${target.name} is disconnected` });
    } catch (error: unknown) {
      console.warn("[settings] disconnect failed", error instanceof Error ? error.message : typeof error);
      notify({ tone: "error", title: `Couldn't disconnect ${target.name}`, body: "Try again in a moment." });
    }
  };

  return (
    <>
      <SearchField shortcut="" placeholder={apps.length ? `Search ${apps.length} apps` : "Search apps"} aria-label="Search apps" value={query} onChange={(event) => setQuery(event.target.value.slice(0, 60))} className="h-7" />
      <Section title="Connected" className="mt-6">
        <Card label="Connected">
          {loading ? <SkeletonRows count={2} height={57} /> : null}
          {unreachable ? <p className="type-small m-0 px-4 py-3.5 text-text-muted">Connect apps isn't reachable on this computer yet. It retries by itself.</p> : null}
          {!loading && !unreachable && lists.connected.length === 0 ? <p className="type-small m-0 px-4 py-3.5 text-text-muted">{query ? "No connected app matches." : "Nothing connected yet."}</p> : null}
          {lists.connected.map(({ app, connection }) => (
            <AppRow key={connection.id} app={app} line={connection.accountEmail ?? app.description ?? connection.accountLabel}>
              <Pill tone="done">Connected</Pill>
              <Button size="sm" variant="ghost" onClick={() => { if (!fixture) setRemoving({ id: connection.id, name: app.name }); }}>Manage</Button>
            </AppRow>
          ))}
        </Card>
      </Section>
      <Section title={query ? "Results" : "Popular"} className="mt-7">
        <Card label={query ? "Results" : "Popular"}>
          {loading ? <SkeletonRows count={4} height={57} /> : null}
          {!loading && lists.popular.length === 0 ? <p className="type-small m-0 px-4 py-3.5 text-text-muted">{query ? `No app matches “${query.trim()}”.` : unreachable ? "The app list shows once Connect apps is reachable." : "Every app is connected."}</p> : null}
          {lists.popular.map((app) => (
            <AppRow key={app.id} app={app} line={app.description ?? app.category}>
              <Button size="sm" variant="outline" loading={busy === app.id} disabled={Boolean(busy) && busy !== app.id} onClick={() => void connect(app)}>Connect</Button>
            </AppRow>
          ))}
        </Card>
      </Section>
      <ConfirmDialog
        open={removing !== null}
        title={`Disconnect ${removing?.name ?? "this app"}?`}
        description="Agents and apps stop using it. You can connect it again any time."
        confirmLabel="Disconnect"
        onConfirm={() => void disconnect()}
        onCancel={() => setRemoving(null)}
      />
    </>
  );
}

function AppRow({ app, line, children }: { app: AvailableIntegration; line: string; children: ReactNode }) {
  const brand = app.id.replace(/_/g, "");
  return (
    <div className="flex h-[57px] items-center gap-3 border-b border-border-default px-4">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border-default bg-surface-base">
        {/* Shipped logos only: remote logo URLs would leak a request to a third party from Settings. */}
        {isBrandName(brand) ? <BrandLogo brand={brand} size={16} /> : <span className="type-caption-medium text-text-primary">{app.name.slice(0, 1).toUpperCase()}</span>}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-body-medium truncate text-text-primary">{app.name}</span>
        <span className="type-small truncate text-text-muted">{line}</span>
      </span>
      <span className="flex items-center gap-2">{children}</span>
    </div>
  );
}
