"use client";

import { useQuery } from "@tanstack/react-query";
import { localStamp, type StudioComputer } from "@matrix-os/contracts/mobile";

import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { readBrainDaily } from "./web-mobile-reach";

export const brainDailyQueryKey = (computerId: string, date: string) => ["web-mobile-brain-daily", computerId, date] as const;

/** M7.1 Today card (`3226:7639`): today's daily note captures, newest first (same as Native). */
export function WebBrainToday({ home, now }: { home: StudioComputer; now: Date }) {
  const date = localStamp(now).localDate;
  const daily = useQuery({
    queryKey: brainDailyQueryKey(home.id, date),
    queryFn: () => readBrainDaily(home, date),
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  // A computer without daily notes yet (older Matrix) shows no card rather than an error.
  if (!daily.data) return null;
  const heading = `Today · ${now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}`;
  const recent = daily.data.captured.slice(-5).reverse();
  return (
    <section aria-label={heading} className="mx-4 rounded-[14px] border border-border p-4">
      <h2 className="text-base font-semibold">{heading}</h2>
      {recent.length === 0 && !daily.data.note ? <p className="mt-1 text-sm text-muted-foreground">Nothing in today&apos;s note yet.</p> : null}
      {recent.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-2">
          {recent.map((item) => <li key={item.id} className="line-clamp-2 text-sm">{item.text}</li>)}
        </ul>
      ) : null}
    </section>
  );
}
