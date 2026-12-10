import { Plus } from "lucide-react";
import { Button, ChipButton, InfoTip, Kbd, Pill, SettingsRow, Switch } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { Card, Section } from "../parts";
import { useSettings } from "../store";

/** DESIGN FIXTURE (`?fixture=figma`, 18.10 `3086:37571`): the drawn computers and apps. */
const FIGMA_COMPUTERS = [
  { id: "build", name: "build-server", sub: "Linux · virtual display", desktop: "Xvfb :99 · 1280×800", mono: true, allowed: true },
  { id: "mac", name: "This Mac", sub: "this Mac · connected", desktop: "Screen and apps", mono: false, allowed: false },
  { id: "main", name: "Main computer", sub: "Matrix computer", desktop: "virtual display", mono: true, allowed: true },
];
const FIGMA_APPS = ["Simulator", "Safari", "Figma"];

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_172px_90px] items-center px-[14px]";

const KIND_LINE: Record<string, string> = { cloud: "Matrix computer", "this-mac": "this Mac", ssh: "SSH computer", "offline-laptop": "offline" };

/**
 * 18.10 Settings · Computer use (`3086:37571`): whether agents may see and control a desktop, on which
 * computers, and which apps. No agent can drive a desktop yet and no computer reports a display
 * (backend gap: studio-next-gaps.md "round 3 settings"), so the live page lists your computers as
 * off and points to browser use, which agents have today. `?fixture=figma` draws the design.
 */
export function ComputerUsePage() {
  const fixture = fixtureActive("figma");
  const { computers } = useComputers();
  const open = useSettings((state) => state.open);
  const rows = fixture ? FIGMA_COMPUTERS : computers.map((computer) => ({
    id: computer.slot, name: computer.label, sub: KIND_LINE[computer.kind] ?? "computer", desktop: "Not reported", mono: false, allowed: false,
  }));

  return (
    <>
      <header className="flex flex-col gap-0.5">
        <h1 className="type-title m-0 text-text-primary">Computer use</h1>
        <p className="type-small m-0 text-text-muted">Let agents see and control a desktop.</p>
      </header>
      <Section title="Access" className="mt-6">
        <Card label="Access">
          {fixture ? (
            <>
              <SettingsRow title="Allow computer use" description="Asks before each session · take over anytime." control={<Switch label="Allow computer use" checked onChange={() => undefined} />} />
              <SettingsRow title="Ask before each session" description="Disable only on test machines." control={<Switch label="Ask before each session" checked onChange={() => undefined} />} />
              <SettingsRow title="Stop key" description="Hold Esc (1s) to stop and take control." control={<Kbd>esc</Kbd>} />
              <SettingsRow title="Show control frame" description="Colored border and agent name." control={<Switch label="Show control frame" checked onChange={() => undefined} />} />
            </>
          ) : (
            <>
              <SettingsRow
                title="Allow computer use"
                description="Agents can't control a desktop yet. They browse the web for you today."
                control={(
                  <span className="flex items-center gap-2">
                    <Pill tone="neutral">Not available yet</Pill>
                    <InfoTip label="About computer use">When it arrives, every session asks first, a frame shows who is in control, and holding Esc stops the agent.</InfoTip>
                  </span>
                )}
              />
              <SettingsRow title="Browser use" description="Agents open pages, fill forms and ask before anything risky." value="Browser settings" onOpen={() => open("browser")} />
            </>
          )}
        </Card>
      </Section>
      <Section title="Computers" description="Where agents may use a desktop." className="mt-6">
        <Card label="Computers">
          <div role="row" className={`${COLUMNS} h-[31px] border-b border-border-default`}>
            <span className="type-caption text-text-faint">Computer</span>
            <span className="type-caption text-text-faint">Desktop</span>
            <span className="type-caption text-text-faint">Allowed</span>
          </div>
          {rows.length === 0 ? <p className="type-small m-0 px-[14px] py-3.5 text-text-muted">No computers yet.</p> : null}
          {rows.map((row) => (
            <div key={row.id} role="row" className={`${COLUMNS} h-11 border-b border-border-default`}>
              <span className="flex min-w-0 flex-col">
                <span className="type-body-medium truncate text-text-primary">{row.name}</span>
                <span className="type-caption truncate text-text-muted">{row.sub}</span>
              </span>
              <span className={row.mono ? "type-mono truncate text-text-muted" : "type-small truncate text-text-muted"}>{row.desktop}</span>
              <span>{fixture ? <Switch label={`Allow computer use on ${row.name}`} checked={row.allowed} onChange={() => undefined} /> : <span className="type-small text-text-faint">Off</span>}</span>
            </div>
          ))}
        </Card>
      </Section>
      {fixture ? (
        <Section title="Apps agents may use" description="On this Mac only." className="mt-6">
          <Card label="Apps agents may use" className="flex items-center gap-1.5 px-[14px] py-3">
            {FIGMA_APPS.map((app) => <ChipButton key={app} label={app} />)}
            <span className="flex-1" />
            <Button size="sm" variant="outline" icon={Plus}>Add app</Button>
          </Card>
        </Section>
      ) : null}
    </>
  );
}
