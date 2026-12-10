import { ArrowRight, Columns2, GitBranch, GitPullRequest, ListChecks, RefreshCw, Workflow, type LucideIcon } from "lucide-react";
import { useCallback } from "react";
import { AgentMark, Button, cx, GlyphIcon, InfoTip, Pill, Select, SettingsRow, Switch, type SelectOption } from "@matrix-os/studio-ui";
import { useRunCommand } from "@/shell/commands";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useLocalP1 } from "../data/local-p1";
import { agentCoverage, type CoverageResult } from "../data/orchestration";
import { fetchInstalledAgents } from "../data/prefs-api";
import { useRemote } from "../data/use-remote";
import { Card, Section } from "../parts";
import { useSettings } from "../store";

const DEPTHS: SelectOption<string>[] = ["1", "2", "3", "4"].map((value) => ({ value, label: value }));

/** FIXTURE (`?fixture=figma`): 13.1's coverage on three computers. */
const FIXTURE: CoverageResult = {
  computers: 3,
  harnesses: [
    { id: "claude", name: "Claude", installed: true }, { id: "codex", name: "Codex", installed: true }, { id: "opencode", name: "OpenCode", installed: true },
    { id: "pi", name: "Pi", installed: false }, { id: "hermes", name: "Hermes", installed: false }, { id: "gemini", name: "Gemini", installed: false },
    { id: "antigravity", name: "Antigravity", installed: true },
  ],
};

const USES: ReadonlyArray<{ icon: LucideIcon; title: string; body: string; prompt: string }> = [
  { icon: ArrowRight, title: "Hand off an active task", body: "Transfer context to another agent.", prompt: "Hand this task off to codex on build-server with everything you know so far." },
  { icon: GitBranch, title: "Hand off to a worktree", body: "Hand off to a running branch agent.", prompt: "Hand this off to the agent working on the fix-ci worktree." },
  { icon: ListChecks, title: "Run a phased workflow", body: "Run dependent stages sequentially.", prompt: "Plan this in phases: spec, build, verify. Start each phase when the last one passes." },
  { icon: Columns2, title: "Run work in parallel", body: "Split independent tasks in parallel.", prompt: "Split this into independent tasks and run them in parallel on my computers." },
  { icon: GitPullRequest, title: "Split into smaller PRs", body: "Separate git worktree per worker.", prompt: "Split this change into small PRs, one worktree and worker per PR." },
];

/**
 * 13.1 Settings · Orchestration (`3079:28244`). Real data: which harnesses each computer has
 * (`/api/agents` per computer); the orchestration skill ships with Matrix, so it is present on every
 * computer that answers. Depth, auto-close and coordinator approvals have no route yet (local-p1).
 */
export function OrchestrationPage() {
  const fixture = fixtureActive("figma");
  const { computers } = useComputers();
  const slots = computers.map((computer) => computer.slot).join(",");
  const load = useCallback(async () => agentCoverage(await Promise.allSettled((slots ? slots.split(",") : ["primary"]).map((slot) => fetchInstalledAgents(slot)))), [slots]);
  const coverage = useRemote(`orchestration:${slots}`, load, !fixture);
  const data = fixture ? FIXTURE : coverage.data;
  const local = useLocalP1();
  const open = useSettings((state) => state.open);
  const run = useRunCommand();

  const use = async (prompt: string) => {
    try {
      await navigator.clipboard.writeText(prompt);
      notify({ tone: "info", title: "Example copied", body: "Paste it into the new chat and edit it." });
    } catch (error: unknown) {
      console.warn("[settings] copy failed", error instanceof Error ? error.name : typeof error);
    }
    run("chat.new");
  };

  return (
    <div className="flex flex-col gap-9">
      <Card className="flex flex-col px-5 pt-5 pb-2" label="Orchestration skill">
        <div className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-[10px] border border-border-default text-text-primary"><GlyphIcon glyph={Workflow} size={16} /></span>
          <h2 className="type-heading m-0 text-text-primary">Orchestration skill</h2>
          {data ? <Pill tone={data.computers ? "done" : "neutral"}>{data.computers ? `Installed on ${data.computers} computer${data.computers === 1 ? "" : "s"}` : "No computer answered"}</Pill> : null}
          <span className="flex-1" />
          <Button size="sm" variant="outline" icon={RefreshCw} loading={!fixture && coverage.status === "loading"} onClick={() => void coverage.reload()}>Re-check</Button>
        </div>
        <p className="type-small m-0 mt-3 border-b border-border-default pb-4 text-text-muted">Hand off, dispatch, and coordinate agents across computers.</p>
        <div className="flex flex-col gap-2 border-b border-border-default py-4">
          <span className="type-body-medium flex items-center gap-1 text-text-primary">
            Agent coverage
            <InfoTip label="About agent coverage">Harnesses a coordinator can start. Installed means at least one of your computers has it.</InfoTip>
          </span>
          <div className="flex flex-wrap gap-2">
            {data?.harnesses.map((harness) => (
              <span key={harness.id} className="flex h-7 items-center gap-1.5 rounded-md border border-border-default px-2">
                <AgentMark agent={harness.id} size={16} />
                <span className="type-small-medium text-text-primary">{harness.name}</span>
                <span className={cx("type-caption", harness.installed ? "text-tint-text-done" : "text-text-faint")}>{harness.installed ? "Installed" : "Missing"}</span>
              </span>
            ))}
            {!data ? <span className="type-small text-text-muted">{coverage.status === "loading" ? "Checking your computers…" : "Couldn't reach your computers. Re-check in a moment."}</span> : null}
          </div>
        </div>
        <div className="-mx-1 [&>*]:px-1 [&>*:last-child]:border-b-0">
          <SettingsRow title="Nested worker depth" description="Max nested worker depth (1 = flat)." control={<Select label="Nested worker depth" value={local.workerDepth} options={DEPTHS} onChange={(value) => local.set("workerDepth", value)} />} />
          <SettingsRow title="Auto-close finished workers" description="Auto-close finished workers after 2 min." control={<Switch label="Auto-close finished workers" checked={local.autoCloseWorkers} onChange={(on) => local.set("autoCloseWorkers", on)} />} />
          <SettingsRow title="Let coordinators approve worker permission prompts" description="Coordinator can approve worker prompts; you still see them." control={<Switch label="Let coordinators approve worker permission prompts" checked={local.coordinatorsApprove} onChange={(on) => local.set("coordinatorsApprove", on)} />} />
        </div>
      </Card>

      <Section title="How to use it" description="Ask a coordinator to split or hand off work.">
        <div className="grid grid-cols-2 gap-3">
          {USES.map((item) => (
            <button key={item.title} type="button" onClick={() => void use(item.prompt)} title={item.prompt} className="flex items-center gap-3 rounded-[12px] border border-border-default bg-surface-base px-4 py-4 text-left hover:bg-surface-hover">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border-default text-text-primary"><GlyphIcon glyph={item.icon} size={14} /></span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="type-body-medium text-text-primary">{item.title}</span>
                <span className="type-small text-text-muted">{item.body}</span>
              </span>
            </button>
          ))}
        </div>
      </Section>

      <Card>
        <SettingsRow title="Watches and hooks" description="What the conductor watches, and how agents report turns." onOpen={() => open("orchestration", "watches")} />
      </Card>
    </div>
  );
}

/** FIXTURE watches (94.4): no conductor watches route yet; the switches are kept on this device. */
const WATCHES = [
  { id: "idle", when: "idle 25 min", action: "Nudge: report or ask", last: "12m ago" },
  { id: "blocked", when: "blocked", action: "Notify me + phone", last: "1h ago" },
  { id: "layer-done", when: "layer done", action: "Spawn a verifier", last: "3h ago" },
  { id: "pr-review", when: "pr review < 5", action: "Wake the author", last: "—" },
  { id: "limit", when: "limit 90%", action: "Suggest Move", last: "20m ago" },
  { id: "ci-fail", when: "ci = fail", action: "Wake the author", last: "yesterday" },
] as const;

const HOOKS: ReadonlyArray<{ id: string; name: string; events: string; kind: "hooks" | "builtin" }> = [
  { id: "claude", name: "Claude Code", events: "Stop · Notification · PreToolUse", kind: "hooks" },
  { id: "codex", name: "Codex", events: "turn complete · permission", kind: "hooks" },
  { id: "antigravity", name: "Antigravity", events: "hooks.json", kind: "hooks" },
  { id: "opencode", name: "OpenCode", events: "permission.asked", kind: "hooks" },
  { id: "pi", name: "Pi", events: "Reports through matrix agents", kind: "builtin" },
];

const WATCH_COLS = "grid grid-cols-[200px_minmax(0,1fr)_110px_auto] items-center gap-3 px-4";

/**
 * 94.4 Settings · Watches and hooks (`3529:261978`). FIXTURE: the conductor's watch list and hook
 * install state have no route yet (gap); harness rows follow what your computers have installed.
 */
export function WatchesHooksPage() {
  const local = useLocalP1();
  const { computers } = useComputers();
  const slots = computers.map((computer) => computer.slot).join(",");
  const load = useCallback(async () => agentCoverage(await Promise.allSettled((slots ? slots.split(",") : ["primary"]).map((slot) => fetchInstalledAgents(slot)))), [slots]);
  const coverage = useRemote(`orchestration:${slots}`, load, !fixtureActive("figma"));
  const installed = new Set(coverage.data?.harnesses.filter((harness) => harness.installed).map((harness) => harness.id) ?? ["claude", "codex", "antigravity", "opencode", "pi"]);
  // "Last" fired times come from the conductor; on a live session nothing has reported yet.
  const fixture = fixtureActive("figma");
  return (
    <div className="flex flex-col gap-9">
      <Section
        title="Watches"
        description="The conductor runs these. No model, no cost."
        action={<Button size="sm" variant="outline" onClick={() => notify({ id: "add-watch", tone: "info", title: "Adding watches comes with the conductor", body: "These six cover the common cases meanwhile." })}>Add watch</Button>}
      >
        <Card label="Watches">
          <div role="row" className={`${WATCH_COLS} h-8 border-b border-border-default`}>
            <span className="type-caption text-text-faint">When</span>
            <span className="type-caption text-text-faint">Do</span>
            <span className="type-caption text-text-faint">Last</span>
            <span />
          </div>
          {WATCHES.map((watch) => {
            const enabled = !local.watchesOff[watch.id];
            return (
              <div key={watch.id} className={cx(WATCH_COLS, "h-10 border-b border-border-default", !enabled && "opacity-55")}>
                <code className="type-mono text-text-primary">{watch.when}</code>
                <span className="type-body text-text-primary">{watch.action}</span>
                <span className="type-small text-text-muted">{fixture ? watch.last : "—"}</span>
                <Switch label={`${watch.when}: ${watch.action}`} checked={enabled} onChange={(next) => local.set("watchesOff", { ...local.watchesOff, [watch.id]: !next })} />
              </div>
            );
          })}
        </Card>
        <p className="type-small m-0 flex items-center gap-1 text-text-muted">
          {`${WATCHES.length} of 256 · nudges: 3 per agent a day, then Needs you`}
          <InfoTip label="About nudges">After three nudges in a day the agent goes to Needs you instead of being nudged again.</InfoTip>
        </p>
      </Section>

      <Section
        title="Hooks"
        description="Agents report turns, questions and stops."
        action={<InfoTip label="About hooks">Hook install state comes with the conductor. Until then Studio reads agent state from the terminals.</InfoTip>}
      >
        <Card label="Hooks">
          {HOOKS.map((hook) => (
            <div key={hook.id} className="grid h-11 grid-cols-[200px_minmax(0,1fr)_auto] items-center gap-3 border-b border-border-default px-4">
              <span className="flex items-center gap-2"><AgentMark agent={hook.id} size={16} /><span className="type-body-medium text-text-primary">{hook.name}</span></span>
              <code className="type-mono truncate text-text-muted">{hook.events}</code>
              {hook.kind === "builtin" ? <Pill tone="neutral">Built in</Pill> : installed.has(hook.id) ? <Pill tone="neutral">Not checked</Pill> : <Pill tone="neutral">No harness</Pill>}
            </div>
          ))}
        </Card>
      </Section>
    </div>
  );
}
