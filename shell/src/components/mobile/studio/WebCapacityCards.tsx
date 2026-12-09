"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { capacityCards, type StudioComputer } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { approveJobComputer, readCapacity, reclaim } from "./web-mobile-reach";

const capacityKey = (computerId: string) => ["web-mobile-capacity", computerId] as const;

/**
 * M17.9 on top of Needs you (`3372:297789`), Web Mobile: reclaim memory on a
 * pressured computer (all idle items, or the ones chosen) and approve a job
 * computer for work that does not fit. Wait hides the suggestion on this phone.
 */
export function WebCapacityCards({ home }: { home: StudioComputer }) {
  const queryClient = useQueryClient();
  const capacity = useQuery({
    queryKey: capacityKey(home.id),
    queryFn: () => readCapacity(home),
    refetchInterval: 30_000,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [waited, setWaited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!capacity.data) return null;
  const cards = capacityCards(capacity.data);
  const proposal = cards.reclaim ? capacity.data.reclaim.find((candidate) => candidate.id === cards.reclaim!.proposalId) : undefined;
  const job = cards.job && cards.job.jobLabel !== waited ? cards.job : null;

  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setChoosing(false);
      setChosen([]);
      void queryClient.invalidateQueries({ queryKey: capacityKey(home.id) });
    } catch (cause: unknown) {
      console.warn("[web-mobile] capacity action failed", cause instanceof Error ? cause.name : typeof cause);
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 px-4 pb-2">
      {cards.reclaim && proposal ? (
        <section aria-label={cards.reclaim.title} className="rounded-[14px] bg-warning/10 p-3">
          <h2 className="font-semibold text-warning">{cards.reclaim.title}</h2>
          <p className="text-xs text-warning">{cards.reclaim.detail}</p>
          {choosing ? (
            <div className="mt-2 flex flex-col">
              {cards.reclaim.items.map((item) => (
                <label key={item.id} className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4"
                    aria-label={`${item.label}, ${item.size}`}
                    checked={chosen.includes(item.id)}
                    onChange={(event) => setChosen((current) => (event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id)))}
                  />
                  <span className="flex-1">{item.label}</span>
                  <span className="text-xs text-muted-foreground">{`${item.size} · undo: ${item.undo}`}</span>
                </label>
              ))}
              <Button className="mt-1 min-h-11" disabled={chosen.length === 0 || busy} onClick={() => void run(() => reclaim(home, proposal, chosen), "Couldn't reclaim. Try again.")}>
                {`Reclaim ${chosen.length} selected`}
              </Button>
            </div>
          ) : (
            <div className="mt-2 flex gap-2">
              <Button className="min-h-11" disabled={busy} onClick={() => void run(() => reclaim(home, proposal, null), "Couldn't reclaim. Try again.")}>{cards.reclaim.button}</Button>
              <Button variant="secondary" className="min-h-11" onClick={() => setChoosing(true)}>Choose</Button>
            </div>
          )}
        </section>
      ) : null}
      {job ? (
        <section aria-label={job.title} className="rounded-[14px] bg-[var(--info)]/10 p-3">
          <h2 className="font-semibold text-[var(--info-text)]">{job.title}</h2>
          <p className="text-xs text-[var(--info-text)]">{job.detail}</p>
          <div className="mt-2 flex gap-2">
            <Button className="min-h-11" disabled={busy} onClick={() => void run(() => approveJobComputer(home, job.goalId, job.jobLabel), "Couldn't start the job computer. Try again.")}>Approve</Button>
            <Button variant="secondary" className="min-h-11" onClick={() => setWaited(job.jobLabel)}>Wait</Button>
          </div>
        </section>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
