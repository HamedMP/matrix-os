"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { academyHomeView, type StudioComputer } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { ScreenHeader } from "./WebMobileSettingsScreens";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { dismissAcademyPick, readAcademyHome, startAcademyLesson } from "./web-mobile-reach";

const DOT: Record<"done" | "missed" | "today" | "future", string> = {
  done: "bg-success/20 text-success", missed: "bg-secondary text-muted-foreground", today: "border border-warning text-warning", future: "bg-secondary",
};

/**
 * M18.1 Academy today (`3361:228918`) on Web Mobile: streak, today's lesson,
 * the week, picks from AI Insights and track progress. Starting a lesson runs it
 * on this computer; the lesson screen (M18.2) is not built yet.
 */
export function WebAcademyHome({ home, onBack }: { home: StudioComputer; onBack: () => void }) {
  const queryClient = useQueryClient();
  const academy = useQuery({
    queryKey: ["web-mobile-academy-home", home.id],
    queryFn: () => readAcademyHome(home),
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const view = academy.data ? academyHomeView(academy.data) : null;

  const start = async (lessonId: string, project: string | null) => {
    setBusy(true);
    setNotice(null);
    try {
      await startAcademyLesson(home, lessonId, project);
      setNotice(`Lesson started on ${home.label}. Open it in Studio to follow along.`);
    } catch (cause: unknown) {
      console.warn("[web-mobile] lesson start failed", cause instanceof Error ? cause.name : typeof cause);
      setNotice("Couldn't start the lesson. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const dismiss = async (id: string) => {
    try {
      await dismissAcademyPick(home, id);
      void queryClient.invalidateQueries({ queryKey: ["web-mobile-academy-home", home.id] });
    } catch (cause: unknown) {
      console.warn("[web-mobile] pick dismiss failed", cause instanceof Error ? cause.name : typeof cause);
      setNotice("Couldn't dismiss that. Try again.");
    }
  };

  return (
    <div className="flex flex-1 flex-col gap-4 overflow-y-auto pb-4">
      <ScreenHeader title="Academy" back="More" subtitle={view?.subtitle} onBack={onBack} />
      {academy.error ? <p role="alert" className="px-4 text-sm">{academy.error instanceof WebFeatureUnsupportedError ? `Update Matrix on ${home.label} to use Academy.` : "Couldn't load Academy."}</p> : null}
      {view?.today && academy.data?.today ? (
        <section aria-label={view.today.title} className="mx-4 flex flex-col gap-2 rounded-[14px] border border-border p-4">
          <p className="text-xs font-medium uppercase text-muted-foreground">{view.today.label}</p>
          <h2 className="text-xl font-semibold">{view.today.title}</h2>
          <p className="text-sm text-muted-foreground">{view.today.detail}</p>
          <Button className="min-h-12 text-base font-semibold" disabled={busy} onClick={() => void start(view.today!.lessonId, academy.data!.today!.project)}>Start lesson</Button>
        </section>
      ) : null}
      {notice ? <p role="status" className="mx-4 text-sm">{notice}</p> : null}
      {view ? (
        <ul aria-label="This week" className="flex justify-between px-4">
          {view.week.map((day, index) => (
            <li key={index} aria-label={`${day.day} ${day.state}`} className="flex flex-col items-center gap-1 text-xs text-muted-foreground">
              <span aria-hidden="true" className={`flex size-9 items-center justify-center rounded-full ${DOT[day.state]}`}>{day.state === "done" ? "✓" : ""}</span>
              {day.day}
            </li>
          ))}
        </ul>
      ) : null}
      {view && view.picks.length > 0 ? (
        <div className="flex flex-col gap-2 px-4">
          <h2 className="text-xs font-medium text-muted-foreground">Picked from your history</h2>
          {view.picks.map((pick) => (
            <section key={pick.id} aria-label={pick.title} className="flex flex-col gap-1 rounded-[14px] border border-border p-3">
              <p className="flex items-center justify-between text-xs text-muted-foreground">
                From AI Insights
                <span className="rounded-md bg-warning/15 px-1.5 py-0.5 text-warning">{pick.severity}</span>
              </p>
              <p className="font-semibold">{pick.title}</p>
              <p className="text-xs text-muted-foreground">{pick.detail}</p>
              <div className="flex gap-2 pt-1">
                <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => void start(pick.lessonId, null)}>{pick.fix}</Button>
                <Button variant="ghost" className="min-h-11" onClick={() => void dismiss(pick.id)}>Dismiss</Button>
              </div>
            </section>
          ))}
        </div>
      ) : null}
      {view && view.tracks.length > 0 ? (
        <div className="flex flex-col gap-2 px-4">
          <h2 className="text-xs font-medium text-muted-foreground">Your tracks</h2>
          <ul className="flex flex-col gap-2">
            {view.tracks.map((track) => (
              <li key={track.id} aria-label={track.title} className="flex flex-col gap-2 rounded-[14px] border border-border p-3">
                <span className="flex items-center justify-between">
                  <span className="font-semibold">{track.title}</span>
                  <span className="text-sm text-muted-foreground">{track.progress}</span>
                </span>
                <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-secondary">
                  <span className="block h-full rounded-full bg-[var(--info)]" style={{ width: `${track.pct}%` }} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
