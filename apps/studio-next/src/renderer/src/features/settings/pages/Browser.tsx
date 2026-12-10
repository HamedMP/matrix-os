import { Cloud, Laptop, Server } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button, GlyphIcon, PageTabs, SegmentedControl, Select, SettingsRow, Switch, type SelectOption } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { SettingsRequestError } from "../data/api";
import {
  accessCaption, browserApi, formatBytes, preapprovalSummary,
  type BrowserAccess, type BrowserAccessList, type BrowserPreferences, type BrowserSettings, type PreapprovalGroup,
} from "../data/browser";
import { useRemote } from "../data/use-remote";
import { Card, Section, SkeletonRows } from "../parts";

type Tab = "profiles" | "routing" | "agent-access" | "downloads";
const TABS: { value: Tab; label: string }[] = [
  { value: "profiles", label: "Profiles" }, { value: "routing", label: "Routing" }, { value: "agent-access", label: "Agent access" }, { value: "downloads", label: "Downloads" },
];

/** FIXTURE (`?fixture=figma`): the rows drawn in 20.7 and 84.16. */
const FIX_SETTINGS: BrowserSettings = {
  profiles: [
    { computerId: "computer:this-mac", computerName: "This Mac", kind: "local", profile: "personal", signIns: 42, bytes: 1.2e9 },
    { computerId: "computer:primary", computerName: "Main computer", kind: "cloud", profile: "main", signIns: 12, bytes: 380e6 },
    { computerId: "computer:build", computerName: "build-server", kind: "ssh", profile: "build", signIns: 3, bytes: 90e6 },
  ],
  preferences: { defaultRoute: "project", onRouteLost: "ask", allowStreamed: true, agentsCanDrive: true, saveDownloadsTo: "routing", revision: 0 },
};
const FIX_ACCESS: BrowserAccessList = {
  mode: "risky",
  computers: [
    { computerId: "computer:primary", computerName: "Main computer", computerKind: "Starter", state: "allowed", mode: "risky", windowsInUse: 2, windowCap: 2, queued: 1, revision: 1 },
    { computerId: "computer:build", computerName: "build-server", computerKind: "Builder", state: "allowed", mode: "risky", windowsInUse: 1, windowCap: 4, revision: 1 },
    { computerId: "computer:old-laptop", computerName: "old-laptop", computerKind: "Your machine (8 GB)", state: "denied", mode: "risky", windowsInUse: 0, windowCap: 1, online: false, revision: 1 },
  ],
};
const FIX_PRE: { groups: PreapprovalGroup[] } = {
  groups: [
    { rabbitId: "pixel", routineId: "lighthouse", rabbitName: "Pixel", routineName: "Weekly Lighthouse", items: [{ origin: "web.dev", actionClass: "submit" }, { origin: "vercel.com", actionClass: "download" }] },
  ],
};

function initialTab(): Tab {
  const tab = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("tab");
  return TABS.some((candidate) => candidate.value === tab) ? (tab as Tab) : "profiles";
}

/**
 * Settings › Browser: 20.7 (`3114:64281`) profiles, routing and downloads, and 84.16 (`3285:212360`)
 * agent access, as one tab strip. Real data: `browser.settings.*`, `browser.agentAccess.*` and
 * `browser.preapprovals.*` on the Main computer.
 */
export function BrowserPage() {
  const [tab, setTab] = useState<Tab>(initialTab);
  return (
    <div className="flex flex-col gap-6">
      <PageTabs<Tab> label="Browser settings" value={tab} tabs={TABS} onChange={(next) => setTab(next)} />
      {tab === "agent-access" ? <AgentAccess /> : <SettingsTabs tab={tab} />}
    </div>
  );
}

const ROUTES: SelectOption<BrowserPreferences["defaultRoute"]>[] = [
  { value: "project", label: "Project computer" }, { value: "this_mac", label: "This computer" }, { value: "ask", label: "Ask each time" },
];
const LOST: SelectOption<BrowserPreferences["onRouteLost"]>[] = [{ value: "ask", label: "Stop and ask" }, { value: "this_mac", label: "Open on this computer" }];
const DOWNLOADS: SelectOption<BrowserPreferences["saveDownloadsTo"]>[] = [{ value: "routing", label: "The routing computer" }, { value: "this_mac", label: "This computer" }];

function SettingsTabs({ tab }: { tab: Exclude<Tab, "agent-access"> }) {
  const fixture = fixtureActive("figma");
  const remote = useRemote("browser-settings", browserApi.settings, !fixture);
  const data = fixture ? FIX_SETTINGS : remote.data;
  const [busy, setBusy] = useState(false);

  const change = async (patch: Partial<Omit<BrowserPreferences, "revision">>) => {
    if (!data || busy) return;
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    setBusy(true);
    remote.set({ ...data, preferences: { ...data.preferences, ...patch } });
    try {
      const preferences = await browserApi.setPreferences(data.preferences.revision, patch);
      remote.set({ ...data, preferences });
    } catch (error: unknown) {
      remote.set(data);
      const conflict = error instanceof SettingsRequestError && (error.status === 409 || error.code === "conflict" || error.code === "stale_revision");
      if (conflict) void remote.reload();
      notify({ id: "browser-prefs", tone: "error", title: "Couldn't save", body: conflict ? "Changed in another window. Showing the latest." : "Try again in a moment." });
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <Placeholder status={remote.status} what="browser settings" />;
  const prefs = data.preferences;

  if (tab === "profiles") {
    return (
      <Section title="Profiles per computer" description="Cookies stay on each computer · profiles isolated.">
        <Card label="Profiles per computer">
          {data.profiles.length === 0 ? <p className="type-small m-0 px-4 py-3.5 text-text-muted">No browser profiles yet. One appears when a computer opens its first tab.</p> : null}
          {data.profiles.map((profile) => (
            <div key={profile.computerId} className="flex min-h-[60px] items-center gap-3 border-b border-border-default px-4 py-2.5">
              <GlyphIcon glyph={profile.kind === "local" ? Laptop : profile.kind === "ssh" ? Server : Cloud} size={16} className="shrink-0 text-text-muted" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="type-body-medium truncate text-text-primary">{profile.computerName ?? profile.computerId}</span>
                {profile.profile ? <span className="type-small truncate text-text-muted">{`Profile “${profile.profile}”`}</span> : null}
              </span>
              <span className="type-small shrink-0 text-text-muted">
                {[`${profile.signIns ?? 0} sign-in${profile.signIns === 1 ? "" : "s"}`, formatBytes(profile.bytes)].filter(Boolean).join(" · ")}
              </span>
            </div>
          ))}
        </Card>
      </Section>
    );
  }
  if (tab === "routing") {
    return (
      <Section title="Routing">
        <Card label="Routing">
          <SettingsRow title="Default route for new tabs" description="Tabs opened from a project use that project's computer." control={<Select label="Default route for new tabs" value={prefs.defaultRoute} options={ROUTES} onChange={(defaultRoute) => void change({ defaultRoute })} />} />
          <SettingsRow title="When a route is lost" description="Matrix never switches networks silently." control={<Select label="When a route is lost" value={prefs.onRouteLost} options={LOST} onChange={(onRouteLost) => void change({ onRouteLost })} />} />
          <SettingsRow title="Allow streamed tabs" description="For tabs that must live on the computer." control={<Switch label="Allow streamed tabs" checked={prefs.allowStreamed} onChange={(allowStreamed) => void change({ allowStreamed })} />} />
          <SettingsRow title="Agents can open and drive tabs" description="You can always watch and take control." control={<Switch label="Agents can open and drive tabs" checked={prefs.agentsCanDrive} onChange={(agentsCanDrive) => void change({ agentsCanDrive })} />} />
        </Card>
      </Section>
    );
  }
  return (
    <Section title="Downloads">
      <Card label="Downloads">
        <SettingsRow title="Save downloads to" control={<Select label="Save downloads to" value={prefs.saveDownloadsTo} options={DOWNLOADS} onChange={(saveDownloadsTo) => void change({ saveDownloadsTo })} />} />
      </Card>
    </Section>
  );
}

/** 84.16 Agent access: computers, the shared approval mode, routine pre-approvals, fixed egress rules. */
function AgentAccess() {
  const fixture = fixtureActive("figma");
  const access = useRemote("browser-access", browserApi.access, !fixture);
  const pre = useRemote("browser-preapprovals", browserApi.preapprovals, !fixture);
  const list = fixture ? FIX_ACCESS : access.data;
  const groups = (fixture ? FIX_PRE : pre.data)?.groups ?? [];
  const [pending, setPending] = useState<string | null>(null);

  const fail = (error: unknown, title: string) => {
    console.warn("[settings] browser access write failed", error instanceof Error ? error.message : typeof error);
    notify({ id: "browser-access", tone: "error", title, body: error instanceof SettingsRequestError && error.status === 403 ? "Only the owner can change this, from their own session." : "Try again in a moment." });
  };

  const toggle = async (row: BrowserAccess, allowed: boolean) => {
    if (!list || pending) return;
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    setPending(row.computerId);
    try {
      const saved = await browserApi.setAccess(row, allowed, list.mode);
      access.set({ ...list, computers: list.computers.map((candidate) => candidate.computerId === saved.computerId ? saved : candidate) });
    } catch (error: unknown) {
      void access.reload();
      fail(error, `Couldn't change ${row.computerName ?? "this computer"}`);
    } finally {
      setPending(null);
    }
  };

  const setMode = async (mode: BrowserAccess["mode"]) => {
    if (!list) return;
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    access.set({ ...list, mode });
    try { access.set(await browserApi.setMode(mode)); } catch (error: unknown) { access.set(list); fail(error, "Couldn't change when agents ask"); }
  };

  const revoke = async (group: PreapprovalGroup) => {
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    setPending(`${group.rabbitId}/${group.routineId}`);
    try { pre.set(await browserApi.revoke(group)); notify({ tone: "success", title: `Revoked ${group.routineName}` }); }
    catch (error: unknown) { fail(error, "Couldn't revoke"); }
    finally { setPending(null); }
  };

  if (!list) return <Placeholder status={access.status} what="agent access" />;

  return (
    <div className="flex flex-col gap-4">
      <Panel title="Agents may use the browser on" description="Owner-only per computer.">
        {list.computers.map((row) => (
          <div key={row.computerId} className="grid grid-cols-[180px_minmax(0,1fr)_auto] items-center gap-3 py-1.5">
            <span className="type-body-medium truncate text-text-primary">{row.computerName ?? row.computerId}</span>
            <span className="type-small truncate text-text-muted">{accessCaption(row)}</span>
            <Switch label={`Agents may use the browser on ${row.computerName ?? row.computerId}`} checked={row.state === "allowed"} disabled={pending === row.computerId} onChange={(on) => void toggle(row, on)} />
          </div>
        ))}
      </Panel>
      <Panel title="When agents ask you">
        <SegmentedControl label="When agents ask you" value={list.mode} options={[{ value: "risky", label: "Before risky steps" }, { value: "every_action", label: "Before every action" }]} onChange={(mode) => void setMode(mode)} className="self-start" />
        <p className="type-small m-0 text-text-muted">Purchases always ask · secrets never typed.</p>
        <Details>Risky steps are purchases, form submits, sends, downloads and deletes. Agents never type a saved password or card number; you sign in yourself.</Details>
      </Panel>
      <Panel title="Routine pre-approvals" description="From routines · revoke anytime.">
        {groups.length === 0 ? <p className="type-small m-0 text-text-muted">No routine has a pre-approval.</p> : null}
        {groups.map((group) => (
          <div key={`${group.rabbitId}/${group.routineId}`} className="grid grid-cols-[180px_minmax(0,1fr)_auto] items-center gap-3 py-1.5">
            <span className="type-body-medium truncate text-text-primary">{`${group.rabbitName} · ${group.routineName}`}</span>
            <span className="type-small truncate text-text-muted">{preapprovalSummary(group)}</span>
            <Button size="sm" variant="ghost" loading={pending === `${group.rabbitId}/${group.routineId}`} onClick={() => void revoke(group)}>Revoke</Button>
          </div>
        ))}
      </Panel>
      <Panel title="Where agents can't go" description="Fixed egress rules.">
        <p className="type-small m-0 text-text-muted">Blocks private networks, local services, non-web ports · 50 conn/s.</p>
        <Details>Agent tabs can't reach 10.x, 172.16–31.x, 192.168.x, localhost, link-local or cloud metadata addresses, and only ports 80 and 443. Each computer allows 50 new connections a second.</Details>
      </Panel>
    </div>
  );
}

function Panel({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 rounded-[12px] border border-border-default bg-surface-base px-4 py-3.5">
      <div className="flex flex-col gap-0.5">
        <h3 className="type-body-medium m-0 text-text-primary">{title}</h3>
        {description ? <p className="type-caption m-0 text-text-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** "Details ▸": a text toggle that reveals one muted paragraph. */
function Details({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="type-caption self-start rounded-sm text-text-muted hover:text-text-primary">
        {open ? "Details ▾" : "Details ▸"}
      </button>
      {open ? <p className="type-small m-0 text-text-muted">{children}</p> : null}
    </div>
  );
}

function Placeholder({ status, what }: { status: string; what: string }) {
  return (
    <Card>
      {status === "loading" ? <SkeletonRows count={3} height={56} /> : (
        <p className="type-small m-0 px-4 py-3.5 text-text-muted">{status === "missing" ? `This computer doesn't serve ${what} yet. Update it to change them.` : `Couldn't read ${what}. Try again in a moment.`}</p>
      )}
    </Card>
  );
}
