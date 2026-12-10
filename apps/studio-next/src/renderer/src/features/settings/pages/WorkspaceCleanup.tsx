import { Button, InfoTip, Pill, Select, SettingsRow, Switch } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { Card, Section } from "../parts";

/** DESIGN FIXTURE (`?fixture=figma`, 18.11 `3086:38033`): the drawn inventory on build-server. */
const FIGMA_ITEMS = [
  { id: "a", name: "task/dark-mode-toggle", kind: "worktree · matrix-os", why: "PR #214 merged 9d ago", size: "2.1 GB", kept: false },
  { id: "b", name: "perf/trace", kind: "worktree · matrix-os", why: "branch closed 12d ago", size: "1.8 GB", kept: false },
  { id: "c", name: "preview :5174", kind: "stopped dev server", why: "no visits in 3h", size: "0.4 GB", kept: false },
  { id: "d", name: "ux/settings", kind: "worktree · matrix-os", why: "3 uncommitted files", size: "1.2 GB", kept: true },
];
const AFTER_DAYS = [{ value: "7", label: "after 7 days" }];
const AFTER_HOURS = [{ value: "2", label: "after 2 hours" }];

const COLUMNS = "grid grid-cols-[356px_182px_minmax(0,1fr)_72px] items-center px-[14px]";

/**
 * 18.11 Settings · Workspace cleanup (`3086:38033`): automatic cleanup rules, then what's ready to
 * clean with sizes. No computer lists finished worktrees or idle previews with sizes, and nothing
 * removes them yet (backend gap: studio-next-gaps.md "round 3 settings"). The live page says so and
 * states the one rule that already holds: uncommitted work is never touched. `?fixture=figma` draws the design.
 */
export function WorkspaceCleanupPage() {
  const fixture = fixtureActive("figma");
  return (
    <>
      <header className="flex flex-col gap-0.5">
        <h1 className="type-title m-0 text-text-primary">Workspace cleanup</h1>
        <p className="type-small m-0 text-text-muted">Remove finished worktrees, stopped previews, old builds.</p>
      </header>
      <Section title="Automatic cleanup" className="mt-6">
        <Card label="Automatic cleanup">
          {fixture ? (
            <SettingsRow
              title="Clean up finished worktrees"
              description="Merged or closed branches only."
              control={<span className="flex items-center gap-3"><Select label="Clean up finished worktrees" value="7" options={AFTER_DAYS} onChange={() => undefined} /><Switch label="Clean up finished worktrees" checked onChange={() => undefined} /></span>}
            />
          ) : (
            <SettingsRow
              title="Clean up finished worktrees"
              description="Matrix doesn't remove worktrees on its own yet."
              control={<span className="flex items-center gap-2"><Pill tone="neutral">Off</Pill><InfoTip label="About cleanup">When it arrives, only merged or closed branches are removed, after the delay you choose.</InfoTip></span>}
            />
          )}
          <SettingsRow title="Never touch uncommitted work" description="Uncommitted or unpushed worktrees are kept." control={<Pill tone="done">Always on</Pill>} />
          {fixture ? (
            <SettingsRow
              title="Stop idle previews"
              description="Dev servers with no visits."
              control={<span className="flex items-center gap-3"><Select label="Stop idle previews" value="2" options={AFTER_HOURS} onChange={() => undefined} /><Switch label="Stop idle previews" checked onChange={() => undefined} /></span>}
            />
          ) : null}
        </Card>
      </Section>
      <Section
        title="Ready to clean"
        description={fixture ? "6.4 GB on build-server" : "Nothing listed yet."}
        className="mt-6"
        action={fixture ? <Button size="sm" variant="primary">Clean all</Button> : undefined}
      >
        <Card label="Ready to clean">
          <div role="row" className={`${COLUMNS} h-[31px] border-b border-border-default`}>
            <span className="type-caption text-text-faint">Item</span>
            <span className="type-caption text-text-faint">Why</span>
            <span className="type-caption text-text-faint">Size</span>
            <span />
          </div>
          {fixture ? FIGMA_ITEMS.map((item) => (
            <div key={item.id} role="row" className={`${COLUMNS} h-11 border-b border-border-default`}>
              <span className="flex min-w-0 flex-col">
                <span className="type-body-medium truncate text-text-primary">{item.name}</span>
                <span className="type-caption truncate text-text-muted">{item.kind}</span>
              </span>
              <span className="type-small truncate text-text-muted">{item.why}</span>
              <span className="type-mono text-text-muted">{item.size}</span>
              <span>{item.kept ? <Pill tone="needs-you">Kept</Pill> : <Button size="sm" variant="ghost">Clean</Button>}</span>
            </div>
          )) : (
            <p className="type-small m-0 px-[14px] py-3.5 text-text-muted">Finished worktrees and stopped previews will show here with their size, so you can clean them in one click.</p>
          )}
        </Card>
      </Section>
    </>
  );
}
