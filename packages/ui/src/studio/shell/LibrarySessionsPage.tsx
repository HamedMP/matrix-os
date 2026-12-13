import { MatrixMark } from "./Titlebar.js";
import { useLayoutEffect, useState } from "react";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  CircleAlert,
  CircleX,
  Layers,
  ListFilter,
  Plus,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { AgentLogo } from "../../agent-logo.js";
import { isAgentLogoKind } from "../../agent-logo-kind.js";
import { statusLabel } from "../primitives/primitive-model.js";
import { Status } from "../primitives/Status.js";
import { SidebarSearch } from "../primitives/SidebarSearch.js";
import { STUDIO_SIDEBAR_ALL, studioSidebarV1ScopeKey } from "../model/sidebar-v1.js";
import type { SidebarRow } from "../model/session-tree.js";
import { views, type LibraryState } from "./LibraryContext.js";
import { Menu, ContextMenu } from "./Menu.js";
import { IconButton } from "../primitives/IconButton.js";
import "./library-sessions.css";

const ranks = ["Needs you", "Failed", "Working", "Done", "Idle", "Offline", "No status"];
const harnesses: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  pi: "Pi",
  opencode: "OpenCode",
  hermes: "Hermes",
  openclaw: "OpenClaw",
  matrix_pi: "Matrix Pi",
  kernel: "Matrix",
  matrix_bot: "Matrix Bot",
  antigravity: "Antigravity",
  gemini: "Gemini",
  chatgpt: "ChatGPT",
  claude_ai: "Claude",
};
export function sessionHarness(driver?: string | null) {
  const key = driver?.toLowerCase().replace(/^claude[-_]code$/, "claude") ?? "";
  return {
    name: Object.hasOwn(harnesses, key) ? harnesses[key] : driver,
    logo: key === "matrix_pi" ? "pi" : key === "chatgpt" ? "codex" : key === "claude_ai" ? "claude" : key,
  };
}
export function SessionMark({ driver, label, size = 19 }: { driver?: string | null; label: string; size?: number }) {
  const { logo } = sessionHarness(driver);
  if ((!driver && label !== "Terminal") || logo === "kernel" || logo === "matrix_bot")
    return (
      <span className="st-session-matrix" title={label}>
        <MatrixMark />
      </span>
    );
  if (!driver && label === "Terminal") return <Terminal size={size} aria-hidden />;
  return (
    <span aria-hidden data-herdr-agent={logo || "matrix"}>
      <AgentLogo label={label} size={size} kind={isAgentLogoKind(logo) ? logo : undefined} />
    </span>
  );
}
type Row = Extract<SidebarRow, { type: "session" | "chat" }>;
export function sessionDetails(lib: LibraryState, r: Row) {
  const item = r.type === "chat" ? r.chat : r.session;
  const machine =
    r.type === "session"
      ? r.computerId
      : (r.chat.computerId ?? (r.chat.ref && "computerId" in r.chat.ref ? r.chat.ref.computerId : undefined));
  const projectId = r.type === "session" ? r.projectId : r.chat.projectId;
  const computer = lib.scopes.Computers.find((c) => c.scope.id === machine)?.label ?? r.computerChip;
  const project = lib.scopes.Projects.find(
    (p) => p.scope.id === projectId && p.scope.kind === "project" && (!machine || p.scope.computerId === machine),
  )?.label;
  const kind =
    r.type === "chat" || r.session.kind === "chat"
      ? "Chats"
      : r.session.kind === "agent" || r.session.agent
        ? "Agents"
        : "Terminals";
  const driver = item.agent;
  const harness =
    sessionHarness(driver).name ?? (kind === "Terminals" ? "Terminal" : kind === "Agents" ? "Agent" : "Matrix Chat");
  const status = statusLabel(item.status);
  const account = item.accountLabel;
  const branch = item.git?.branch;
  const title = item.title || item.id;
  const detail = [project ?? "No project", computer].filter(Boolean).join(" · ");
  const updated = Date.parse(item.updatedAt ?? "") || 0;
  const index = [title, detail, status, kind, account, harness, branch, driver].join(" ").toLowerCase();
  return { item, driver, harness, account, computer, project, kind, status, branch, title, detail, updated, index, row: r };
}
type Entry = ReturnType<typeof sessionDetails>;
function Choice({
  label,
  value,
  values,
  onChange,
  icon: Icon,
}: {
  label: string;
  value: string;
  values: string[];
  onChange: (val: string) => void;
  icon: LucideIcon;
}) {
  return (
    <Menu
      label={label}
      sections={[
        {
          id: label,
          radio: true,
          items: values.map((name) => ({ id: name, label: name, checked: value === name, onSelect: () => onChange(name) })),
        },
      ]}
      trigger={
        <button type="button" aria-label={label + " · " + value}>
          <Icon />
          {label === "Filter" ? (value === "All statuses" ? "Filter" : value) : label + " · " + value}
          <ChevronDown />
        </button>
      }
    />
  );
}
function SessionLine({ entry: e, index, lib, run }: { entry: Entry; index: number; lib: LibraryState; run: () => void }) {
  const status = e.item.status;
  const mark =
    status === "needs-you" ? (
      <CircleAlert />
    ) : status === "failed" ? (
      <CircleX />
    ) : status === "done" ? (
      <Check />
    ) : (
      <Status status={status} />
    );
  const seconds = e.item.activeMs == null ? null : Math.floor(e.item.activeMs / 1000);
  const elapsed = seconds === null ? null : (seconds >= 60 ? Math.floor(seconds / 60) + "m " : "") + (seconds % 60) + "s";
  const row = (
    <button className="st-session-line" type="button" disabled={e.row.type === "session" && e.row.inert} onClick={run}>
      <span className="st-session-identity">
        <SessionMark driver={e.driver} label={e.harness} />
        <span>
          {e.title}
          <small title={e.detail}>{e.detail}</small>
        </span>
      </span>
      <span className="st-session-harness">
        {e.harness}
        {e.account && <small>{e.account}</small>}
      </span>
      <span
        className="st-session-time"
        title={elapsed ? "Active time" : e.item.meta ? "Last activity · " + e.item.meta : "Active time unavailable"}
      >
        {elapsed ?? "—"}
      </span>
      <span className="st-session-tokens" title={e.item.totalTokens == null ? "Token usage unavailable" : undefined}>
        {e.item.totalTokens?.toLocaleString() ?? "—"}
      </span>
      <span className="st-session-state">{e.status}</span>
      <span className="st-session-indicator" data-state={status}>
        {lib.quick && index <= 9 ? <kbd>{index}</kbd> : mark}
      </span>
    </button>
  );
  const menu = lib.rowMenu?.(e.row);
  return menu?.length ? (
    <ContextMenu label={e.title} sections={menu}>
      {row}
    </ContextMenu>
  ) : (
    row
  );
}
export function LibrarySessionsPage({ lib }: { lib: LibraryState }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All statuses");
  const [by, setBy] = useState("Status");
  const [sort, setSort] = useState("Recent");
  const [scope, setScope] = useState("");
  const [fold, setFold] = useState<string[]>([]);
  const places = Object.values(lib.scopes).flat();
  const place = places.find((p) => studioSidebarV1ScopeKey(p.scope) === scope);
  const rows = lib.model.inventory?.(place?.scope ?? STUDIO_SIDEBAR_ALL) ??
    lib.inventory?.() ?? [...lib.model.rows, ...lib.model.terminalRows];
  const words = query.trim().toLowerCase().split(/\s+/);
  const unique = new Set<string>();
  const entries = rows.flatMap((r) => {
    if (r.type !== "session" && r.type !== "chat") return [];
    const id = r.type === "session" ? (r.terminalKey ?? r.key) : r.key;
    if (unique.has(id)) return [];
    unique.add(id);
    const e = sessionDetails(lib, r);
    return (lib.page === views[0] || e.kind === lib.page) &&
      (filter === "All statuses" || filter === e.status) &&
      words.every((w) => e.index.includes(w))
      ? [e]
      : [];
  });
  const rank = (a: string, b: string) => ranks.indexOf(a) - ranks.indexOf(b);
  entries.sort((a, b) =>
    sort === "Name"
      ? a.title.localeCompare(b.title)
      : (sort === "Status" ? rank(a.status, b.status) : 0) || b.updated - a.updated,
  );
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const title =
      by === "Status"
        ? e.status
        : by === "Computer"
          ? (e.computer ?? "No computer")
          : by === "Project"
            ? (e.project ?? "No project")
            : by === "Harness"
              ? e.harness
              : by === "AI account"
                ? (e.account ?? "No AI account")
                : by === "Worktree"
                  ? [e.project, e.branch, e.computer].filter(Boolean).join(" · ") || "No worktree"
                  : by === "Type"
                    ? e.kind
                    : "";
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title)!.push(e);
  }
  const ordered = [...groups].sort(([a], [b]) => (by === "Status" ? rank(a, b) : a.localeCompare(b)));
  const open = (e: Entry) => {
    lib.show(null);
    lib.onOpen(e.row);
  };
  useLayoutEffect(() => {
    lib.jump.current = ordered
      .flatMap(([g, items]) => (fold.includes(g) ? [] : items))
      .slice(0, 9)
      .map((e) => () => open(e));
    return () => {
      lib.jump.current = [];
    };
  });
  const title = lib.page === views[0] ? "Sessions" : lib.page!;
  let n = 0;
  return (
    <section className="st-library-page st-session-page ph-no-capture" aria-label={lib.page ?? "Sessions"}>
      <header>
        <div className="st-session-heading">
          <h2>{title}</h2>
          <small>{entries.length}</small>
          <span className="st-tabbar-spacer" />
          <Menu
            label="Session scope"
            sections={[
              {
                id: "scope",
                radio: true,
                items: [
                  { id: "all", label: "Everywhere", checked: !place, onSelect: () => setScope("") },
                  ...places.map((p) => ({
                    id: p.key,
                    label:
                      (p.scope.kind === "computer" ? "Computer" : p.scope.kind === "project" ? "Project" : "Space") +
                      " · " +
                      p.label,
                    checked: place === p,
                    onSelect: () => {
                      setScope(studioSidebarV1ScopeKey(p.scope));
                      lib.onSelect(p.scope);
                      setFold([]);
                    },
                  })),
                ],
              },
            ]}
            trigger={
              <button
                type="button"
                className="st-session-scope"
                aria-label={"Session scope · " + (place?.label ?? "Everywhere")}
              >
                {place?.label ?? "Everywhere"}
                <ChevronDown />
              </button>
            }
          />
          <Menu
            label="Create session"
            sections={
              lib.newMenu?.length
                ? lib.newMenu
                : [
                    {
                      id: "session",
                      items: [
                        { id: "chat", label: "New chat", onSelect: lib.onNewChat },
                        { id: "terminal", label: "New terminal", onSelect: lib.onNew },
                      ],
                    },
                  ]
            }
            trigger={<IconButton icon={Plus} label="Create session" />}
          />
        </div>
        <div className="st-library-switch">
          {views.map((v) => (
            <button
              type="button"
              key={v}
              aria-pressed={lib.page === v}
              onClick={() => {
                setFold([]);
                lib.show(v);
              }}
            >
              {v === views[0] ? "All" : v}
            </button>
          ))}
        </div>
      </header>
      <div className="st-library-tools">
        <SidebarSearch
          value={query}
          onChange={(q) => {
            setQuery(q);
            setFold([]);
          }}
          placeholder={"Find " + title.toLowerCase() + "…"}
          shortcut=""
        />
        <div className="st-session-filters">
          <Choice
            label="Filter"
            value={filter}
            values={["All statuses", ...ranks]}
            onChange={(v) => {
              setFold([]);
              setFilter(v);
            }}
            icon={ListFilter}
          />
          <Choice
            label="Group by"
            value={by}
            values={["Status", "Project", "Computer", "Harness", "AI account", "None", "Worktree", "Type"]}
            onChange={(v) => {
              setFold([]);
              setBy(v);
            }}
            icon={Layers}
          />
          <Choice label="Sort by" value={sort} values={["Recent", "Name", "Status"]} onChange={setSort} icon={ArrowUpDown} />
        </div>
      </div>
      <div className="st-session-scroll">
        <div className="st-session-line st-session-labels">
          <span>Session</span>
          <span className="st-session-harness">Harness</span>
          <span className="st-session-time">Active time</span>
          <span className="st-session-tokens">Tokens</span>
          <span className="st-session-state">Status</span>
        </div>
        {ordered.map(([key, items]) => (
          <div key={key}>
            {key && (
              <button
                className="st-session-group"
                type="button"
                aria-expanded={!fold.includes(key)}
                onClick={() => setFold((old) => (old.includes(key) ? old.filter((x) => x !== key) : [...old, key]))}
              >
                <ChevronDown />
                {key} <small>{items.length}</small>
              </button>
            )}
            {!fold.includes(key) &&
              items.map((e) => <SessionLine key={e.row.key} entry={e} index={++n} lib={lib} run={() => open(e)} />)}
          </div>
        ))}
        {!entries.length && (
          <p className="st-scope-quiet">
            {query || filter !== "All statuses"
              ? "No matching sessions. Try another search or filter."
              : "No " + title.toLowerCase() + " here yet."}
          </p>
        )}
      </div>
    </section>
  );
}
