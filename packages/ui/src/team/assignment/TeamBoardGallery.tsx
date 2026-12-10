import { useState, type FormEvent } from "react";
import { Building2, Plus } from "lucide-react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Button } from "../../Button.js";
import { Dialog } from "../../Dialog.js";
import { Input } from "../../Input.js";
import { AgentMark } from "../../studio/primitives/AgentMark.js";
import { Pill } from "../../studio/primitives/Pill.js";
import { SidebarSearch } from "../../studio/primitives/SidebarSearch.js";
import { Status } from "../../studio/primitives/Status.js";
import { boardActivity, boardAssigneeGroups, boardAudience, boardColumns, boardTickets, type BoardAssignee, type BoardTicket } from "./team-board-fixture.js";
import "./team-board-gallery.css";

const audiences = [
  { id: "everyone", label: "Everyone" }, { id: "people", label: "People" }, { id: "agents", label: "Agents" },
] as const;
const maxPreviewTickets = 100;

function AssigneeMark({ assignee }: { assignee: BoardAssignee }) {
  if (assignee.harness) return <AgentMark agent={assignee.harness} />;
  if (assignee.mark) return <Building2 size={16} aria-hidden />;
  return <span className="team-board-avatar" data-person={assignee.id} aria-hidden>{assignee.initials}</span>;
}

function Ticket({ ticket, onAssign }: { ticket: BoardTicket; onAssign: (assignee: BoardAssignee) => void }) {
  return <article className="team-board-card" aria-label={`${ticket.id} · ${ticket.title}`}>
    <div className="team-board-ticket-id">{ticket.id} {ticket.priority && <span>{ticket.priority}</span>}</div>
    <div>{ticket.title}</div>
    <div className="team-board-card-footer">
      <Dropdown.Root modal={false}>
        <Dropdown.Trigger asChild>
          <Button type="button" tone="studio" variant="ghost" size="sm" className="team-board-assignee" aria-label={`Assign ${ticket.id}`}>
            {ticket.assignee ? <><AssigneeMark assignee={ticket.assignee} /><span>{ticket.assignee.name}</span></> : "Unassigned"}
          </Button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content className="st-root st-menu team-board-assign" align="start" sideOffset={4} collisionPadding={8} aria-label={`Assign ${ticket.id}`}>
            <Dropdown.Label className="team-board-assign-title">Assign {ticket.id} to…</Dropdown.Label>
            {boardAssigneeGroups.map(({ id, label, options }) => <Dropdown.Group key={id}>
              <Dropdown.Label className="st-menu-label">{label}</Dropdown.Label>
              {options.map(assignee => <Dropdown.Item key={assignee.id} className="st-menu-item"
                aria-label={`${assignee.name}, ${assignee.availability}`} onSelect={() => onAssign(assignee)}>
                <span className="team-board-assign-mark" aria-hidden><AssigneeMark assignee={assignee} /></span>
                <span className="st-menu-item-label">{assignee.name}</span>
                <span className="team-board-assign-detail">{assignee.availability}</span>
              </Dropdown.Item>)}
            </Dropdown.Group>)}
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
      {ticket.badge && <Pill tone={ticket.badge.tone}>{ticket.badge.label}</Pill>}
    </div>
  </article>;
}

/** Local, development-only reference for Figma 5.7 (3065:20582). */
export function TeamBoardGallery() {
  const [tickets, setTickets] = useState(boardTickets);
  const [audience, setAudience] = useState<(typeof audiences)[number]["id"]>("everyone");
  const [query, setQuery] = useState("");
  const [newTicket, setNewTicket] = useState(false);
  const [title, setTitle] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = tickets.filter(ticket =>
    (audience === "everyone" || boardAudience(ticket.assignee) === audience) &&
    `${ticket.id} ${ticket.title}`.toLowerCase().includes(needle),
  );

  function closeNewTicket() {
    setTitle("");
    setNewTicket(false);
  }

  function createTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    setTickets(current => current.length >= maxPreviewTickets ? current : [
      { id: `ENG-${821 + current.length - boardTickets.length}`, title: trimmed, column: "backlog" }, ...current,
    ]);
    setQuery("");
    setAudience("everyone");
    closeNewTicket();
  }

  return <section className="team-board-gallery" aria-label="Team board preview">
    <header className="team-board-header">
      <h2>Team board</h2><span className="team-board-project">matrix-os · Linear ENG fixture</span>
      <div className="team-board-filters" aria-label="Filter tickets by assignee" role="group">
        {audiences.map(option => <Button key={option.id} type="button" tone="studio" variant="ghost" size="sm"
          aria-pressed={option.id === audience} onClick={() => setAudience(option.id)}>{option.label}</Button>)}
      </div>
      <SidebarSearch value={query} onChange={setQuery} placeholder="Find a ticket" shortcut="" />
      <Button type="button" tone="studio" size="sm" disabled={tickets.length >= maxPreviewTickets} onClick={() => setNewTicket(true)}><Plus aria-hidden size={14} />New ticket</Button>
    </header>
    <div className="team-board-body">
      <div className="team-board-columns">
        {boardColumns.map(({ id, label }) => {
          const column = visible.filter(ticket => ticket.column === id);
          return <section key={id} aria-label={label}>
            <h3>{label} <span>{column.length}</span></h3>
            {column.map(ticket => <Ticket key={ticket.id} ticket={ticket} onAssign={assignee =>
              setTickets(current => current.map(item => item.id === ticket.id ? { ...item, assignee } : item))} />)}
          </section>;
        })}
        {visible.length === 0 && <p className="team-board-empty" role="status">No matching tickets</p>}
      </div>
      <aside className="team-board-activity" aria-label="Team activity">
        <h3>Who is on what</h3>
        <ul>{boardActivity.map(({ assignee, label, detail, status }) => <li className="team-board-card" key={assignee.id}>
          <AssigneeMark assignee={assignee} />
          <div><strong>{label}</strong><span>{detail}</span></div>
          <Status status={status} />
        </li>)}</ul>
      </aside>
    </div>
    <Dialog open={newTicket} onClose={closeNewTicket} tone="studio" aria-label="New ticket">
      <form className="team-board-create" onSubmit={createTicket}>
        <h3>New ticket</h3>
        <label>Title<Input tone="studio" required maxLength={100} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <div><Button type="button" tone="studio" variant="outline" onClick={closeNewTicket}>Cancel</Button>
          <Button type="submit" tone="studio" disabled={!title.trim()}>Create ticket</Button></div>
      </form>
    </Dialog>
  </section>;
}
