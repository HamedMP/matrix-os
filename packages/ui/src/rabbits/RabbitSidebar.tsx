import { useContext, useRef, useState, type FormEvent } from "react";
import type { RabbitSummary, WarrenSummary } from "@matrix-os/contracts/rabbits";
import { LayoutGrid, Plus, Search } from "lucide-react";
import { Button } from "../Button.js";
import { SidebarSearch } from "../studio/primitives/SidebarSearch.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";
import { Input } from "../Input.js";
import { RabbitAvatar } from "./RabbitAvatar.js";
import { RabbitStatusDot } from "./RabbitStatePill.js";
import { RABBIT_STATE_LABEL, formatRabbitToday, rabbitRoleLine } from "./rabbit-format.js";

/** R.1 sidebar pane: Your rabbits, Org rabbits (Wave 3) and Templates. */
function WarrensSection({ warrens, rabbits, onOpenWarren, onNewWarren }: {
  warrens: readonly WarrenSummary[]; rabbits: readonly RabbitSummary[];
  onOpenWarren?: (warrenId: string) => void; onNewWarren?: (name: string) => Promise<string | null>;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  const studio = useContext(RabbitStudioPresentation);
  const [failure, setFailure] = useState<string | null>(null);
  // One create at a time: a second Enter while the first is saving does nothing.
  const creating = useRef(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (creating.current) return;
    const name = naming?.trim();
    if (!name || !onNewWarren) { setNaming(null); return; }
    creating.current = true;
    try {
      // The form closes only once the warren exists; a failure keeps the name and says why.
      const error = await onNewWarren(name);
      setFailure(error);
      if (!error) setNaming(null);
    } finally {
      creating.current = false;
    }
  };
  return (
    <>
      <h2 className="matrix-rabbits-sidebar-heading" title="A group of rabbits that share work.">Warrens</h2>
      <ul>
        {warrens.map((warren) => {
          const memberIds = new Set(warren.rabbitIds);
          const members = rabbits.filter((rabbit) => memberIds.has(rabbit.rabbitId)).slice(0, 3);
          return (
            <li key={warren.warrenId}>
              <button type="button" className="matrix-rabbit-row" onClick={() => onOpenWarren?.(warren.warrenId)} disabled={!onOpenWarren}
                aria-label={`${warren.name}, ${warren.rabbitIds.length} rabbits`}>
                <span className="matrix-warren-stack" aria-hidden="true">{members.map((rabbit) => <RabbitAvatar key={rabbit.rabbitId} look={rabbit.look} size={20} />)}</span>
                <span className="matrix-rabbit-row-copy"><span className="matrix-rabbit-row-name">{warren.name}</span></span>
                <span className="matrix-rabbit-row-cost">{warren.rabbitIds.length}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {onNewWarren ? (naming === null
        ? <Button variant="ghost" size="sm" tone={studio ? "studio" : undefined} className="matrix-rabbits-navigation-action" onClick={() => setNaming("")}>
          <Plus aria-hidden="true" size={14} />New warren
        </Button>
        : <form onSubmit={(event) => void submit(event)}>
          <input aria-label="Warren name" placeholder="Warren name" maxLength={60} value={naming} onChange={(event) => { setNaming(event.target.value); setFailure(null); }} />
          {failure ? <p role="alert" className="matrix-rabbits-sidebar-error">{failure}</p> : null}
        </form>)
        : null}
    </>
  );
}

export function RabbitSidebar({ rabbits, currentId, onOpen, onNewRabbit, onTemplates, onHatchByChat, warrens = [], onOpenWarren, onNewWarren, templateCount, currentAction, search: controlledSearch }: {
  /** Controlled search query; omitted, the sidebar keeps its own. */
  search?: { query: string; onQueryChange: (query: string) => void };
  /** Which navigation row is the open page (R.5b New rabbit, 34.1 Rabbit templates). */
  currentAction?: "new" | "templates";
  /** Size of the template catalog (R.1 "Rabbit templates · 24"); omitted until it loads. */
  templateCount?: number;
  warrens?: readonly WarrenSummary[];
  onOpenWarren?: (warrenId: string) => void;
  /** Resolves to null once created, or to safe copy explaining the failure. */
  onNewWarren?: (name: string) => Promise<string | null>;
  rabbits: readonly RabbitSummary[];
  currentId?: string;
  onOpen?: (rabbit: RabbitSummary) => void;
  onNewRabbit?: () => void;
  onTemplates?: () => void;
  onHatchByChat?: () => void;
}) {
  const [ownQuery, setOwnQuery] = useState("");
  // The host may hold the query so it survives the sidebar moving between the inline panel and the Studio rail.
  const query = controlledSearch?.query ?? ownQuery;
  const setQuery = controlledSearch?.onQueryChange ?? setOwnQuery;
  const studio = useContext(RabbitStudioPresentation);
  const search = query.trim().toLowerCase();
  const matches = rabbits.filter((rabbit) => !search || [rabbit.name, rabbit.handle, rabbit.career].some((value) => value.toLowerCase().includes(search)));
  const personal = matches.filter((rabbit) => rabbit.scope === "personal");
  const org = matches.filter((rabbit) => rabbit.scope === "org");
  const row = (rabbit: RabbitSummary) => (
    <li key={rabbit.rabbitId}>
      <button type="button" className="matrix-rabbit-row" aria-current={rabbit.rabbitId === currentId ? "page" : undefined}
        aria-label={`${rabbit.name}, ${RABBIT_STATE_LABEL[rabbit.status.state]}`} onClick={() => onOpen?.(rabbit)} disabled={!onOpen}>
        <RabbitAvatar look={rabbit.look} size={26} />
        <span className="matrix-rabbit-row-copy">
          <span className="matrix-rabbit-row-name">{rabbit.name}<RabbitStatusDot status={rabbit.status} /></span>
          <span className="matrix-rabbit-row-role">{rabbit.isMatrixRabbit ? `${rabbit.career} · everywhere` : rabbitRoleLine(rabbit)}</span>
        </span>
        <span className="matrix-rabbit-row-cost">{formatRabbitToday(rabbit.today)}</span>
      </button>
    </li>
  );
  return (
    <nav className="matrix-rabbits-sidebar" aria-label="Rabbits">
      {studio ? <SidebarSearch value={query} onChange={setQuery} placeholder="Search rabbits" /> : <div className="matrix-rabbits-search">
        <Search aria-hidden="true" size={14} />
        <Input type="search" aria-label="Search rabbits" placeholder="Search rabbits" value={query} onChange={(event) => setQuery(event.target.value)}
          style={{ background: "var(--bg-hover, var(--secondary))", border: 0, borderRadius: 8, height: 28, padding: "0 8px 0 28px", fontSize: 13 }} />
      </div>}
      {onNewRabbit ? <div className="matrix-rabbits-new">
        <Button variant="ghost" size="sm" tone={studio ? "studio" : undefined} className="matrix-rabbits-navigation-action" aria-current={currentAction === "new" ? "page" : undefined} onClick={onNewRabbit}>
          <Plus aria-hidden="true" size={14} />New rabbit
        </Button>
        {onHatchByChat ? <Button variant="ghost" size="sm" onClick={onHatchByChat}>hatch by chat</Button> : null}
      </div> : null}
      <h2 className="matrix-rabbits-sidebar-heading">Your rabbits</h2>
      <ul>{personal.map(row)}</ul>
      {search && !matches.length ? <p className="matrix-rabbits-search-empty" role="status">No rabbits match.</p> : null}
      <WarrensSection warrens={warrens} rabbits={rabbits} onOpenWarren={onOpenWarren} onNewWarren={onNewWarren} />
      {org.length ? <><h2 className="matrix-rabbits-sidebar-heading">Org rabbits</h2><ul>{org.map(row)}</ul></> : null}
      {onTemplates ? <>
        <h2 className="matrix-rabbits-sidebar-heading">Templates</h2>
        <Button variant="ghost" size="sm" tone={studio ? "studio" : undefined} className="matrix-rabbits-navigation-action" aria-current={currentAction === "templates" ? "page" : undefined} onClick={onTemplates}>
          <LayoutGrid aria-hidden="true" size={14} />Rabbit templates{templateCount ? ` · ${templateCount}` : ""}
        </Button>
      </> : null}
    </nav>
  );
}
