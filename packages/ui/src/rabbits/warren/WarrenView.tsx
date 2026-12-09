import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { WARREN_COLUMNS, type RabbitSummary, type Warren, type WarrenCard, type WarrenColumn } from "@matrix-os/contracts/rabbits";
import { BookOpen, Users } from "lucide-react";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { LoadError } from "../LoadError.js";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";
import { RabbitSelect } from "../RabbitSelect.js";

const COLUMN_LABEL: Record<WarrenColumn, string> = { up_next: "Up next", doing: "Doing", waiting_on_people: "Waiting on people", done_today: "Done today" };
const EMPTY_COLUMN: Record<WarrenColumn, string> = { up_next: "Nothing queued", doing: "Nobody is on it", waiting_on_people: "Nothing waiting on people", done_today: "Nothing finished today" };

const COLUMN_OPTIONS = WARREN_COLUMNS.map((column) => ({ value: column, label: COLUMN_LABEL[column] }));

function Card({ card, rabbits, onMove, busy }: { card: WarrenCard; rabbits: readonly RabbitSummary[]; onMove: (column: WarrenColumn) => void; busy: boolean }) {
  const rabbit = card.assignee?.kind === "rabbit" ? rabbits.find((entry) => entry.rabbitId === card.assignee!.ref) : undefined;
  return (
    <li className="matrix-warren-card" draggable={!busy} aria-busy={busy || undefined} onDragStart={(event: DragEvent) => event.dataTransfer.setData("text/plain", card.cardId)}>
      <span className="matrix-warren-card-title">{card.title}</span>
      {rabbit ? <span className="matrix-warren-card-owner"><RabbitAvatar look={rabbit.look} size={18} />{rabbit.name}</span>
        : card.assignee ? <span className="matrix-warren-card-owner">{card.assignee.ref}</span> : null}
      <RabbitSelect label={`Move ${card.title}`} value={card.column} options={COLUMN_OPTIONS} disabled={busy} onChange={onMove} />
    </li>
  );
}

/** R.6 "Hamed and Yuhan are in this warren": people members named in one line. */
function peopleLine(names: readonly string[]): string {
  const list = names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${list} ${names.length === 1 ? "is" : "are"} in this warren`;
}

/** R.6 Warren: a board (Up next, Doing, Waiting on people, Done today), shared memory and members. */
export function WarrenView({ client, warrenId, rabbits, onBack }: {
  client: RabbitsClient; warrenId: string; rabbits: readonly RabbitSummary[]; onBack: () => void;
}) {
  const [warren, setWarren] = useState<Warren | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [newCard, setNewCard] = useState("");
  const [newMemory, setNewMemory] = useState("");
  // Cards with a move in flight: their controls wait for the saved revision.
  const [moving, setMoving] = useState<string[]>([]);
  // A form whose save is in flight takes no second submit (no duplicate cards or notes).
  const submitting = useRef({ card: false, memory: false });
  const movingIds = new Set(moving);
  const reload = () => setGeneration((value) => value + 1);
  useEffect(() => {
    let cancelled = false;
    client.warrens.get(warrenId).then(
      (loaded) => { if (!cancelled) setWarren(loaded); },
      (failure: unknown) => {
        console.warn("[rabbits] warren unavailable", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
        if (!cancelled) setError("This warren couldn't load.");
      },
    );
    return () => { cancelled = true; };
  }, [client, warrenId, generation]);

  /** Runs a change and reloads the board; true when it saved. */
  const run = async (work: () => Promise<unknown>, message: string): Promise<boolean> => {
    let ok = false;
    try { await work(); setError(null); ok = true; } catch (failure: unknown) {
      console.warn("[rabbits] warren change failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      setError(failure instanceof RabbitsClientError && failure.code === "conflict" ? "Someone else moved it first. Showing the latest board."
        : failure instanceof RabbitsClientError && failure.code === "capacity" ? "This warren is full. Finish or remove a card first." : message);
    }
    reload();
    return ok;
  };
  // Optimistic: the card moves at once; its controls wait until the saved card (and revision) is back.
  const move = (card: WarrenCard, column: WarrenColumn) => {
    if (card.column === column || movingIds.has(card.cardId)) return;
    setMoving((current) => [...current, card.cardId]);
    setWarren((current) => current && { ...current, cards: current.cards.map((entry) => entry.cardId === card.cardId ? { ...entry, column } : entry) });
    void run(async () => {
      const saved = await client.warrens.moveCard(warrenId, card.cardId, { baseRevision: card.revision, column });
      setWarren((current) => current && { ...current, cards: current.cards.map((entry) => entry.cardId === saved.cardId ? saved : entry) });
    }, "That move didn't save.").then((ok) => {
      // A failed move goes back to its saved place at once, even if the reload fails too.
      if (!ok) setWarren((current) => current && { ...current, cards: current.cards.map((entry) => entry.cardId === card.cardId ? card : entry) });
    }).finally(() => setMoving((current) => current.filter((id) => id !== card.cardId)));
  };
  const drop = (column: WarrenColumn) => (event: DragEvent) => {
    event.preventDefault();
    const card = warren?.cards.find((entry) => entry.cardId === event.dataTransfer.getData("text/plain"));
    if (card) move(card, column);
  };
  const addCard = (event: FormEvent) => {
    event.preventDefault();
    const title = newCard.trim();
    if (!title) return;
    if (submitting.current.card) return;
    submitting.current.card = true;
    // The text stays until the card saves; newer typing is never overwritten.
    void run(() => client.warrens.addCard(warrenId, { title, column: "up_next" }), "The card didn't save.")
      .then((ok) => { if (ok) setNewCard((current) => current.trim() === title ? "" : current); })
      .finally(() => { submitting.current.card = false; });
  };
  const addMemory = (event: FormEvent) => {
    event.preventDefault();
    const text = newMemory.trim();
    if (!text) return;
    if (submitting.current.memory) return;
    submitting.current.memory = true;
    void run(() => client.warrens.addMemory(warrenId, text), "That note didn't save.")
      .then((ok) => { if (ok) setNewMemory((current) => current.trim() === text ? "" : current); })
      .finally(() => { submitting.current.memory = false; });
  };
  const addRabbit = (rabbitId: string) => {
    if (!warren) return;
    void run(() => client.warrens.addMember(warrenId, warren.revision, { kind: "rabbit", ref: rabbitId }), "That rabbit wasn't added.");
  };

  if (!warren) {
    return <div className="matrix-rabbit-profile"><button type="button" className="matrix-rabbit-back" onClick={onBack}>Back to rabbits</button>
      {error ? <LoadError message={error} onRetry={() => { setError(null); reload(); }} /> : null}</div>;
  }
  const memberIds = new Set(warren.rabbitIds);
  const members = rabbits.filter((rabbit) => memberIds.has(rabbit.rabbitId));
  const people = warren.members.filter((member) => member.kind === "person").map((member) => member.ref);
  const candidates = rabbits.filter((rabbit) => !memberIds.has(rabbit.rabbitId));
  return (
    <div className="matrix-warren">
      <header className="matrix-rabbits-header">
        <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back</button>
        <h1>{warren.name}</h1>
        <span className="matrix-rabbits-count">Warren · {warren.rabbitIds.length} {warren.rabbitIds.length === 1 ? "rabbit" : "rabbits"}{warren.people ? `, ${warren.people} people` : ""}</span>
        <span className="matrix-rabbits-header-spacer" />
        {candidates.length ? (
          <RabbitSelect label="Add rabbit" value="" options={candidates.map((rabbit) => ({ value: rabbit.rabbitId, label: rabbit.name }))} onChange={addRabbit} />
        ) : null}
      </header>
      {error ? <div className="matrix-rabbits-stale" role="alert">{error}</div> : null}
      <div className="matrix-warren-body">
        <div className="matrix-warren-board">
          {WARREN_COLUMNS.map((column) => {
            const cards = warren.cards.filter((card) => card.column === column);
            return (
              <section key={column} className="matrix-warren-column" aria-label={COLUMN_LABEL[column]} onDragOver={(event) => event.preventDefault()} onDrop={drop(column)}>
                <h2>{COLUMN_LABEL[column]}</h2>
                {cards.length === 0 ? <p className="matrix-rabbit-empty-line">{EMPTY_COLUMN[column]}</p> : null}
                <ul>{cards.map((card) => <Card key={card.cardId} card={card} rabbits={rabbits} busy={movingIds.has(card.cardId)} onMove={(next) => move(card, next)} />)}</ul>
                {column === "up_next" ? <form onSubmit={addCard}><input aria-label="Add a card" placeholder="Add a card" maxLength={200} value={newCard} onChange={(event) => setNewCard(event.target.value)} /></form> : null}
              </section>
            );
          })}
        </div>
        <aside className="matrix-warren-side">
          <h2>Shared memory</h2>
          <ul className="matrix-warren-memory">{warren.memory.map((item) => <li key={item.itemId}><BookOpen aria-hidden="true" size={14} />{item.text}</li>)}</ul>
          <form onSubmit={addMemory}><input aria-label="Add to shared memory" placeholder="Add something everyone should know" maxLength={500} value={newMemory} onChange={(event) => setNewMemory(event.target.value)} /></form>
          <h2>Members</h2>
          {members.length === 0 ? <p className="matrix-rabbit-empty-line">No rabbits yet.</p> : null}
          <ul className="matrix-warren-members">{members.map((rabbit) => <li key={rabbit.rabbitId} className="matrix-warren-member"><RabbitAvatar look={rabbit.look} size={24} />{rabbit.name}<span>{rabbit.career}</span></li>)}</ul>
          {people.length ? <p className="matrix-warren-people"><Users aria-hidden="true" size={14} />{peopleLine(people)}</p> : null}
        </aside>
      </div>
    </div>
  );
}
