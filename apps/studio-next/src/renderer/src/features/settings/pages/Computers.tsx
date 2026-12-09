import { ChevronRight, Laptop, Monitor, Plus, Server } from "lucide-react";
import { Button, GlyphIcon, Icon, MachineChip, Select, SettingsRow, Switch, type SelectOption } from "@matrix-os/studio-ui";
import type { StudioComputer } from "@/platform/computers";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { useRunCommand } from "@/shell/commands";
import { useLocalPrefs } from "../data/local-prefs";
import { Card, Section, SkeletonRows } from "../parts";

const KIND_LINE: Record<StudioComputer["kind"], string> = { cloud: "Matrix computer", "this-mac": "Local", ssh: "SSH", "offline-laptop": "SSH" };
const KIND_ICON = { cloud: Monitor, "this-mac": Laptop, ssh: Server, "offline-laptop": Server } as const;
const STATE = { online: "connected", reconnecting: "reconnecting", offline: "offline" } as const;
const STATE_LABEL = { online: "Connected", reconnecting: "Reconnecting", offline: "Offline" } as const;

/** Figma DESIGN FIXTURE sub-lines for 3g.8 (`?fixture=figma`): the platform inventory has no region or ssh target yet. */
const FIGMA_SUB: Record<string, string> = { primary: "Matrix computer · eu-central", "this-mac": "Local", "build-server": "SSH · matrix@build-server.local", "old-laptop": "SSH · last seen 3 days ago" };

/** 3g.8 Settings · Computers (`3049:12637`): your computers with live state, then where new work starts. */
export function ComputersPage() {
  const { computers, status } = useComputers();
  const run = useRunCommand();
  const prefs = useLocalPrefs();
  const list = computers;
  const fixture = fixtureActive("figma");
  const options: SelectOption<string>[] = list.filter((computer) => computer.health !== "offline").map((computer) => ({ value: computer.slot, label: computer.label }));
  const defaultComputer = options.some((option) => option.value === prefs.defaultComputer) ? prefs.defaultComputer : options[0]?.value ?? "primary";
  return (
    <>
      <Section title="Your computers" action={<Button size="sm" variant="outline" icon={Plus} onClick={() => run("computers.add")}>Add computer</Button>}>
        <Card label="Your computers">
          {status === "loading" && computers.length === 0 ? <SkeletonRows count={2} height={57} /> : null}
          {status === "error" && computers.length === 0 ? <p className="type-small m-0 px-4 py-4 text-text-muted">Couldn't list your computers. Try again in a moment.</p> : null}
          {list.map((computer) => (
            <button
              key={computer.slot}
              type="button"
              onClick={() => run("computers.manage")}
              aria-label={`${computer.label}, ${STATE_LABEL[computer.health]}`}
              className="flex h-[57px] w-full items-center gap-3 border-b border-border-default px-4 text-left hover:bg-surface-hover"
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border-default bg-surface-sunken text-text-primary">
                <Icon icon={KIND_ICON[computer.kind]} size={14} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="type-body-medium truncate text-text-primary">{computer.label}</span>
                <span className="type-small truncate text-text-muted">{fixture && FIGMA_SUB[computer.slot] ? FIGMA_SUB[computer.slot] : subLine(computer)}</span>
              </span>
              <MachineChip name={STATE_LABEL[computer.health]} state={STATE[computer.health]} />
              <GlyphIcon glyph={ChevronRight} size={14} className="text-text-muted" />
            </button>
          ))}
        </Card>
      </Section>
      <Section title="Defaults" className="mt-7">
        <Card>
          <SettingsRow title="New terminals and chats start on" control={options.length ? <Select label="New terminals and chats start on" value={defaultComputer} options={options} onChange={(value) => prefs.set("defaultComputer", value)} /> : <span className="type-small text-text-faint">No computer online</span>} />
          <SettingsRow title="Keep agents running when Matrix closes" description="Matrix computers and SSH servers only." control={<Switch label="Keep agents running when Matrix closes" checked={prefs.keepAgentsRunning} onChange={(value) => prefs.set("keepAgentsRunning", value)} />} />
        </Card>
      </Section>
    </>
  );
}

function subLine(computer: StudioComputer): string {
  const base = KIND_LINE[computer.kind];
  if (computer.health === "offline") return `${base} · offline`;
  return computer.meta && computer.meta !== base.toLowerCase() ? `${base} · ${computer.meta}` : base;
}
