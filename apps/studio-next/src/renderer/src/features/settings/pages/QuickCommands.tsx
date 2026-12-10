import { Play, Trash2 } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button, Dialog, Field, InfoTip, Input, Kbd, Select, SettingsRow, Switch, type SelectOption } from "@matrix-os/studio-ui";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { formatKeys, IS_MAC } from "@/platform/keys";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { allCommands } from "@/shell/commands";
import { useFollowProjects, useProjectsStore } from "@/features/studio/projects";
import { useLocalPrefs } from "../data/local-prefs";
import { draftProblem, MAX_NAME, MAX_RUN, runQuickCommand, useQuickCommands, type QuickCommand, type QuickDraft, type QuickScope } from "../data/quick-commands";
import { conflictFor, keysFromEvent } from "../data/shortcuts";
import { Card, Section } from "../parts";
import { scopeLabel } from "../QuickCommands";
import { recording } from "../ShortcutOverrides";

/** DESIGN FIXTURE (`?fixture=figma`, 18.16 `3088:37835`): the four drawn commands. */
const FIGMA: readonly QuickCommand[] = [
  { id: "qc_figma1", name: "Run tests", run: "bun run test", keys: "mod+shift+t", scope: { computer: "primary", projectId: "p1", projectName: "matrix-os", cwd: "projects/matrix-os" } },
  { id: "qc_figma2", name: "Start dev stack", run: "bun run dev", keys: "mod+shift+d", scope: { computer: "primary", projectId: "p1", projectName: "matrix-os", cwd: "projects/matrix-os" } },
  { id: "qc_figma3", name: "Deploy preview", run: "bun run deploy:preview", keys: "mod+shift+p", scope: { computer: "primary", projectId: "p2", projectName: "site", cwd: "projects/site" } },
  { id: "qc_figma4", name: "Typecheck", run: "bun run typecheck", keys: "", scope: null },
];

/** Figma column x: 15 / 311 / 543 / 615. The key column grows for "Ctrl+Shift+T" off macOS. */
const COLUMNS = `grid ${IS_MAC ? "grid-cols-[296px_232px_72px_minmax(0,1fr)]" : "grid-cols-[280px_208px_112px_minmax(0,1fr)]"} items-center px-[14px]`;
const ANY = "any";

/**
 * 18.16 Settings · Quick commands (`3088:37835`): the table (Command, Runs, Key, Scope), New command,
 * then Behaviour. A row opens its editor (Run now, Delete). Keys run a command from anywhere; ⌘K
 * "Run a quick command" lists them. Saved on this device (no owner store yet, see the "i").
 */
export function QuickCommandsPage() {
  const fixture = fixtureActive("figma");
  const live = useQuickCommands();
  const [editing, setEditing] = useState<QuickCommand | "new" | null>(null);
  const commands = fixture ? FIGMA : live.commands;

  return (
    <>
      <header className="flex flex-col gap-0.5">
        <h1 className="type-title m-0 text-text-primary">Quick commands</h1>
        <p className="type-small m-0 text-text-muted">Frequent commands, one shortcut away.</p>
      </header>
      <Section
        title="Commands"
        className="mt-6"
        action={(
          <span className="flex items-center gap-1.5">
            {fixture ? null : <InfoTip label="Where quick commands are saved">Saved on this device for now. Each runs in a new terminal on its project's computer and stays open at a shell.</InfoTip>}
            <Button size="sm" variant="primary" onClick={() => { if (!fixture) setEditing("new"); }}>New command</Button>
          </span>
        )}
      >
        <Card label="Quick commands">
          <div role="row" className={`${COLUMNS} h-[31px] border-b border-border-default`}>
            <span className="type-caption text-text-faint">Command</span>
            <span className="type-caption text-text-faint">Runs</span>
            <span className="type-caption text-text-faint">Key</span>
            <span className="type-caption text-text-faint">Scope</span>
          </div>
          {commands.length === 0 ? <p className="type-small m-0 px-[14px] py-3.5 text-text-muted">No quick commands yet. Add the ones you type every day.</p> : null}
          {commands.map((command) => (
            <button
              key={command.id}
              type="button"
              onClick={() => { if (!fixture) setEditing(command); }}
              aria-label={`${command.name}: runs ${command.run}. Edit`}
              className={`${COLUMNS} h-11 w-full border-b border-border-default text-left hover:bg-surface-hover`}
            >
              <span className="type-body-medium truncate pr-3 text-text-primary">{command.name}</span>
              <code className="type-mono truncate pr-3 text-text-muted">{command.run}</code>
              <span>{command.keys ? <Kbd>{formatKeys(command.keys, IS_MAC)}</Kbd> : null}</span>
              <span className="type-small truncate text-text-muted">{scopeLabel(command)}</span>
            </button>
          ))}
        </Card>
      </Section>
      <Section title="Behaviour" className="mt-6">
        <Card label="Behaviour">
          <SettingsRow title="Show in the command palette" description={fixture ? undefined : `As “Run a quick command” in ${formatKeys("mod+k", IS_MAC)}.`} control={<Switch label="Show in the command palette" checked={fixture || live.showInPalette} onChange={(value) => { if (!fixture) live.setFlag("showInPalette", value); }} />} />
          <SettingsRow title="Run in a new tab" description={fixture ? "Otherwise runs in the focused terminal." : "Otherwise opens beside the focused terminal."} control={<Switch label="Run in a new tab" checked={fixture ? false : live.newTab} onChange={(value) => { if (!fixture) live.setFlag("newTab", value); }} />} />
          {fixture ? <SettingsRow title="Agents may use quick commands" description="Exposed as tools for coding agents." control={<Switch label="Agents may use quick commands" checked onChange={() => undefined} />} /> : null}
        </Card>
      </Section>
      {editing ? <QuickEditor command={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

/** Projects of the Matrix computers, as scope choices ("matrix-os · Main computer"). */
function useScopes(): { options: SelectOption<string>[]; byValue: Map<string, QuickScope> } {
  const { computers } = useComputers();
  const matrix = useMemo(() => computers.filter((computer) => computer.kind !== "this-mac"), [computers]);
  useFollowProjects(matrix.map((computer) => computer.slot));
  const byComputer = useProjectsStore((state) => state.byComputer);
  return useMemo(() => {
    const byValue = new Map<string, QuickScope>();
    const options: SelectOption<string>[] = [{ value: ANY, label: "All projects" }];
    const several = matrix.length > 1;
    for (const computer of matrix) {
      for (const project of byComputer[computer.slot] ?? []) {
        const value = `${computer.slot}:${project.id}`;
        byValue.set(value, { computer: computer.slot, projectId: project.id, projectName: project.name.slice(0, 120), cwd: project.cwd });
        options.push({ value, label: several ? `${project.name} · ${computer.label}` : project.name });
      }
    }
    return { options, byValue };
  }, [matrix, byComputer]);
}

function QuickEditor({ command, onClose }: { command: QuickCommand | null; onClose(): void }) {
  const client = useClient();
  const store = useQuickCommands();
  const overrides = useLocalPrefs((state) => state.shortcuts);
  const { options, byValue } = useScopes();
  const [draft, setDraft] = useState<QuickDraft>(command ?? { name: "", run: "", keys: "", scope: null });
  const [problem, setProblem] = useState<string | null>(null);
  const [recordingKeys, setRecordingKeys] = useState(false);
  const recorder = useRef<HTMLButtonElement>(null);
  const scopeValue = draft.scope ? `${draft.scope.computer}:${draft.scope.projectId}` : ANY;
  const scopeOptions = draft.scope && !byValue.has(scopeValue) ? [...options, { value: scopeValue, label: draft.scope.projectName }] : options;

  const save = (): QuickCommand | null => {
    const issue = draftProblem(draft, store.commands, command?.id);
    if (issue) { setProblem(issue); return null; }
    const saved = store.save(draft, command?.id);
    onClose();
    return saved;
  };
  const record = (event: KeyboardEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") { setRecordingKeys(false); return; }
    if (event.key === "Backspace" && !event.metaKey && !event.ctrlKey) { setDraft({ ...draft, keys: "" }); setRecordingKeys(false); return; }
    const keys = keysFromEvent(event.nativeEvent, IS_MAC);
    if (!keys) {
      if (!["Meta", "Control", "Alt", "Shift"].includes(event.key)) setProblem(IS_MAC ? "Use ⌘, ⌃ or ⌥ with a key." : "Use Ctrl or Alt with a key.");
      return;
    }
    const taken = conflictFor(keys, `quick:${command?.id ?? "new"}`, allCommands(), overrides);
    if (taken) { setProblem(`${formatKeys(keys, IS_MAC)} is used by “${taken.title}”.`); return; }
    setProblem(null);
    setDraft({ ...draft, keys });
    setRecordingKeys(false);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={command ? "Edit quick command" : "New quick command"}
      width={480}
      footer={(
        <div className="flex w-full items-center gap-2">
          {command ? <Button size="sm" variant="ghost" icon={Trash2} onClick={() => { store.remove(command.id); onClose(); }}>Delete</Button> : null}
          <span className="flex-1" />
          <Button size="sm" variant="outline" icon={Play} onClick={() => { const saved = save(); if (saved) void runQuickCommand(shellContext(client), saved); }}>Save and run</Button>
          <Button size="sm" variant="primary" onClick={() => void save()}>Save</Button>
        </div>
      )}
    >
      <div className="flex flex-col gap-3">
        <Field label="Name">{(id) => <Input id={id} autoFocus value={draft.name} maxLength={MAX_NAME} placeholder="Run tests" onChange={(event) => { setProblem(null); setDraft({ ...draft, name: event.target.value }); }} className="w-full" />}</Field>
        <Field label="Runs">{(id) => <Input id={id} value={draft.run} maxLength={MAX_RUN} placeholder="bun run test" spellCheck={false} inputClassName="font-mono" onChange={(event) => { setProblem(null); setDraft({ ...draft, run: event.target.value }); }} className="w-full" />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Key">{(id) => (
            <button
              id={id}
              ref={recorder}
              type="button"
              onClick={() => { recording.active = true; setRecordingKeys(true); }}
              onKeyDown={recordingKeys ? record : undefined}
              onBlur={() => { recording.active = false; setRecordingKeys(false); }}
              aria-label={recordingKeys ? "Press the keys. Esc cancels, Backspace clears." : "Set the keys"}
              className="type-small flex h-7 items-center rounded-md border border-border-default bg-surface-base px-2 text-left text-text-muted hover:bg-surface-hover"
            >
              {recordingKeys ? "Press keys… Esc cancels" : draft.keys ? <Kbd>{formatKeys(draft.keys, IS_MAC)}</Kbd> : "None · click to set"}
            </button>
          )}</Field>
          <Field label="Scope">{() => <Select label="Scope" value={scopeValue} options={scopeOptions} onChange={(value) => setDraft({ ...draft, scope: value === ANY ? null : byValue.get(value) ?? draft.scope })} />}</Field>
        </div>
        {problem ? <p role="alert" className="type-small m-0 text-status-failed">{problem}</p> : null}
      </div>
    </Dialog>
  );
}
