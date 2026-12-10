import { BarChart3, GitPullRequest, Plus, Puzzle, Search, SquareTerminal } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, InfoTip, Pill, Switch } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { useWorkspace } from "@/platform/workspace";
import { fetchPlugins, restErrorCopy, type Plugin } from "../data/rest-api";
import { pluginLine } from "../data/rest-model";
import { Card, Section, SkeletonRows } from "../parts";
import { useSettings } from "../store";
import { CardNote, ListRow } from "./rest-parts";

/** DESIGN FIXTURE (`?fixture=figma`, Figma 17.6 `3086:34247`). */
const FIGMA_PLUGINS = [
  { id: "usage", icon: BarChart3, name: "Usage meter", sub: "Per-harness spend in status bar · Matrix", on: true },
  { id: "pr", icon: GitPullRequest, name: "PR checks", sub: "CI and review status on tabs · Matrix", on: true },
  { id: "pomodoro", icon: Puzzle, name: "Pomodoro", sub: "Community · focus timer in the status bar", on: false },
];
const FIGMA_HOOKS = [
  { id: "after", name: "After an agent finishes", command: "bun run check:patterns" },
  { id: "before", name: "Before an agent runs a shell command", command: "scripts/guard.sh $COMMAND" },
];

const STATUS: Record<string, { label: string; tone: "done" | "failed" | "neutral" }> = {
  loaded: { label: "Loaded", tone: "done" }, failed: { label: "Failed", tone: "failed" }, error: { label: "Failed", tone: "failed" }, disabled: { label: "Off", tone: "neutral" },
};

/**
 * 17.6 Settings · Plugins & hooks (`3086:34247`). Plugins: what the Main computer loaded
 * (`GET /api/plugins`); there is no enable/disable route yet, so live rows show their state, not a
 * switch. Hooks are the orchestration watches (94.4): "Watches and hooks" opens them.
 */
export function PluginsHooksPage() {
  const fixture = fixtureActive("figma");
  const [plugins, setPlugins] = useState<Plugin[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const open = useSettings((state) => state.open);

  useEffect(() => {
    if (fixture) return;
    let live = true;
    fetchPlugins().then(
      (next) => { if (live) setPlugins(next); },
      (error: unknown) => { if (live) setFailed(restErrorCopy(error, "plugins")); },
    );
    return () => { live = false; };
  }, [fixture]);

  return (
    <>
      <Section title="Plugins" description="Sandboxed panels, commands, and status items.">
        <Card label="Plugins" className="mt-2">
          {fixture ? FIGMA_PLUGINS.map((plugin) => (
            <ListRow key={plugin.id} icon={plugin.icon} title={plugin.name} sub={plugin.sub} trail={<Switch label={plugin.name} checked={plugin.on} onChange={() => undefined} />} />
          )) : null}
          {!fixture && !plugins && !failed ? <SkeletonRows count={2} height={57} /> : null}
          {!fixture && failed ? <CardNote>{failed}</CardNote> : null}
          {!fixture && plugins?.length === 0 ? <CardNote>No plugins on this computer.</CardNote> : null}
          {!fixture && plugins?.map((plugin) => {
            const status = STATUS[plugin.status] ?? { label: plugin.status, tone: "neutral" as const };
            return (
              <ListRow
                key={plugin.id}
                icon={Puzzle}
                title={plugin.name || plugin.id}
                sub={pluginLine(plugin)}
                trail={<Pill tone={status.tone}>{status.label}</Pill>}
              />
            );
          })}
        </Card>
      </Section>
      <Section
        title="Hooks"
        description="Run commands on local events."
        className="mt-7"
        action={fixture ? undefined : <InfoTip label="About hooks">Hooks run as orchestration watches on your computers.</InfoTip>}
      >
        <Card label="Hooks" className="mt-2">
          {fixture ? FIGMA_HOOKS.map((hook) => (
            <ListRow key={hook.id} icon={SquareTerminal} title={hook.name} sub={<span className="type-mono">{hook.command}</span>} trail={<Button size="sm" variant="ghost">Edit</Button>} />
          )) : (
            <ListRow icon={SquareTerminal} title="Watches and hooks" sub="What runs when an agent finishes, fails or asks." trail={<Button size="sm" variant="ghost" onClick={() => open("orchestration", "watches")}>Open</Button>} />
          )}
        </Card>
      </Section>
      <div className="mt-6 flex items-center gap-2">
        <Button size="sm" variant="outline" icon={Search} onClick={() => useWorkspace.getState().showRailHome("apps")}>Browse plugins</Button>
        <Button size="sm" variant="outline" icon={Plus} onClick={() => open("orchestration", "watches")}>Add hook</Button>
      </div>
    </>
  );
}
