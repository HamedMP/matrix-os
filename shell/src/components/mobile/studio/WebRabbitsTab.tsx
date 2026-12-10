"use client";

import { useQueries } from "@tanstack/react-query";
import { rabbitCardSpend, rabbitGallerySummary, sortRabbits, type RabbitRow, type RabbitRowState, type StudioComputer } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { RabbitGlyph } from "../m/icons";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { readRabbits } from "./web-mobile-reach";

/** WS-6's Rabbits built-in, where Hatch lives (`__rabbits__` on the combined build). */
const RABBITS_BUILTIN = "__rabbits__";

const PILL: Record<RabbitRowState, string> = {
  needs_you: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  error: "bg-red-500/15 text-red-700 dark:text-red-300",
  working: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  hatching: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  asleep: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  idle: "bg-secondary text-muted-foreground",
  paused: "bg-secondary text-muted-foreground",
  offline: "bg-secondary text-muted-foreground",
};

/** M6.1 Rabbit card (`3224:6941`): avatar, spend today, name, role · computer, status pill. */
function RabbitCard({ row }: { row: RabbitRow }) {
  const spend = rabbitCardSpend(row);
  return (
    <article
      data-testid={`web-rabbit-card-${row.computerId}/${row.id}`}
      aria-label={`${row.name}, ${row.career}, ${row.stateWord}, ${row.where}, ${row.today}`}
      className={`flex flex-col gap-1.5 rounded-[14px] border p-3 ${row.state === "needs_you" ? "border-orange-300 bg-orange-50/40 dark:border-orange-500/40 dark:bg-orange-500/5" : "border-border bg-background"}`}
    >
      <div className="flex items-start justify-between">
        {/* swarm-stub: WS-6 RabbitAvatar (plush heads) replaces this initial once eligible (D23). */}
        <span className="flex size-14 items-center justify-center rounded-full bg-secondary text-lg font-semibold" aria-hidden>{row.name.slice(0, 1)}</span>
        {spend ? <span className="text-xs text-muted-foreground">{spend}</span> : null}
      </div>
      <h3 className="truncate text-base font-semibold">{row.name}</h3>
      <p className="line-clamp-2 text-xs text-muted-foreground">{`${row.career} · ${row.where}`}</p>
      <span className={`self-start rounded-full px-2.5 py-0.5 text-xs font-medium ${PILL[row.state]}`}>{row.stateWord}</span>
    </article>
  );
}

/** M6.6 empty (`3224:7594`): what a rabbit is, and where to hatch one. */
function RabbitsEmpty({ onHatch }: { onHatch: () => void }) {
  return (
    <div data-testid="web-rabbits-empty" className="flex flex-col items-center gap-2 px-8 py-12 text-center">
      <span className="flex size-14 items-center justify-center rounded-full bg-secondary" aria-hidden><RabbitGlyph className="size-6" aria-hidden /></span>
      <p className="text-lg font-semibold">Hatch your first rabbit</p>
      <p className="text-sm text-muted-foreground">Hatch an agent that works in the background.</p>
      <Button className="mt-2 min-h-11" onClick={onHatch}>Hatch a rabbit</Button>
    </div>
  );
}

/** M6.1 Rabbits gallery on Web Mobile, the same rabbits as desktop R.1 (WS-6 records). */
export function RabbitsTab({ computers }: { computers: readonly StudioComputer[] }) {
  const openInClassic = useMobileShellStore((state) => state.openInClassic);
  const reachable = computers.filter((computer) => computer.availability === "available");
  const queries = useQueries({
    queries: reachable.map((computer) => ({
      queryKey: ["web-mobile-rabbits", computer.id],
      queryFn: () => readRabbits(computer),
      refetchInterval: 15_000,
      retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
    })),
  });
  const rows = sortRabbits(queries.flatMap((query) => query.data ?? []));
  const silent = reachable.filter((_, index) => queries[index]?.isError).map((computer) => computer.label);
  const loading = queries.some((query) => query.isPending);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="web-rabbits">
      <header className="px-4 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
        <h1 className="text-[30px] font-semibold leading-[41px]">Rabbits</h1>
        {loading ? null : <p className="text-sm text-muted-foreground">{rabbitGallerySummary(rows)}</p>}
      </header>
      {silent.length > 0 ? <p role="status" className="mx-4 rounded-md bg-secondary px-3 py-2 text-sm">{`Not heard from ${silent.join(", ")}.`}</p> : null}
      {!loading && rows.length === 0 && silent.length === 0 ? <RabbitsEmpty onHatch={() => openInClassic(RABBITS_BUILTIN)} /> : null}
      {rows.length > 0 ? (
        <section aria-label="Your rabbits" className="px-4">
          <h2 className="pb-2 pt-3 text-xs font-medium text-muted-foreground">{`Your rabbits · ${rows.length}`}</h2>
          <div className="grid grid-cols-2 gap-4">
            {rows.map((row) => <RabbitCard key={`${row.computerId}/${row.id}`} row={row} />)}
          </div>
        </section>
      ) : null}
    </div>
  );
}
