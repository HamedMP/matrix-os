import { useCallback, useMemo, useState } from "react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitGallery } from "./RabbitGallery.js";
import { HatchFlow } from "./hatch/HatchFlow.js";
import { RabbitProfileView } from "./RabbitProfileView.js";
import { RabbitSidebar } from "./RabbitSidebar.js";
import { RabbitsClientError } from "./rabbits-client.js";
import { useRabbits, type RabbitComputerSource } from "./use-rabbits.js";
import { useRetireUndo } from "./use-retire-undo.js";

/**
 * The Rabbits surface: sidebar pane plus gallery or profile. Until WS-3's
 * sidebar pane renders, the pane shows inside the tab.
 */
export function RabbitsHome({ computers, initialView = "gallery", onOpenChat }: {
  /** Memoized by the host; one entry per signed-in Matrix computer. The first is the record computer for new rabbits. */
  computers: readonly RabbitComputerSource[];
  /** "hatch" opens straight into Hatch (the New rabbit command and New… menu). */
  initialView?: "gallery" | "hatch";
  /** Opens a rabbit's chat (Needs you fixes); hosts without chat tabs omit it. */
  onOpenChat?: (chatId: string) => void;
}) {
  const { slices, rabbits, refresh } = useRabbits(computers);
  const [selected, setSelected] = useState<{ computerId: string; rabbitId: string } | null>(null);
  const [hatching, setHatching] = useState(initialView === "hatch");
  const recordComputer = computers[0];
  const onNewRabbit = recordComputer ? () => { setSelected(null); setHatching(true); } : undefined;
  const [actionError, setActionError] = useState<string | null>(null);
  const retire = useRetireUndo(refresh);
  const clientFor = useCallback((computerId: string) => computers.find((computer) => computer.id === computerId)?.client, [computers]);
  const visible = useMemo(() => rabbits.filter((rabbit) => !retire.hidden.includes(`${rabbit.computerId}:${rabbit.rabbitId}`)), [rabbits, retire.hidden]);
  const computerOf = (rabbit: RabbitSummary) => (rabbit as RabbitSummary & { computerId?: string }).computerId ?? computers[0]?.id ?? "";

  const onOpen = (rabbit: RabbitSummary) => setSelected({ computerId: computerOf(rabbit), rabbitId: rabbit.rabbitId });
  const onRetire = (rabbit: RabbitSummary) => {
    const computerId = computerOf(rabbit);
    const client = clientFor(computerId);
    if (!client) return;
    setSelected(null);
    retire.retire(`${computerId}:${rabbit.rabbitId}`, rabbit.name, () => client.archive(rabbit.rabbitId, rabbit.revision));
  };
  const onPauseToggle = (rabbit: RabbitSummary) => {
    const client = clientFor(computerOf(rabbit));
    if (!client) return;
    const run = rabbit.status.state === "paused" ? client.resume(rabbit.rabbitId, rabbit.revision) : client.pause(rabbit.rabbitId, rabbit.revision);
    run.then((result) => {
      if (!result.ok) setActionError(`${rabbit.name} changed somewhere else. Showing the latest.`);
      refresh();
    }, (error: unknown) => {
      console.warn("[rabbits] pause failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
      setActionError(`${rabbit.name} couldn't be ${rabbit.status.state === "paused" ? "resumed" : "paused"}.`);
    });
  };
  const menu = { onOpen, onPauseToggle, onRetire };
  const selectedClient = selected ? clientFor(selected.computerId) : undefined;

  return (
    <div className="matrix-rabbits-host">
      <div className="matrix-rabbits-home">
        <RabbitSidebar rabbits={visible} currentId={selected?.rabbitId} onOpen={onOpen} onNewRabbit={onNewRabbit} />
        <div className="matrix-rabbits-main">
          {hatching && recordComputer ? (
            <HatchFlow client={recordComputer.client} onCancel={() => setHatching(false)} onHatched={(result) => {
              setHatching(false);
              setSelected({ computerId: recordComputer.id, rabbitId: result.rabbitId });
              refresh();
            }} />
          ) : selected && selectedClient ? (
            <RabbitProfileView key={`${selected.computerId}:${selected.rabbitId}`} client={selectedClient} rabbitId={selected.rabbitId}
              onBack={() => { setSelected(null); refresh(); }} onRetire={onRetire} onOpenChat={onOpenChat} />
          ) : (
            <RabbitGallery slices={slices} rabbits={visible} onRetry={refresh} onOpen={onOpen} onNewRabbit={onNewRabbit} menu={menu} />
          )}
          {retire.toast ? (
            <div className="matrix-rabbits-toast" role="status">
              {retire.toast.label} retired.
              <button type="button" onClick={() => retire.undo(retire.toast!.key)}>Undo</button>
            </div>
          ) : null}
          {retire.error ?? actionError ? (
            <div className="matrix-rabbits-toast" role="alert">
              {retire.error ?? actionError}
              <button type="button" onClick={() => { retire.dismissError(); setActionError(null); }}>Dismiss</button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
