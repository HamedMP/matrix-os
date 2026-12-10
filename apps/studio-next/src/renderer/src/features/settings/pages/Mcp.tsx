import { CircleX, Copy, Plus, RotateCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AgentMark, Button, Icon, IconButton, Input, PageTabs, Pill, Select, SettingsRow, Switch } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useLocalPrefs } from "../data/local-prefs";
import { saveOwnerPref, useOwnerPrefs } from "../data/owner-prefs";
import { OwnerPrefTip } from "../OwnerPrefTip";
import { mcpApi, McpUnavailable, nameFromUrl, STATUS_PILL, type McpPreset, type McpServer } from "../data/mcp";
import { Card, Section, SkeletonRows } from "../parts";

/**
 * DESIGN FIXTURE (`?fixture=figma` only; backend gap): the design's built-in MCP servers (`3062:18339`).
 * No route lists Matrix's own servers or their state, so a real session shows one honest row instead
 * of servers it can't vouch for as "Running".
 */
const BUILT_IN_FIXTURE = [
  { name: "matrix-core", line: "Files, apps, schedules, computers" },
  { name: "matrix-agents", line: "Agents and terminals" },
  { name: "matrix-browser", line: "Headless browser and design mode" },
  { name: "matrix-memory", line: "Long-term memory across chats" },
] as const;

type Load = { status: "loading" } | { status: "ready"; servers: McpServer[] } | { status: "unavailable" } | { status: "error" };

/** 3g.19 MCP & connectors (`3062:18339`): Matrix MCP, add by URL, your servers (a failed one opens), approvals; Connectors is the catalog. */
export function McpPage() {
  const [tab, setTab] = useState<"core" | "connectors">("core");
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const refresh = useCallback(async () => {
    try {
      setLoad({ status: "ready", servers: await mcpApi.list() });
    } catch (error: unknown) {
      if (error instanceof McpUnavailable) setLoad({ status: "unavailable" });
      else {
        console.warn("[settings] mcp list failed", error instanceof Error ? error.message : typeof error);
        setLoad({ status: "error" });
      }
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  return (
    <div className="flex flex-col">
      <PageTabs label="MCP" value={tab} tabs={[{ value: "core", label: "Core MCP" }, { value: "connectors", label: "Connectors" }]} onChange={(next) => setTab(next as "core" | "connectors")} />
      {tab === "core" ? <CoreTab load={load} refresh={refresh} /> : <ConnectorsTab load={load} refresh={refresh} />}
    </div>
  );
}

function unavailableNote(load: Load) {
  if (load.status === "unavailable") return <p className="type-small m-0 px-4 py-3 text-text-muted">Custom servers aren't available on this computer yet.</p>;
  if (load.status === "error") return <p className="type-small m-0 px-4 py-3 text-text-muted">Couldn't load your servers. Try again in a moment.</p>;
  return null;
}

function CoreTab({ load, refresh }: { load: Load; refresh(): Promise<void> }) {
  const prefs = useLocalPrefs();
  const mode = useOwnerPrefs("mcp-approvals");
  const [url, setUrl] = useState("");
  const [transport, setTransport] = useState<"http" | "sse">("http");
  const [adding, setAdding] = useState(false);
  const servers = load.status === "ready" ? load.servers : [];
  const name = nameFromUrl(url);
  const failed = servers.filter((server) => server.status === "degraded" || server.status === "action_required");

  const add = async () => {
    if (!name) return;
    setAdding(true);
    try {
      const created = await mcpApi.create({ name, url: url.trim(), authMode: "none" });
      setUrl("");
      if (created.status === "auth_required") {
        const { url: signIn } = await mcpApi.connect(created.id);
        window.open(signIn, "_blank", "noopener,noreferrer,width=640,height=760");
      }
      notify({ tone: "success", title: `${created.name} added`, body: `${created.tools.length} tools` });
      await refresh();
    } catch (error: unknown) {
      notify({ tone: "error", title: "Couldn't add the server", body: error instanceof McpUnavailable ? "Custom servers aren't available on this computer yet." : "Check the URL and try again." });
    } finally {
      setAdding(false);
    }
  };

  return (
    <>
      <Section title="Matrix MCP" description="Built-in servers · available to every harness." className="mt-8">
        <Card label="Matrix MCP">
          {!fixtureActive("figma") ? (
            <div className="flex h-[65px] items-center gap-3 px-4">
              <AgentMark agent="matrix" size={28} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="type-body-medium text-text-primary">Matrix tools</span>
                <span className="type-small text-text-muted">Files, apps, schedules, computers and agents · in every chat</span>
              </span>
              <Pill>Built in</Pill>
            </div>
          ) : BUILT_IN_FIXTURE.map((server) => (
            <div key={server.name} className="flex h-[65px] items-center gap-3 border-b border-border-default px-4">
              <AgentMark agent="matrix" size={28} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <span className="type-body-medium text-text-primary">{server.name}</span>
                  <span className="type-caption rounded-sm border border-border-default px-1.5 font-mono text-text-muted">built-in</span>
                </span>
                <span className="type-small text-text-muted">{server.line}</span>
              </span>
              <Pill tone="done">Running</Pill>
            </div>
          ))}
        </Card>
      </Section>

      <Section title="Add MCP by URL" description="HTTP or SSE · credentials stay in Matrix." className="mt-8">
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <Input aria-label="Server URL" placeholder="https://mcp.example.com/mcp" value={url} onChange={(event) => setUrl(event.target.value.slice(0, 2048))} className="flex-1" />
          <Select label="Transport" value={transport} options={[{ value: "http", label: "HTTP" }, { value: "sse", label: "SSE" }]} onChange={(next) => setTransport(next as "http" | "sse")} />
          <Button type="submit" variant="primary" icon={Plus} loading={adding} disabled={!name || load.status !== "ready"}>Add server</Button>
        </form>
        {url && !name ? <span className="type-small text-status-failed">Use an https:// address.</span> : null}
        {name && load.status === "ready" ? <span className="type-small text-tint-text-done">{name} · tools are listed after it connects</span> : null}
      </Section>

      {failed.map((server) => <FailedCard key={server.id} server={server} refresh={refresh} />)}

      <Section title="Your servers" className="mt-8">
        <Card label="Your servers">
          {load.status === "loading" ? <SkeletonRows count={2} height={57} /> : null}
          {unavailableNote(load)}
          {load.status === "ready" && servers.length === 0 ? <p className="type-small m-0 px-4 py-3 text-text-muted">No servers yet. Add one by URL or from Connectors.</p> : null}
          {servers.map((server) => <ServerRow key={server.id} server={server} refresh={refresh} />)}
        </Card>
      </Section>

      <Section title="Approvals" description="Who can call what without asking." className="mt-8" action={<OwnerPrefTip mode={mode["mcp-approvals"]} />}>
        <Card>
          <SettingsRow title="Ask before tools that write" description="Creating issues, sending messages, changing data." control={<Switch label="Ask before tools that write" checked={prefs.mcpAskWrites} onChange={(value) => void saveOwnerPref("mcp-approvals", { mcpAskWrites: value })} />} />
          <SettingsRow title="Auto-approve read-only tools" description="Search, list and read tools run without asking." control={<Switch label="Auto-approve read-only tools" checked={prefs.mcpAutoReadOnly} onChange={(value) => void saveOwnerPref("mcp-approvals", { mcpAutoReadOnly: value })} />} />
          <SettingsRow title="Let coordinators approve for their workers" description="Follows orchestration rules · approvals shown." control={<Switch label="Let coordinators approve for their workers" checked={prefs.mcpCoordinators} onChange={(value) => void saveOwnerPref("mcp-approvals", { mcpCoordinators: value })} />} />
        </Card>
      </Section>
    </>
  );
}

function ServerRow({ server, refresh }: { server: McpServer; refresh(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const pill = STATUS_PILL[server.status];
  const act = async (work: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    try {
      await work();
      await refresh();
    } catch (error: unknown) {
      console.warn("[settings] mcp change failed", error instanceof Error ? error.message : typeof error);
      notify({ tone: "error", title: failure, body: "Try again in a moment." });
      await refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-[57px] items-center gap-3 border-b border-border-default px-4">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="type-body-medium truncate text-text-primary">{server.name}</span>
        <span className="type-small truncate text-text-muted">{server.url} · {server.tools.length} tools</span>
      </span>
      <Pill tone={pill.tone}>{pill.label}</Pill>
      {server.status === "auth_required" ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async () => { const { url } = await mcpApi.connect(server.id); window.open(url, "_blank", "noopener,noreferrer,width=640,height=760"); }, "Couldn't start sign-in")}>Sign in</Button> : null}
      <Switch label={`${server.name} on`} checked={server.enabled} disabled={busy} onChange={(value) => void act(() => mcpApi.setEnabled(server, value), value ? "Couldn't turn it on" : "Couldn't turn it off")} />
      <IconButton icon={Trash2} label={`Remove ${server.name}`} disabled={busy} onClick={() => void act(() => mcpApi.remove(server.id), "Couldn't remove the server")} />
    </div>
  );
}

/** The 3g.19 failed-server card: what happened and one-click Retry / Turn off. */
function FailedCard({ server, refresh }: { server: McpServer; refresh(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (error: unknown) {
      notify({ tone: "error", title: `${server.name} still needs attention`, body: "Try again in a moment." });
      console.warn("[settings] mcp retry failed", error instanceof Error ? error.message : typeof error);
    } finally {
      setBusy(false);
      await refresh();
    }
  };
  return (
    <section aria-label={`${server.name} failed`} className="mt-8 flex flex-col gap-2 rounded-[12px] border border-status-failed bg-surface-base px-4 pt-4 pb-3">
      <div className="flex items-center gap-2">
        <Icon icon={CircleX} size={16} className="text-status-failed" />
        <span className="type-body-medium flex-1 text-text-primary">{server.name} {server.status === "action_required" ? "needs you" : "stopped"}</span>
        <Pill tone="failed">Failed</Pill>
      </div>
      <p className="type-small m-0 text-text-muted">{server.status === "action_required" ? "It asked for an action before tools can run." : "It couldn't connect. Tools are paused."}</p>
      <div className="mt-1 flex items-center gap-2">
        <Button size="sm" variant="primary" icon={RotateCw} loading={busy} onClick={() => void run(() => mcpApi.connect(server.id).then(({ url }) => { if (url) window.open(url, "_blank", "noopener,noreferrer,width=640,height=760"); }))}>Retry</Button>
        <Button size="sm" variant="outline" icon={Copy} onClick={() => void navigator.clipboard.writeText(server.url).then(() => notify({ tone: "success", title: "URL copied" }))}>Copy URL</Button>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => mcpApi.setEnabled(server, false))}>Turn off</Button>
      </div>
    </section>
  );
}

function ConnectorsTab({ load, refresh }: { load: Load; refresh(): Promise<void> }) {
  const [presets, setPresets] = useState<McpPreset[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (load.status !== "ready") return;
    let live = true;
    mcpApi.catalog().then((next) => { if (live) setPresets(next); }).catch((error: unknown) => {
      console.warn("[settings] mcp catalog failed", error instanceof Error ? error.message : typeof error);
      if (live) setPresets([]);
    });
    return () => { live = false; };
  }, [load.status]);
  const added = new Set(load.status === "ready" ? load.servers.map((server) => server.url) : []);
  const add = async (preset: McpPreset) => {
    const id = preset.id ?? preset.name;
    setBusy(id);
    try {
      const created = await mcpApi.create({ catalogId: id });
      if (created.authMode === "oauth") {
        const { url } = await mcpApi.connect(created.id);
        window.open(url, "_blank", "noopener,noreferrer,width=640,height=760");
      }
      await refresh();
    } catch (error: unknown) {
      console.warn("[settings] mcp preset failed", error instanceof Error ? error.message : typeof error);
      notify({ tone: "error", title: `Couldn't add ${preset.name}`, body: "Try again in a moment." });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Section title="Connectors" description="Hosted MCP servers you can add in one click." className="mt-8">
      <Card label="Connectors">
        {unavailableNote(load)}
        {load.status === "ready" && presets === null ? <SkeletonRows count={3} height={49} /> : null}
        {presets?.length === 0 ? <p className="type-small m-0 px-4 py-3 text-text-muted">No connectors in the catalog yet.</p> : null}
        {presets?.map((preset) => (
          <div key={preset.id ?? preset.name} className="flex h-[49px] items-center gap-3 border-b border-border-default px-4">
            <span className="type-body-medium min-w-0 flex-1 truncate text-text-primary">{preset.name}</span>
            <span className="type-small text-text-muted">{preset.auth === "oauth" ? "Sign in" : "No auth"}</span>
            {added.has(preset.url) ? <Pill tone="done">Added</Pill> : <Button size="sm" variant="outline" icon={Plus} loading={busy === (preset.id ?? preset.name)} onClick={() => void add(preset)}>Add</Button>}
          </div>
        ))}
      </Card>
    </Section>
  );
}
