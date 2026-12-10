import { Eye, Folder, Lock, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { AgentMark, Button, EmptyState, Icon, PageTabs, Pill, SegmentedControl } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { Card, Section } from "../parts";
import { useSettings } from "../store";
import { ListRow } from "./rest-parts";

type Level = "low" | "medium" | "high";
const LEVELS = [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }] as const;
const LAYERS = [{ value: "org", label: "Org" }, { value: "project", label: "Project" }, { value: "folder", label: "Folder" }, { value: "user", label: "User" }] as const;

/** DESIGN FIXTURE (`?fixture=figma`, Figma 28.1 `3135:76947`). */
const FIGMA_SCOPES: { id: string; name: string; sub: string; mark: "folder" | "claude" | "codex"; level: Level }[] = [
  { id: "matrix-os", name: "matrix-os", sub: "Project default", mark: "folder", level: "medium" },
  { id: "fix-ci", name: "fix-ci · claude", sub: "Agent override", mark: "claude", level: "high" },
  { id: "ux-pass", name: "ux-pass · codex", sub: "Agent override", mark: "codex", level: "low" },
];
const FIGMA_RULES = [
  { id: "models", name: "Models", value: "Opus 5, GPT-5.5, Gemini 3 Pro, GLM 5.3 Flash", locked: true },
  { id: "tools", name: "Tools", value: "No shell on production hosts", locked: true },
  { id: "safety", name: "Safety", value: "Ask before push, delete or spend over $20", locked: false },
  { id: "telemetry", name: "Telemetry", value: "Usage only, no prompts", locked: true },
];

/**
 * 28.1 Settings · Autonomy & policy (`3135:76947`): layered autonomy (org → project → folder → user)
 * and locked org rules. No policy route exists yet (studio-next-gaps.md, settings-rest); live, the
 * page points to the approvals that work today (Rabbits & approvals, Orchestration).
 */
export function AutonomyPage() {
  const open = useSettings((state) => state.open);
  const [layer, setLayer] = useState<string>("org");
  const [levels, setLevels] = useState<Record<string, Level>>(() => Object.fromEntries(FIGMA_SCOPES.map((scope) => [scope.id, scope.level])));
  if (!fixtureActive("figma")) {
    return (
      <EmptyState
        icon={ShieldCheck}
        title="No shared policy yet"
        description="Approvals are set per agent today. Layered org and project policy arrives with organization settings."
        actions={<><Button variant="outline" onClick={() => open("rabbits-approvals")}>Rabbits & approvals</Button><Button variant="ghost" onClick={() => open("orchestration")}>Orchestration</Button></>}
        className="mt-16 self-center"
      />
    );
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <PageTabs label="Policy layer" value={layer} tabs={[...LAYERS]} onChange={setLayer} className="flex-1" />
        <Button size="sm" variant="outline" icon={Eye}>Effective policy</Button>
      </div>
      <Section title="Autonomy" description="Low: ask all · Medium: risky · High: report." className="mt-7">
        <Card label="Autonomy">
          {FIGMA_SCOPES.map((scope) => (
            <ListRow
              key={scope.id}
              lead={scope.mark === "folder" ? <Icon icon={Folder} size={16} className="text-text-muted" /> : <AgentMark agent={scope.mark} size={16} />}
              title={scope.name}
              sub={scope.sub}
              trail={<SegmentedControl label={`${scope.name} autonomy`} value={levels[scope.id] ?? "medium"} options={[...LEVELS]} onChange={(next) => setLevels((current) => ({ ...current, [scope.id]: next as Level }))} />}
            />
          ))}
        </Card>
      </Section>
      <Section title="Org rules" description="Lower layers can only tighten locked rules." className="mt-7">
        <Card label="Org rules">
          {FIGMA_RULES.map((rule) => (
            <div key={rule.id} className="flex min-h-[39px] items-center gap-3 border-b border-border-default px-4 py-2">
              <span className="type-body-medium w-[200px] shrink-0 text-text-primary">{rule.name}</span>
              <span className="type-small min-w-0 flex-1 truncate text-text-muted">{rule.value}</span>
              {rule.locked ? <Icon icon={Lock} size={12} className="text-text-faint" /> : null}
              <Pill tone="info">Org</Pill>
            </div>
          ))}
        </Card>
      </Section>
    </>
  );
}
