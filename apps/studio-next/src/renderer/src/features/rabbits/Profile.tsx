import { Folder, Mail, Monitor, Pause, Pencil, Play, Sparkles, Zap } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { RABBIT_SLIDERS, type RabbitLifeEvent, type RabbitMemoryItem, type RabbitProfile, type RabbitSkill } from "@matrix-os/contracts/rabbits";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { shellContext } from "@/platform/shell-context";
import { runCommand } from "@/shell/commands";
import { registry } from "@/platform/registry";
import { Button, ErrorBanner, GlyphIcon, Icon, NeedMeter, Pill, RabbitAvatar, type Glyph } from "@matrix-os/studio-ui";
import { rabbitsApi, RabbitsApiError } from "./api";
import { EditRabbitDialog } from "./EditDialog";
import { homeIcon } from "./Gallery";
import { autonomyLabel, needMeters, shortDate } from "./model";
import { FIGMA_RABBITS } from "./fixtures";
import { useRabbits } from "./store";
import { orFallback } from "@/platform/json";

interface ProfileData {
  profile: RabbitProfile;
  skills: RabbitSkill[];
  memory: RabbitMemoryItem[];
  events: RabbitLifeEvent[];
}

/** Rabbit profile tab (R.2 `3154:116976`, Dark R.2d `3173:136736`): header, then Traits+Needs | Skills+Aspirations | Inventory+Memories+Life events. */
export function RabbitProfileSurface({ tab, active }: SurfaceProps) {
  const rabbitId = String(tab.params.rabbitId ?? "");
  const client = useClient();
  const runIfPresent = (id: string) => {
    const command = registry.commands.find((candidate) => candidate.id === id);
    if (command) runCommand(command, shellContext(client));
  };
  // "Teleport" opens the computer it lives on in Computers (the remote view ships with the desktop stream).
  const teleport = () => runIfPresent("computers.manage");
  const [data, setData] = useState<ProfileData | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (fixtureActive("figma")) {
      const summary = FIGMA_RABBITS.find((rabbit) => rabbit.rabbitId === rabbitId) ?? FIGMA_RABBITS[1]!;
      setData({ profile: { ...summary, pronouns: "they/them", purpose: null, aspirations: [], traitChips: ["Tidy", "Curious", "Patient"], sliders: { careful_bold: 35, concise_thorough: 75, asks_does: 65, formal_casual: 80 }, autonomy: "act_report", actionOverrides: {}, pausedUntil: null }, skills: [], memory: [], events: [] });
      return;
    }
    try {
      // The profile decides the page; the side lists may fail alone and show as empty.
      const [profile, skills, memory, events] = await Promise.all([
        rabbitsApi.profile(rabbitId),
        rabbitsApi.skills(rabbitId).catch(orFallback("rabbits skills", [])),
        rabbitsApi.memory(rabbitId).catch(orFallback("rabbits memory", [])),
        rabbitsApi.lifeEvents(rabbitId).catch(orFallback("rabbits life events", [])),
      ]);
      setData({ profile, skills, memory, events });
      setFailed(false);
    } catch (error: unknown) {
      console.warn("[rabbits] profile failed", error instanceof RabbitsApiError ? error.status : "unknown");
      setFailed(true);
    }
  }, [rabbitId]);

  useEffect(() => { if (active) void load(); }, [active, load]);

  if (failed && !data) {
    return (
      <div className="flex flex-1 items-start p-5">
        <ErrorBanner message="This rabbit didn’t load." action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>} />
      </div>
    );
  }
  if (!data) return <div className="flex-1 bg-surface-base" aria-busy />;

  const { profile } = data;
  const paused = profile.status.state === "paused";
  const togglePause = async () => {
    setBusy(true);
    try {
      if (paused) await rabbitsApi.resume(profile.rabbitId, profile.revision);
      else await rabbitsApi.pause(profile.rabbitId, profile.revision);
      await Promise.all([load(), useRabbits.getState().refresh()]);
    } catch (error: unknown) {
      notify({ id: "rabbit-pause", tone: "error", title: paused ? "Couldn’t resume" : "Couldn’t pause", body: error instanceof RabbitsApiError && error.status === 409 ? "It changed elsewhere. Try again." : "Try again in a moment." });
      void load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface-base">
      <header className="flex shrink-0 items-center gap-5 border-b border-border-default px-7 py-4">
        <RabbitAvatar fur={profile.look.colour} size={56} dimmed={paused} className="size-[72px]" />
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-baseline gap-2.5">
            <h1 className="truncate text-[28px] leading-9 font-medium tracking-[-0.2px] text-text-primary">{profile.name}</h1>
            {profile.pronouns ? <span className="type-small text-text-muted">{profile.pronouns}</span> : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Pill tone="info">Career · {profile.career}</Pill>
            <Pill tone="info">{profile.home.computerId === null && profile.home.kind === "matrix" ? "Runs everywhere" : `${profile.status.state === "working" ? "Working on" : "Lives on"} ${profile.home.label}`}</Pill>
            <Pill>Autonomy · {autonomyLabel(profile.autonomy)}</Pill>
            {profile.role ? <Pill>Role · {profile.role}</Pill> : null}
          </div>
        </div>
        <span className="min-w-0 flex-1" />
        <Button size="md" variant="outline" icon={Monitor} onClick={() => teleport()}>Teleport to its computer</Button>
        {!profile.isMatrixRabbit ? (
          <Button size="md" variant="ghost" icon={paused ? Play : Pause} loading={busy} onClick={() => void togglePause()}>{paused ? "Resume" : "Pause"}</Button>
        ) : null}
        <Button size="md" variant="ghost" icon={Pencil} onClick={() => setEditing(true)}>Edit</Button>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[340px_minmax(0,1fr)_340px]">
        <Column>
          <Heading>Traits</Heading>
          {profile.traitChips.length ? (
            <div className="flex flex-wrap gap-1.5">{profile.traitChips.map((chip) => <Pill key={chip}>{chip}</Pill>)}</div>
          ) : null}
          <div className="flex flex-col gap-3">
            {RABBIT_SLIDERS.map((slider) => (
              <div key={slider.key} className="grid grid-cols-[64px_150px_1fr] items-center gap-2.5">
                <span className="type-small text-right text-text-muted">{slider.left}</span>
                <span role="meter" aria-label={`${slider.left} to ${slider.right}`} aria-valuenow={profile.sliders[slider.key]} aria-valuemin={0} aria-valuemax={100} className="relative h-1 overflow-hidden rounded-full bg-surface-sunken">
                  <span className="absolute inset-y-0 left-0 rounded-full bg-status-working" style={{ width: `${profile.sliders[slider.key]}%` }} />
                </span>
                <span className="type-small text-text-muted">{slider.right}</span>
              </div>
            ))}
          </div>
          <Heading className="mt-3">Needs</Heading>
          {needMeters(profile.needs).length ? (
            <div className="flex flex-col gap-4">
              {needMeters(profile.needs).map((meter) => <NeedMeter key={meter.kind} label={meter.label} percent={meter.percent} width={300} />)}
            </div>
          ) : <Quiet>Nothing measured yet.</Quiet>}
        </Column>

        <Column bordered>
          <div className="flex items-baseline gap-2">
            <Heading>Skills</Heading>
            <span className="min-w-0 flex-1" />
            <span className="type-caption text-text-muted">Bars fill only from measured results</span>
          </div>
          {data.skills.length ? data.skills.map((skill) => (
            <div key={skill.area} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <span className="type-small-medium text-text-primary">{skill.area}</span>
                <span className="min-w-0 flex-1" />
                <Pill tone="info">Level {skill.level}</Pill>
              </div>
              <span className="relative h-2 overflow-hidden rounded-full bg-surface-sunken">
                <span className="absolute inset-y-0 left-0 rounded-[4px] bg-status-working" style={{ width: `${Math.round(skill.progress * 100)}%` }} />
              </span>
              {skill.caption ? <span className="type-caption text-text-muted">{skill.caption}</span> : null}
            </div>
          )) : <Quiet>No measured results yet. Skills grow from finished work.</Quiet>}
          <Heading className="mt-3">Aspirations</Heading>
          {profile.aspirations.length ? profile.aspirations.map((goal) => (
            <div key={goal} className="flex items-center gap-2">
              <Icon icon={Zap} size={14} className="text-text-muted" />
              <span className="type-small-medium text-text-primary">{goal}</span>
            </div>
          )) : <Quiet>No aspirations set.</Quiet>}
        </Column>

        <Column bordered>
          <Heading>Inventory</Heading>
          <div className="flex flex-wrap gap-2">
            <InventoryTile icon={homeIcon(profile.home.kind)} label={profile.home.label} onClick={() => teleport()} />
            {profile.workIdentity?.email ? <InventoryTile icon={Mail} label={profile.workIdentity.email.split("@")[0] + "@"} title={profile.workIdentity.email} /> : null}
            {profile.workIdentity?.slack ? <InventoryTile icon={Sparkles} label={profile.workIdentity.slack} /> : null}
            <InventoryTile icon={Folder} label="Files" onClick={() => runIfPresent("files.open")} />
          </div>
          {!profile.workIdentity?.email && !profile.isMatrixRabbit ? (
            <button type="button" onClick={() => setEditing(true)} className="type-small self-start text-text-muted underline-offset-2 hover:text-text-primary hover:underline">Give it a work email</button>
          ) : null}
          <Heading className="mt-3">Memories</Heading>
          {data.memory.length ? data.memory.slice(0, 8).map((item) => (
            <div key={item.itemId} className="flex items-start gap-2">
              <Icon icon={item.pinned ? Pencil : Sparkles} size={14} className="mt-0.5 text-text-muted" />
              <span className="type-small min-w-0 flex-1 text-text-primary">{item.content}</span>
              <span className="type-caption shrink-0 text-text-faint">{shortDate(item.updatedAt)}</span>
            </div>
          )) : <Quiet>It hasn’t remembered anything yet.</Quiet>}
          <Heading className="mt-3">Life events</Heading>
          {data.events.length ? data.events.map((event) => (
            <div key={`${event.kind}-${event.at}`} className="flex items-center gap-2">
              <span aria-hidden className="size-1.5 rounded-full bg-status-done" />
              <span className="type-small text-text-primary">{event.label} · {shortDate(event.at)}</span>
            </div>
          )) : <Quiet>Nothing yet.</Quiet>}
        </Column>
      </div>
      <EditRabbitDialog open={editing} profile={profile} onClose={() => setEditing(false)} onSaved={() => { void load(); void useRabbits.getState().refresh(); }} />
    </div>
  );
}

function Column({ children, bordered = false }: { children: ReactNode; bordered?: boolean }) {
  return <section className={`flex min-w-0 flex-col gap-3 px-4 py-5 ${bordered ? "border-l border-border-default" : ""}`}>{children}</section>;
}

function Heading({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <h2 className={`type-heading text-text-primary ${className}`}>{children}</h2>;
}

function Quiet({ children }: { children: ReactNode }) {
  return <span className="type-small text-text-muted">{children}</span>;
}

function InventoryTile({ icon, label, title, onClick }: { icon: Glyph; label: string; title?: string; onClick?(): void }) {
  const body = (
    <>
      <GlyphIcon glyph={icon} size={18} className="text-text-primary" />
      <span className="type-caption w-full truncate text-center text-text-primary">{label}</span>
    </>
  );
  const box = "flex size-[72px] flex-col items-center justify-center gap-1.5 rounded-lg border border-border-default bg-surface-base px-1.5";
  return onClick ? (
    <button type="button" title={title ?? label} onClick={onClick} className={`${box} hover:bg-surface-hover`}>{body}</button>
  ) : (
    <span title={title ?? label} className={box}>{body}</span>
  );
}
