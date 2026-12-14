"use client";

import { LayoutGrid, Plus, Search } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BotRoutineCenterItem, ChatAgent } from "@matrix-os/contracts";
import { rabbitAvatarDot, type RabbitSummary } from "@matrix-os/contracts/rabbits";
import { AgentAvatar } from "../../../chat-agents/AgentAvatar";
import { ChatAgentsPanel } from "../../../chat-agents/ChatAgentsEntry";
import { ChatAgentsWorkspace } from "../../../chat-agents/ChatAgentsNavigation";
import { useAgentRailLibrary } from "../../../chat-agents/bots/use-agent-rail-library";
import { useBotRailStatuses } from "../../../chat-agents/bots/use-bot-rail-statuses";
import type { ChatAgentClient } from "../../../chat-agents/client";
import { RabbitAvatar } from "../../../rabbits/RabbitAvatar";
import { formatRabbitToday, RABBIT_STATE_LABEL } from "../../../rabbits/rabbit-format";
import { useRabbits, type RabbitComputerSource } from "../../../rabbits/use-rabbits";
import { useWarrens } from "../../../rabbits/use-warrens";
import { Cut, Flyout, Row } from "../ui";

export interface OpenLibraryRabbit {
  client: ChatAgentClient;
  agent: ChatAgent;
  chatId: string;
  home?: string;
}

const EMPTY: readonly ChatAgent[] = [];

function LibraryRabbitAvatar({ rabbit, profile }: { rabbit: ChatAgent; profile?: RabbitSummary }) {
  return profile ? <RabbitAvatar look={profile.look} size={24} surface="light" />
    : <AgentAvatar id={rabbit.id} name={rabbit.name} size="small" />;
}

export function LibraryRabbitSidebar({ client, computer, source, current, onOpen, isCurrent }: {
  client?: ChatAgentClient;
  computer: string;
  source?: RabbitComputerSource;
  current?: string;
  onOpen: (selection: OpenLibraryRabbit) => void;
  isCurrent?: () => boolean;
}) {
  const [query, setQuery] = useState("");
  const [expandedWarren, setExpandedWarren] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const [editor, setEditor] = useState<{ anchor: HTMLElement; title: string; open: boolean }>();
  const [templateCount, setTemplateCount] = useState<{ client: ChatAgentClient; count: number }>();
  const lifetime = useRef<AbortController | null>(null);
  const request = useRef(0);
  useLayoutEffect(() => {
    const mounted = new AbortController();
    lifetime.current = mounted;
    return () => mounted.abort();
  }, [client]);
  useEffect(() => {
    if (!client?.bots) return;
    let active = true;
    void client.bots.recipes().then(recipes => {
      if (active) setTemplateCount({ client, count: recipes.length });
    }, (failure: unknown) => {
      if (active) console.warn("[studio] Rabbit templates unavailable:", failure instanceof Error ? failure.name : "UnknownError");
    });
    return () => { active = false; };
  }, [client]);

  const library = useAgentRailLibrary(client, true, undefined);
  const rabbits = library?.enabled ? library.agents : EMPTY;
  const statuses = useBotRailStatuses(client, rabbits, current);
  const computers = useMemo(() => source ? [source] : [], [source]);
  const inventory = useRabbits(computers);
  const warrens = useWarrens(source?.client);
  const profiles = new Map(inventory.rabbits.map(profile => [profile.rabbitId, profile]));
  const available = rabbits.filter(rabbit => !rabbit.archived);
  const byId = new Map(available.map(rabbit => [rabbit.id, rabbit]));
  const search = query.trim().toLowerCase();
  const matches = available.filter(rabbit => {
    const profile = profiles.get(rabbit.id);
    return [rabbit.name, rabbit.description, profile?.role, profile?.career, profile?.home.label].join(" ").toLowerCase().includes(search);
  });
  const yours = matches.filter(rabbit => profiles.get(rabbit.id)?.scope !== "org");
  const org = matches.filter(rabbit => profiles.get(rabbit.id)?.scope === "org");
  const rootSlice = inventory.slices[0];
  const closeEditor = () => setEditor(value => value && { ...value, open: false });

  async function openRabbit(rabbit: ChatAgent) {
    const active = lifetime.current;
    if (!client?.bots || !active || active.signal.aborted || isCurrent?.() === false) return;
    const opening = ++request.current;
    const stillCurrent = () => !active.signal.aborted && request.current === opening && isCurrent?.() !== false;
    setPending(rabbit.id);
    setError(undefined);
    try {
      const chatId = await client.bots.ensureDirectChat(rabbit.id);
      if (!stillCurrent()) return;
      if (!chatId) throw new Error("MissingRabbitChat");
      onOpen({ client, agent: rabbit, chatId, home: profiles.get(rabbit.id)?.home.label });
    } catch (failure) {
      if (!stillCurrent()) return;
      console.warn("[studio] Rabbit chat unavailable:", failure instanceof Error ? failure.name : "UnknownError");
      setError("Could not open this Rabbit. Try again.");
    } finally {
      if (stillCurrent()) setPending(undefined);
    }
  }

  async function openCreatedRabbit(chatId: string) {
    const active = lifetime.current;
    if (!client?.bots || !active) return;
    const opening = ++request.current;
    const isActive = () => !active.signal.aborted && request.current === opening && isCurrent?.() !== false;
    try {
      const id = await client.bots.directBot(chatId);
      if (!id || !isActive()) return;
      const definitions = await client.list();
      const agent = definitions.enabled && definitions.agents.find(rabbit => rabbit.id === id && !rabbit.archived);
      if (!agent || !isActive()) return;
      closeEditor();
      onOpen({ client, agent, chatId });
    } catch (failure) {
      if (!isActive()) return;
      console.warn("[studio] New Rabbit chat unavailable:", failure instanceof Error ? failure.name : "UnknownError");
      setError("Could not open this Rabbit. Try again.");
    }
  }

  function rabbitRow(rabbit: ChatAgent) {
    const profile = profiles.get(rabbit.id);
    const status = statuses[rabbit.id];
    const statusLabel = profile ? RABBIT_STATE_LABEL[profile.status.state] : status?.label;
    const state = profile ? rabbitAvatarDot(profile.status.state) : status?.state;
    const cost = profile ? formatRabbitToday(profile.today) : "—";
    return <Row key={rabbit.id} className="st-lib-rabbit-row" aria-current={current === rabbit.id ? "page" : undefined}
      data-active={current === rabbit.id || undefined} aria-busy={pending === rabbit.id || undefined} onClick={() => void openRabbit(rabbit)}>
      <LibraryRabbitAvatar rabbit={rabbit} profile={profile} />
      <Cut className="st-lib-rabbit-name"><span>{rabbit.name}<i role="img" title={statusLabel}
        data-state={state} aria-label={statusLabel ?? "Status unavailable"} /></span>
        <small>{[profile?.role ?? profile?.career ?? rabbit.description, profile?.home.label ?? computer].filter(Boolean).join(" · ")}</small>
      </Cut>
      <small aria-label={cost === "—" ? "Cost unavailable" : undefined}>{cost}</small>
    </Row>;
  }

  return <div className="st-lib-rabbits">
    <label className="st-lib-search st-lib-rabbit-search"><Search size={14} aria-hidden />
      <input id="st-lib-rabbit-search" type="search" aria-label="Search rabbits" placeholder="Search rabbits" value={query} onChange={event => setQuery(event.target.value)} />
      <kbd aria-hidden>⌘K</kbd>
    </label>
    <Row className="st-lib-rabbit-create" disabled={!client?.bots} onClick={event => setEditor({ anchor: event.currentTarget, title: "New rabbit", open: true })}>
      <Plus /><Cut>New rabbit</Cut><small>hatch by chat</small>
    </Row>
    <section aria-label="Your Rabbits">
      <h2>Your Rabbits</h2>
      {yours.map(rabbitRow)}
      {!yours.length && <p>{!client || library?.enabled === false ? "Rabbits are unavailable here."
        : !library ? "Loading Rabbits…" : search ? "No matching Rabbits." : "No Rabbits yet."}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
    <section aria-label="Warrens"><h2>Warrens</h2>
      {warrens.list.filter(warren => warren.name.toLowerCase().includes(search)).map(warren => {
        const members = warren.rabbitIds.flatMap(id => byId.get(id) ?? []);
        if (!members.length) return null;
        const expanded = warren.warrenId === expandedWarren;
        return <div key={warren.warrenId}>
          <Row className="st-lib-warren" aria-expanded={expanded}
            aria-label={`${warren.name}, ${members.length} ${members.length === 1 ? "Rabbit" : "Rabbits"}`}
            onClick={() => setExpandedWarren(expanded ? undefined : warren.warrenId)}>
            <span className="st-lib-warren-avatars" aria-hidden>{members.slice(0, 3).map(rabbit =>
              <LibraryRabbitAvatar key={rabbit.id} rabbit={rabbit} profile={profiles.get(rabbit.id)} />)}</span>
            <Cut>{warren.name}</Cut><small aria-hidden>{members.length}</small>
          </Row>
          {expanded && <div className="st-lib-warren-members">{members.map(rabbitRow)}</div>}
        </div>;
      })}
      {!warrens.list.some(warren => warren.rabbitIds.some(id => byId.has(id))) && <p>{source ? "No Warrens yet." : "Warrens unavailable"}</p>}
    </section>
    <section aria-label="Org Rabbits"><h2>Org Rabbits</h2>
      {org.map(rabbitRow)}
      {!org.length && <p>{rootSlice?.state === "ready" ? search ? "No matching Rabbits." : "No organization Rabbits yet."
        : rootSlice?.state === "loading" ? "Loading Rabbits…" : "Organization Rabbits unavailable"}</p>}
    </section>
    <section aria-label="Templates"><h2>Templates</h2>
      <Row disabled={!client?.bots} onClick={event => setEditor({ anchor: event.currentTarget, title: "Rabbit templates", open: true })}>
        <LayoutGrid />Rabbit templates{templateCount?.client === client && templateCount ? ` · ${templateCount.count}` : ""}
      </Row>
    </section>
    {editor && client && <Flyout anchor={editor.anchor} open={editor.open} label={editor.title} onClose={closeEditor} className="st-lib-rabbit-editor">
      <ChatAgentsWorkspace><ChatAgentsPanel client={client} view="recipes" onClose={closeEditor}
        onOpenBotChat={chatId => { void openCreatedRabbit(chatId); }} /></ChatAgentsWorkspace>
    </Flyout>}
  </div>;
}

export function LibraryRabbitWelcome() {
  return <section className="st-lib-empty" aria-label="Rabbits">
    <h2>Rabbits</h2><p>Choose a Rabbit to open its chat.</p>
  </section>;
}

export function LibraryRabbitDetails({ selection, computer, computerName }: {
  selection: OpenLibraryRabbit; computer: string; computerName: (id: string) => string | undefined;
}) {
  const { agent, client } = selection;
  const [state, setState] = useState<{ selection: OpenLibraryRabbit; routine?: BotRoutineCenterItem; complete: boolean }>();
  useEffect(() => {
    const schedules = client.bots?.routines;
    if (!schedules) return;
    let active = true;
    let pending = false;
    function refresh() {
      if (pending || !schedules) return;
      pending = true;
      void schedules.list().then(data => {
        if (!active) return;
        const rows = data.items.filter(item => item.botId === agent.id && item.chatId === selection.chatId && item.status !== "archived");
        setState({ selection, routine: rows.find(item => item.status === "active") ?? rows[0], complete: data.nextCursor === null });
      }, (error: unknown) => {
        if (active) console.warn("[studio] Rabbit schedule unavailable:", error instanceof Error ? error.name : "UnknownError");
      }).finally(() => { pending = false; });
    }
    refresh();
    const interval = window.setInterval(refresh, 15_000);
    return () => { active = false; window.clearInterval(interval); };
  }, [agent.id, client, selection]);
  const snapshot = state?.selection === selection ? state : undefined;
  const routine = snapshot?.routine;
  const details = [
    ["Trigger", routine ? "Schedule" : "Chat message"],
    ["Schedule", routine ? `${routine.proposal.name}${routine.status === "paused" ? " · Paused" : ""}` : snapshot?.complete ? "Off" : "—"],
    ["Runs on", routine?.computerId ? computerName(routine.computerId) ?? "—" : selection.home ?? computer],
    ["Agent", agent.selection.model],
    ["Posts", agent.slackReviewPolicy || "—"],
    ["Workers", "—"],
  ];
  return <aside className="st-lib-rabbit-details" aria-label="Rabbit details">
    <header><h2>{agent.name}</h2><p>{agent.description}</p></header>
    <dl>{details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
  </aside>;
}
