import { Eye, LayoutGrid, Plus, Server } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { shellContext } from "@/platform/shell-context";
import {
  AgentMark, Avatar, Button, EmptyState, IconButton, Menu, MenuItem, MenuLabel, Pill, SearchField, SegmentedControl, StatusGlyph,
  type PillTone,
} from "@matrix-os/studio-ui";
import { runIfPresent } from "./actions";
import { FIGMA_ASSIGNEES, FIGMA_BOARD, type BoardCard, type BoardCardTone } from "./fixtures";
import { matchesSearch } from "./model";
import { PageHeader } from "./parts";

type Who = "everyone" | "people" | "agents";
const TONE: Record<BoardCardTone, PillTone> = { working: "working", done: "done", neutral: "neutral", info: "info" };

/** 5.7 Team board (3065:20582) with the 15.4 assign picker (3081:31430). Live data needs a ticket source. */
export function TeamBoard(_: SurfaceProps) {
  const client = useClient();
  const ctx = () => shellContext(client);
  if (!fixtureActive("figma")) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PageHeader title="Team board" />
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={LayoutGrid}
            title="Bring your tickets"
            description="Connect Linear, GitHub, GitLab or Jira to see who is on what."
            actions={<Button variant="primary" icon={Plus} onClick={() => runIfPresent(ctx(), "integrations.open", { title: "Ticket sources aren't here yet", body: "The Team board needs a ticket sync route." })}>Connect a source</Button>}
          />
        </div>
      </div>
    );
  }
  return <FixtureBoard />;
}

function FixtureBoard() {
  const client = useClient();
  const ctx = () => shellContext(client);
  const [who, setWho] = useState<Who>("everyone");
  const [query, setQuery] = useState("");
  const [assigned, setAssigned] = useState<Record<string, BoardCard["who"]>>({});
  const [picker, setPicker] = useState<{ cardId: string } | null>(null);
  const anchor = useRef<HTMLElement | null>(null);

  const columns = useMemo(() => FIGMA_BOARD.columns.map((column) => ({
    ...column,
    cards: column.cards
      .map((card) => ({ ...card, who: assigned[card.id] ?? card.who }))
      .filter((card) => matchesSearch(query, card.id, card.title))
      .filter((card) => who === "everyone" || (who === "people" ? card.who.kind === "person" : card.who.kind === "agent")),
  })), [assigned, query, who]);

  const assign = (cardId: string, next: BoardCard["who"]) => {
    setAssigned((current) => ({ ...current, [cardId]: next }));
    setPicker(null);
    ctx().notify({ tone: "success", title: `${cardId} assigned`, body: `To ${next.kind === "unassigned" ? "nobody" : next.name}. DESIGN FIXTURE: not saved.` });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title={FIGMA_BOARD.title} subtitle={FIGMA_BOARD.meta}>
        <SegmentedControl<Who> label="Show" value={who} onChange={setWho} size="md" options={[{ value: "everyone", label: "Everyone" }, { value: "people", label: "People" }, { value: "agents", label: "Agents" }]} />
        <SearchField placeholder="Find a ticket" aria-label="Find a ticket" value={query} onChange={(event) => setQuery(event.target.value)} className="w-[230px]" />
        <Button variant="primary" icon={Plus} onClick={() => runIfPresent(ctx(), "tickets.new", { title: "New tickets aren't here yet", body: "Create it in Linear for now; it syncs here." })}>New ticket</Button>
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        <div className="grid min-w-0 flex-1 auto-rows-min grid-cols-4 gap-3 overflow-y-auto p-4">
          {columns.map((column) => (
            <section key={column.id} aria-label={column.title} className="flex min-w-0 flex-col gap-2">
              <h2 className="type-small-medium m-0 flex h-5 items-center gap-1.5 px-0.5 text-text-primary">
                {column.title}<span className="type-caption text-text-faint">{column.cards.length}</span>
              </h2>
              {column.cards.map((card) => (
                <article key={card.id} aria-label={`${card.id} ${card.title}`} className="flex flex-col gap-1.5 rounded-lg border border-border-default bg-surface-base p-2.5">
                  <span className="type-mono flex items-center gap-1.5 text-text-muted">{card.id}{card.priority ? <span className="type-caption text-text-faint">{card.priority}</span> : null}</span>
                  <span className="type-body text-text-primary">{card.title}</span>
                  <div className="flex min-h-5 items-center gap-1.5">
                    <Assignee who={card.who} onAssign={(element) => { anchor.current = element; setPicker({ cardId: card.id }); }} />
                    <span className="flex-1" />
                    {card.badge ? <Pill tone={TONE[card.badge.tone]}>{card.badge.label}</Pill> : null}
                  </div>
                </article>
              ))}
            </section>
          ))}
        </div>
        <aside aria-label="Who is on what" className="flex w-[300px] shrink-0 flex-col gap-2 overflow-y-auto border-l border-border-default p-4">
          <h2 className="type-small-medium m-0 text-text-muted">Who is on what</h2>
          {FIGMA_BOARD.who.map((row) => (
            <div key={row.id} className="flex items-center gap-2.5 rounded-lg border border-border-default p-2.5">
              {row.lead.kind === "person" ? <Avatar name={row.lead.initials} size={20} /> : <AgentMark agent={row.lead.agent} size={20} />}
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="type-body-medium truncate text-text-primary">{row.name}</span>
                <span className="type-small text-text-muted">{row.line}</span>
              </div>
              <StatusGlyph status={row.status} />
              <IconButton icon={Eye} label={`Watch ${row.name}`} onClick={() => runIfPresent(ctx(), "agents.watch", { title: `Watching ${row.name} isn't here yet`, body: "Follow-along opens with Mission control." })} />
            </div>
          ))}
        </aside>
      </div>
      {picker ? (
        <Menu label={`Assign ${picker.cardId}`} title={`Assign ${picker.cardId} to…`} anchor={anchor} open onClose={() => setPicker(null)} width={256}>
          <MenuLabel>People</MenuLabel>
          {FIGMA_ASSIGNEES.people.map((person) => (
            <MenuItem key={person.id} lead={<Avatar name={person.initials} size={16} />} trail={<span className="type-caption text-text-faint">{person.meta}</span>}
              onSelect={() => assign(picker.cardId, { kind: "person", initials: person.initials, name: person.name })}>{person.name}</MenuItem>
          ))}
          <MenuLabel>Agents</MenuLabel>
          {FIGMA_ASSIGNEES.agents.map((agent) => (
            <MenuItem key={agent.id} lead={agent.agent === "pool" ? undefined : <AgentMark agent={agent.agent} />} icon={agent.agent === "pool" ? Server : undefined}
              trail={<span className="type-caption text-text-faint">{agent.meta}</span>}
              onSelect={() => assign(picker.cardId, { kind: "agent", agent: agent.agent === "pool" ? "claude" : agent.agent, name: agent.name })}>{agent.name}</MenuItem>
          ))}
        </Menu>
      ) : null}
    </div>
  );
}

function Assignee({ who, onAssign }: { who: BoardCard["who"]; onAssign(element: HTMLElement): void }) {
  if (who.kind === "unassigned") {
    return (
      <button type="button" aria-haspopup="menu" onClick={(event) => onAssign(event.currentTarget)} className="type-small -mx-1 rounded-sm px-1 text-text-faint hover:bg-surface-hover hover:text-text-primary">
        Unassigned
      </button>
    );
  }
  return (
    <button type="button" aria-haspopup="menu" title="Reassign" onClick={(event) => onAssign(event.currentTarget)} className="-mx-1 flex min-w-0 items-center gap-1.5 rounded-sm px-1 hover:bg-surface-hover">
      {who.kind === "person" ? <Avatar name={who.initials} size={16} /> : <AgentMark agent={who.agent} />}
      <span className={who.kind === "agent" && who.mono ? "type-mono truncate text-text-muted" : "type-small truncate text-text-primary"}>{who.name}</span>
    </button>
  );
}
