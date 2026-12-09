"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { pickWinnerView, type StudioComputer } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { ScreenHeader } from "./WebMobileSettingsScreens";
import { pickRaceWinner, readRace } from "./web-mobile-reach";

const POLL_MS = 5_000;

/**
 * M4.7 Race result · pick a winner (`3220:192029`) and M4.8 no finished run yet
 * (`3220:192159`) on Web Mobile, as Native draws them. Only a finished run whose
 * tests all passed can win; diffs, hunk merge and benchmarks stay on the desktop.
 */
export function WebRaceScreen({ computer, raceId, onBack, onPicked }: {
  computer: StudioComputer;
  raceId: string;
  onBack: () => void;
  onPicked: () => void;
}) {
  const queryClient = useQueryClient();
  const key = ["web-mobile-race", computer.id, raceId];
  const race = useQuery({ queryKey: key, queryFn: () => readRace(computer, raceId), refetchInterval: POLL_MS, retry: false });
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const view = race.data ? pickWinnerView(race.data) : null;

  const pick = async (entryId: string) => {
    if (!race.data) return;
    setBusy(entryId);
    setFailure(null);
    // No `finally`: the React Compiler can't lower one, so busy is cleared after the catch.
    try {
      queryClient.setQueryData(key, await pickRaceWinner(computer, race.data, entryId));
      onPicked();
    } catch (cause: unknown) {
      console.warn("[web-mobile] race pick failed", cause instanceof Error ? cause.name : typeof cause);
      setFailure("Couldn't pick it. The race may have changed; look again.");
    }
    setBusy(null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <ScreenHeader title={view?.title ?? "Pick a winner"} back="Inbox" subtitle={view?.subtitle} onBack={onBack} />
      <div className="flex flex-col gap-2.5 px-4 pb-6">
        {race.error ? <p role="alert" className="text-sm text-destructive">Couldn&apos;t load this race.</p> : null}
        {view ? <p className="text-sm text-muted-foreground">{view.summary}</p> : null}
        {view?.winner ? <p role="status" className="rounded-[14px] bg-secondary p-3 text-sm">{view.winner}</p> : null}
        {failure ? <p role="alert" className="text-sm text-destructive">{failure}</p> : null}
        {view?.rows.map((row, index) => (
          <div key={row.id} data-testid={`web-race-entry-${row.id}`} className={`flex flex-col gap-1.5 rounded-[14px] border p-3 ${index === 0 && row.pickable ? "border-foreground" : ""}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-sm font-medium">{row.label}</span>
              <span className={`text-xs ${row.tag === "Tests pass" ? "text-success" : row.tag.endsWith("failing") ? "text-destructive" : "text-muted-foreground"}`}>{row.tag}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{row.detail}</span>
              <span>{row.meta}</span>
            </div>
            {row.pickable ? (
              <Button variant={index === 0 ? "default" : "secondary"} className="min-h-11" disabled={busy !== null} onClick={() => void pick(row.id)}>{row.pickLabel}</Button>
            ) : null}
          </div>
        ))}
        {view?.waiting ? <Button variant="secondary" className="min-h-11" disabled>{view.waiting}</Button> : null}
      </div>
    </div>
  );
}
