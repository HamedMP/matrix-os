import { Zap } from "lucide-react";
import { AgentMark, Button, EmptyState, InfoTip, Pill, Switch } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { FIXTURE_HOOKS, FIXTURE_WATCHES } from "./fixtures";

/**
 * Settings › Watches and hooks (Figma 94.4 `3529:261978` / `3534:264200`): the conductor's watches
 * (trigger → action, no model, no cost; 256 per owner) and each harness's report hooks. The conductor
 * and hook-install routes don't exist yet, so a live session says so; `?fixture=figma` shows the frame.
 * For the Settings owner to mount on the Orchestration page (`features/settings`).
 */
export function WatchesHooksPage() {
  const fixture = fixtureActive("figma");
  return (
    <div className="flex flex-col gap-9">
      <section aria-label="Watches" className="flex flex-col gap-2">
        <div className="flex items-end gap-2 px-1">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="type-heading m-0 text-text-primary">Watches</h2>
            <p className="type-small m-0 text-text-muted">The conductor runs these. No model, no cost.</p>
          </span>
          {fixture ? <Button size="sm" variant="outline" onClick={() => notify({ tone: "info", title: "Design fixture", body: "Watches run on a real session." })}>Add watch</Button> : null}
        </div>
        {fixture ? (
          <>
            <div className="overflow-hidden rounded-[12px] border border-border-default">
              <div className="type-caption grid h-8 grid-cols-[200px_1fr_120px_48px] items-center border-b border-border-default px-4 text-text-muted"><span>When</span><span>Do</span><span>Last</span><span /></div>
              {FIXTURE_WATCHES.map((watch) => (
                <div key={watch.when} className="grid h-10 grid-cols-[200px_1fr_120px_48px] items-center border-b border-border-default px-4 last:border-b-0">
                  <span className={`type-mono ${watch.on ? "text-text-primary" : "text-text-faint"}`}>{watch.when}</span>
                  <span className={`type-body ${watch.on ? "text-text-primary" : "text-text-faint"}`}>{watch.does}</span>
                  <span className="type-small text-text-muted">{watch.last}</span>
                  <Switch label={`Watch ${watch.when}`} checked={watch.on} onChange={() => notify({ tone: "info", title: "Design fixture" })} />
                </div>
              ))}
            </div>
            <span className="type-small flex items-center gap-1 px-1 text-text-muted">
              6 of 256 · nudges: 3 per agent a day, then Needs you
              <InfoTip label="About watches">Each watch is a trigger and an action the conductor evaluates on your main computer. After 3 nudges in a day an agent goes to Needs you.</InfoTip>
            </span>
          </>
        ) : (
          <div className="rounded-[12px] border border-border-default">
            <EmptyState className="py-8" icon={Zap} title="The conductor isn't running yet" description="Watches like “idle 25 min → nudge” run here once your main computer has the conductor." />
          </div>
        )}
      </section>
      <section aria-label="Hooks" className="flex flex-col gap-2">
        <span className="flex flex-col gap-0.5 px-1">
          <h2 className="type-heading m-0 text-text-primary">Hooks</h2>
          <p className="type-small m-0 text-text-muted">Agents report turns, questions and stops.</p>
        </span>
        {fixture ? (
          <div className="overflow-hidden rounded-[12px] border border-border-default">
            {FIXTURE_HOOKS.map((hook) => (
              <div key={hook.harness} className="flex h-11 items-center gap-3 border-b border-border-default px-4 last:border-b-0">
                <AgentMark agent={hook.harness} size={16} />
                <span className="type-body-medium w-[160px] text-text-primary">{hook.label}</span>
                <span className="type-mono min-w-0 flex-1 truncate text-text-muted">{hook.events}</span>
                {hook.state === "installed" ? <Pill tone="done">Installed</Pill> : hook.state === "built_in" ? <Pill>Built in</Pill> : (
                  <Button size="sm" variant="outline" onClick={() => notify({ tone: "info", title: "Design fixture" })}>Install</Button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-[12px] border border-border-default">
            <EmptyState className="py-8" icon={Zap} title="Hook status isn't reported yet" description="Which harnesses report turns and questions to Matrix shows here once your computer reports it." />
          </div>
        )}
      </section>
    </div>
  );
}
