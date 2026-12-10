import { Search, Sparkles } from "lucide-react";
import { z } from "zod/v4";
import { Button, InfoTip, Pill, Switch } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { useWorkspace } from "@/platform/workspace";
import { getJson, restErrorCopy } from "../data/rest-api";
import { useRemote } from "../data/use-remote";
import { Card, Section, SkeletonRows } from "../parts";
import { CardNote, ListRow } from "./rest-parts";

/** DESIGN FIXTURE (`?fixture=figma`, Figma 3g.x Skills `3049:11140`). */
const FIGMA_SKILLS = [
  { name: "matrix-terminal", description: "Open, list and drive Matrix terminal tabs", on: true },
  { name: "matrix-apps", description: "Build and publish Matrix apps", on: true },
  { name: "release-notes", description: "Draft user-facing release notes", on: true },
  { name: "web-research", description: "Search and summarise the web", on: false },
];

const SkillSchema = z.object({
  name: z.string().min(1).max(120),
  file: z.string().max(1024).optional(),
  description: z.string().max(600).catch(""),
  enabled: z.boolean().catch(true),
});
const SkillsSchema = z.array(SkillSchema).max(500);
export type InstalledSkill = z.infer<typeof SkillsSchema>[number];

/** The Main computer's installed skills (`GET /api/settings/skills`), by name. */
export function fetchSkills(): Promise<InstalledSkill[]> {
  return getJson("/api/settings/skills", SkillsSchema).then((skills) => [...skills].sort((a, b) => a.name.localeCompare(b.name)));
}

/**
 * Settings · Skills (Figma `3049:11140`): what every harness on the Main computer can use. Live rows
 * come from the computer; skills can't be switched off from Studio yet (no route), so rows say "On"
 * instead of showing a switch that does nothing. Browse opens Apps, where skills are installed.
 */
export function SkillsPage() {
  const fixture = fixtureActive("figma");
  const skills = useRemote("settings.skills", fetchSkills, !fixture);
  const browse = <Button size="sm" variant="outline" icon={Search} onClick={() => useWorkspace.getState().showRailHome("apps")}>Browse skills</Button>;
  return (
    <Section
      title="Installed skills"
      description={(
        <span className="inline-flex items-center gap-1">
          Shared by every harness on Main computer.
          <InfoTip label="About skills">Skills live in the computer&apos;s home, so Claude Code, Codex, OpenCode and Pi all read the same copy.</InfoTip>
        </span>
      )}
      action={browse}
    >
      <Card label="Installed skills" className="mt-2">
        {fixture ? FIGMA_SKILLS.map((skill) => (
          <ListRow key={skill.name} icon={Sparkles} title={skill.name} sub={skill.description} trail={<Switch label={skill.name} checked={skill.on} onChange={() => undefined} />} />
        )) : null}
        {!fixture && skills.status === "loading" ? <SkeletonRows count={3} height={57} /> : null}
        {!fixture && (skills.status === "error" || skills.status === "missing") ? <CardNote>{restErrorCopy(new Error("unavailable"), "skills")}</CardNote> : null}
        {!fixture && skills.status === "ready" && skills.data?.length === 0 ? <CardNote>No skills on this computer yet. Browse skills to add one.</CardNote> : null}
        {!fixture && skills.data?.map((skill) => (
          <ListRow key={skill.name} icon={Sparkles} title={skill.name} sub={skill.description || skill.file} trail={<Pill tone={skill.enabled ? "done" : "neutral"}>{skill.enabled ? "On" : "Off"}</Pill>} />
        ))}
      </Card>
    </Section>
  );
}
