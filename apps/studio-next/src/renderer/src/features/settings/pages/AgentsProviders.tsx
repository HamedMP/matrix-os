import { ChevronRight, Plus, RotateCw } from "lucide-react";
import { useEffect, useState, type MouseEvent } from "react";
import type { ChatDefaults } from "@matrix-os/contracts";
import { AgentMark, Button, GlyphIcon, IconButton, InfoTip, Pill, SegmentedControl, Select, SettingsRow, Switch, type SelectOption } from "@matrix-os/studio-ui";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { AddAccountDialog } from "../AddAccount";
import { fetchChatDefaults, saveNewChatDefault, SettingsRequestError } from "../data/api";
import { useLocalPrefs } from "../data/local-prefs";
import { saveOwnerPref, useOwnerPrefs } from "../data/owner-prefs";
import type { RouteRow } from "../data/model";
import { useProviderMutation } from "../data/mutate";
import { useProviderView, type ProviderView } from "../data/use-providers";
import { Card, Section, SkeletonRows } from "../parts";
import { useSettings } from "../store";
import { formatKeys, IS_MAC } from "@/platform/keys";

/** 3g.1 Settings · Agents & providers (`3048:9886`, Dark 4.5 `3064:24150`): harness routes, then Defaults. */
export function AgentsProvidersPage() {
  const view = useProviderView();
  const [adding, setAdding] = useState(false);
  const { computers } = useComputers();
  const slot = useSettings((state) => state.computer);
  const setComputer = useSettings((state) => state.setComputer);
  const selected = computers.find((computer) => computer.slot === slot);
  const several = computers.length > 1 && !view.fixture;
  return (
    <>
      {several ? (
        <Section
          title="Computer"
          description="Each computer keeps its own logins."
          className="mb-7"
          action={<SegmentedControl label="Computer" size="md" value={slot} options={computers.slice(0, 6).map((computer) => ({ value: computer.slot, label: computer.label }))} onChange={setComputer} />}
        >
          {null}
        </Section>
      ) : null}
      <Section
        title={several ? `Harnesses on ${selected?.label ?? "this computer"}` : "Harnesses and model routes"}
        description="One access source per harness."
        action={(
          <span className="flex items-center gap-1.5">
            {view.readOnly ? <ReadOnlyNote /> : null}
            {view.status === "error" ? <IconButton icon={RotateCw} label="Retry" onClick={() => void useSettings.getState().loadProviders({ force: true })} /> : null}
            <Button size="sm" variant="outline" icon={Plus} onClick={() => setAdding(true)}>Add account</Button>
          </span>
        )}
      >
        <RoutesTable view={view} />
      </Section>
      {slot === "primary" ? <Defaults view={view} /> : null}
      <AddAccountDialog open={adding} onClose={() => setAdding(false)} view={view} />
    </>
  );
}

export function ReadOnlyNote() {
  return (
    <span className="flex items-center gap-1">
      <Pill tone="neutral">Read only</Pill>
      <InfoTip label="Why read only">This computer's runtime is offline, so its harnesses can't change right now. What you see is the last saved state.</InfoTip>
    </span>
  );
}

const COLUMNS = "grid grid-cols-[150px_200px_minmax(0,1fr)_auto_14px] items-center gap-3 px-4";

function RoutesTable({ view }: { view: ProviderView }) {
  const open = useSettings((state) => state.open);
  return (
    <Card label="Harnesses">
      <div role="row" className={`${COLUMNS} h-8 border-b border-border-default`}>
        <span className="type-caption text-text-faint">Harness</span>
        <span className="type-caption text-text-faint">Paid through</span>
        <span className="type-caption text-text-faint">Default model</span>
        <span className="type-caption justify-self-end pr-0 text-text-faint">Status</span>
        <span />
      </div>
      {view.status === "loading" || view.status === "idle" ? <SkeletonRows count={4} /> : null}
      {view.status === "error" ? (
        <p className="type-small m-0 px-4 py-3.5 text-text-muted">Couldn't reach this computer's harness list. Retry in a moment.</p>
      ) : null}
      {view.routes.map((row) => <RouteLine key={row.harness} row={row} onOpen={() => open("agents-providers", row.harness)} />)}
    </Card>
  );
}

/** One harness row; opens its account pool. Harnesses that can run without a key show "Turn on" (3g.1). */
function RouteLine({ row, onOpen }: { row: RouteRow; onOpen(): void }) {
  const mutate = useProviderMutation();
  const [busy, setBusy] = useState(false);
  const turnOn = async (event: MouseEvent) => {
    event.stopPropagation();
    if (!row.turnOn) return;
    setBusy(true);
    await mutate(row.turnOn, `${row.name} is on`);
    setBusy(false);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onOpen(); } }}
      aria-label={`${row.name}: ${row.paidThrough}, ${row.model}, ${row.status.label}`}
      className={`${COLUMNS} h-11 w-full cursor-default border-b border-border-default text-left outline-none hover:bg-surface-hover focus-visible:bg-surface-hover`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <AgentMark agent={row.harness} />
        <span className="type-body-medium truncate text-text-primary">{row.name}</span>
      </span>
      <span className="type-small truncate text-text-muted">{row.paidThrough}</span>
      <span className="type-small truncate text-text-primary">{row.model}</span>
      {row.turnOn ? (
        <Button size="sm" variant="outline" className="justify-self-end" loading={busy} onClick={(event) => void turnOn(event)}>Turn on</Button>
      ) : (
        <Pill tone={row.status.tone} className="justify-self-end">{row.status.label}</Pill>
      )}
      <GlyphIcon glyph={ChevronRight} size={14} className="text-text-muted" />
    </div>
  );
}

const TERMINAL_OPTIONS: SelectOption<string>[] = [
  { value: "shell", label: "Shell (zsh)" },
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "opencode", label: "OpenCode" },
  { value: "pi", label: "Pi" },
];

function Defaults({ view }: { view: ProviderView }) {
  const prefs = useLocalPrefs();
  useOwnerPrefs("computer-defaults");
  const [defaults, setDefaults] = useState<ChatDefaults | null>(null);
  useEffect(() => {
    if (view.fixture) return;
    let cancelled = false;
    fetchChatDefaults().then((value) => { if (!cancelled) setDefaults(value); }, (error: unknown) => {
      console.warn("[settings] chat defaults unavailable", error instanceof Error ? error.message : typeof error);
    });
    return () => { cancelled = true; };
  }, [view.fixture]);

  const chatOptions: SelectOption<string>[] = view.routes.filter((row) => row.instanceId).map((row) => ({ value: row.instanceId!, label: `${row.name} · ${row.model.replace(/ · .*$/, "")}` }));
  const chatValue = defaults?.newChat?.instanceId ?? chatOptions[0]?.value ?? "";
  if (chatValue && !chatOptions.some((option) => option.value === chatValue)) chatOptions.unshift({ value: chatValue, label: chatValue });

  const setNewChat = async (instanceId: string) => {
    const label = chatOptions.find((option) => option.value === instanceId)?.label ?? instanceId;
    if (view.fixture) { notify({ tone: "info", title: `New chats use ${label}`, body: "Design fixture: nothing changed." }); return; }
    const route = view.snapshot?.harnesses.find((harness) => harness.id === instanceId)?.route;
    if (!route || !defaults) return;
    try {
      setDefaults(await saveNewChatDefault(defaults.revision, { instanceId, model: route.modelId }));
      notify({ tone: "success", title: `New chats use ${label}` });
    } catch (error: unknown) {
      const code = error instanceof SettingsRequestError ? error.code : "unavailable";
      if (code === "revision_conflict" || (error instanceof SettingsRequestError && error.status === 409)) void fetchChatDefaults().then(setDefaults, () => undefined);
      notify({ tone: "error", title: "Couldn't change the default", body: error instanceof SettingsRequestError && error.status < 500 ? `${label} isn't offered for new chats on this computer yet.` : "Try again in a moment." });
    }
  };

  return (
    <Section title="Defaults" className="mt-7">
      <Card>
        <SettingsRow title="New chats use" description={`Harness and model for ${formatKeys("mod+n", IS_MAC)}`} control={chatOptions.length ? <Select label="New chats use" value={chatValue} options={chatOptions} onChange={(value) => void setNewChat(value)} /> : <span className="type-small text-text-faint">No harness yet</span>} />
        {/* Nothing reads these three yet (⌘T always starts a shell; no permission or per-project model default
            on the gateway), so they show only in the design fixture: studio-next-gaps.md "round 3 settings". */}
        {view.fixture ? (
          <>
            <SettingsRow title="New terminals start" description={`What runs when you press ${formatKeys("mod+t", IS_MAC)}`} control={<Select label="New terminals start" value={prefs.newTerminal} options={TERMINAL_OPTIONS} onChange={(value) => prefs.set("newTerminal", value)} />} />
            <SettingsRow title="Ask before commands" description="Ask before shell commands outside project." control={<Switch label="Ask before commands" checked={prefs.askBeforeCommands} onChange={(value) => prefs.set("askBeforeCommands", value)} />} />
            <SettingsRow title="Remember model per project" control={<Switch label="Remember model per project" checked={prefs.rememberModel} onChange={(value) => prefs.set("rememberModel", value)} />} />
          </>
        ) : (
          <SettingsRow title="Keep agents running when Matrix closes" description="Matrix computers and SSH servers only." control={<Switch label="Keep agents running when Matrix closes" checked={prefs.keepAgentsRunning} onChange={(value) => void saveOwnerPref("computer-defaults", { keepAgentsRunning: value })} />} />
        )}
      </Card>
    </Section>
  );
}
