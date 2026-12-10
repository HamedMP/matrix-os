import { Columns2, Layers, Monitor, PanelTop, Rows2, X, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { create } from "zustand";
import type { SpawnHarness, SpawnTarget } from "@matrix-os/contracts/agents-orchestration";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { Button, cx, Dialog, Field, Icon, Input, Select, Switch } from "@matrix-os/studio-ui";
import { failed, openTerminal, syncTab } from "./actions";
import { hintKeys } from "./hints";
import { TERMINAL_KEYS } from "./keymap";
import { leaves, split, type PaneTarget } from "./layout";
import { factsKey, displayPath } from "./model";
import { useTerminals } from "./store";
import { labelsFromChips, newRequestId, placementFor, SPAWN_HARNESS_OPTIONS, validSpawnName } from "./spawn-model";

/** Who asked: the pane the dialog opened from (its tab and leaf), or nothing (palette, no tab). */
interface SpawnFrom { tabId: string; leafId: string; target: PaneTarget }
interface SpawnDialogState { from: SpawnFrom | null; open: boolean; show(from: SpawnFrom | null): void; close(): void }
export const useSpawnDialog = create<SpawnDialogState>((set) => ({
  from: null,
  open: false,
  show: (from) => set({ open: true, from }),
  close: () => set({ open: false, from: null }),
}));

const PLACES: ReadonlyArray<{ target: SpawnTarget; label: string; icon: LucideIcon; needsPane?: boolean }> = [
  { target: "split_right", label: "Split right", icon: Columns2, needsPane: true },
  { target: "split_below", label: "Split below", icon: Rows2, needsPane: true },
  { target: "tab", label: "New tab", icon: PanelTop },
  { target: "space", label: "New space", icon: Layers },
  { target: "computer", label: "Computer…", icon: Monitor },
];

/** The keys that do the same without the dialog (a plain shell there), shown under each place as Figma does. */
const PLACE_KEYS: Partial<Record<SpawnTarget, string>> = {
  split_right: hintKeys(TERMINAL_KEYS.splitRight),
  split_below: hintKeys(TERMINAL_KEYS.splitDown),
  tab: hintKeys(TERMINAL_KEYS.newTerminal),
  computer: "›",
};

/** Mounted once (overlay); renders the 80.1 picker while open. */
export function SpawnDialogHost() {
  const open = useSpawnDialog((state) => state.open);
  // DESIGN FIXTURE (`?fixture=figma&spawn=1`): opens over the first terminal tab, for the 80.1 capture.
  useEffect(() => {
    if (!fixtureActive("figma") || !new URLSearchParams(location.search).has("spawn")) return;
    return useTerminals.subscribe((state) => {
      if (useSpawnDialog.getState().open) return;
      const [tabId, layout] = Object.entries(state.layouts)[0] ?? [];
      const leaf = layout ? leaves(layout.root)[0] : undefined;
      if (tabId && leaf) useSpawnDialog.getState().show({ tabId, leafId: leaf.id, target: leaf.target });
    });
  }, []);
  return open ? <SpawnDialog /> : null;
}

/**
 * Figma 80.1 `3190:157616` "Open new…": where (split, tab, space or another computer), which agent,
 * its name, labels, folder and computer, and how it lives (background, ends with the parent, kept
 * across restarts, pinned to the side). Spawns through the computer's `agents.spawn`.
 */
function SpawnDialog() {
  const client = useClient();
  const from = useSpawnDialog((state) => state.from);
  const close = useSpawnDialog((state) => state.close);
  const { computers } = useComputers();
  const facts = useTerminals((state) => (from ? state.facts[factsKey(from.target.computer, from.target.workspaceId, from.target.tabId)] : undefined));
  const online = useMemo(() => computers.filter((computer) => computer.health === "online" && computer.kind !== "this-mac"), [computers]);
  const [place, setPlace] = useState<SpawnTarget>(from ? "split_right" : "tab");
  const [harness, setHarness] = useState<SpawnHarness>("claude");
  const [name, setName] = useState("");
  const [chips, setChips] = useState<string[]>([]);
  const [chip, setChip] = useState("");
  const [cwd, setCwd] = useState("");
  const [computer, setComputer] = useState(from?.target.computer ?? online[0]?.slot ?? "primary");
  const [background, setBackground] = useState(true);
  const [endWithParent, setEndWithParent] = useState(false);
  const [keep, setKeep] = useState(true);
  const [pinSide, setPinSide] = useState(false);
  const [parent, setParent] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [requestId] = useState(newRequestId);

  // The parent is the agent node behind the pane, when the computer knows one.
  useEffect(() => {
    if (!from) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    client.computer(from.target.computer).agents.nodes.list({}, { signal: controller.signal }).then((result) => {
      const node = result.nodes.find((candidate) => candidate.workspaceId === from.target.workspaceId && candidate.tabId === from.target.tabId);
      if (node) setParent({ id: node.id, name: node.name });
    }).catch((error: unknown) => console.warn("[studio] spawn parent lookup", error instanceof Error ? error.name : "unknown"))
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, from]);

  const parentName = parent?.name ?? facts?.name ?? null;
  const folderHint = facts ? displayPath(facts.cwd) : "~/";

  const addChip = () => {
    const text = chip.trim();
    if (!text) return;
    setChips((current) => (current.includes(text) || current.length >= 32 ? current : [...current, text]));
    setChip("");
  };
  const onChipKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") { event.preventDefault(); addChip(); }
    if (event.key === "Backspace" && !chip) setChips((current) => current.slice(0, -1));
  };

  const spawn = async () => {
    const trimmed = name.trim();
    if (!validSpawnName(trimmed)) { setProblem("Give it a name (up to 64 characters)."); return; }
    setBusy(true);
    setProblem(null);
    const ctx = shellContext(client);
    try {
      const labels = labelsFromChips([...chips, chip]);
      const result = await client.computer(computer).agents.spawn({
        target: place,
        computerId: computer,
        harness,
        name: trimmed,
        ...(Object.keys(labels).length ? { labels } : {}),
        ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
        background,
        lifetime: endWithParent ? "end_with_parent" : "outlive",
        keep,
        pinSide,
        ...(parent ? { parentNodeId: parent.id } : {}),
        clientRequestId: requestId,
      }, { signal: AbortSignal.timeout(20_000) });
      const target: PaneTarget = { computer, workspaceId: result.node.workspaceId, tabId: result.node.tabId };
      const placement = placementFor(place, from !== null && computer === from.target.computer);
      const layout = from ? useTerminals.getState().layouts[from.tabId] : undefined;
      if (placement !== "tab" && from && layout && leaves(layout.root).length < 16) {
        const next = split(layout, from.leafId, placement, target);
        if (next) { useTerminals.getState().setLayout(from.tabId, next); syncTab(from.tabId); }
        else openTerminal(ctx, target);
      } else if (!background || placement !== "tab") {
        openTerminal(ctx, target);
      } else {
        ctx.notify({ tone: "info", title: `${trimmed} started`, body: "Running in the background. It shows in the sidebar." });
      }
      close();
    } catch (error: unknown) {
      setBusy(false);
      failed(ctx, "Couldn't open it", error);
      setProblem("That didn't start. Try again, or pick another computer.");
    }
  };

  const options = online.length ? online : computers.filter((candidate) => candidate.health !== "offline");
  return (
    <Dialog
      open
      onClose={close}
      width={472}
      label="Open new"
      title="Open new…"
      lead={parentName ? <span className="type-caption ml-auto text-text-faint">Parent · {parentName}</span> : undefined}
      footer={(
        <div className="flex w-full items-center gap-2">
          <span className="type-caption mr-auto text-text-faint">matrix spawn works too</span>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void spawn()}>Spawn</Button>
        </div>
      )}
    >
      <div className="flex flex-col gap-3.5">
        <div role="radiogroup" aria-label="Open in" className="grid grid-cols-5 gap-2">
          {PLACES.map((option) => {
            const disabled = option.needsPane && !from;
            const selected = place === option.target;
            return (
              <button
                key={option.target}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={disabled}
                onClick={() => setPlace(option.target)}
                className={cx(
                  "flex h-[78px] flex-col items-center justify-center gap-1 rounded-lg border px-1 transition-colors duration-100 disabled:opacity-40",
                  selected ? "border-tint-text-info bg-tint-info text-tint-text-info" : "border-border-default bg-surface-base text-text-primary hover:bg-surface-hover",
                )}
              >
                <Icon icon={option.icon} size={16} />
                <span className="type-small-medium whitespace-nowrap">{option.label}</span>
                <span className={cx("type-caption h-3.5 whitespace-nowrap", selected ? "text-tint-text-info" : "text-text-faint")}>{PLACE_KEYS[option.target] ?? ""}</span>
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Run">{() => <Select<SpawnHarness> label="Run" value={harness} options={SPAWN_HARNESS_OPTIONS} onChange={(next) => setHarness(next)} />}</Field>
          <Field label="Name" {...(problem && !validSpawnName(name.trim()) ? { error: problem } : {})}>
            {(id) => <Input id={id} data-autofocus value={name} maxLength={64} placeholder="site-redesign" onChange={(event) => setName(event.target.value)} invalid={Boolean(problem) && !validSpawnName(name.trim())} />}
          </Field>
        </div>
        <Field label="Labels">
          {(id) => (
            <div className="flex min-h-7 flex-wrap items-center gap-1 rounded-md border border-border-default bg-surface-base px-1.5 py-[3px] focus-within:border-ring">
              {chips.map((text) => (
                <span key={text} className="type-caption inline-flex h-5 items-center gap-1 rounded-sm border border-border-default bg-surface-sunken pr-0.5 pl-1.5 text-text-primary">
                  {text}
                  <button type="button" aria-label={`Remove ${text}`} onClick={() => setChips((current) => current.filter((value) => value !== text))} className="flex size-4 items-center justify-center rounded-sm text-text-muted hover:text-text-primary"><Icon icon={X} size={10} /></button>
                </span>
              ))}
              <input id={id} value={chip} maxLength={62} onChange={(event) => setChip(event.target.value)} onKeyDown={onChipKey} onBlur={addChip} placeholder={chips.length ? "" : "Add label"}
                className="type-small min-w-[80px] flex-1 bg-transparent py-0.5 text-text-primary outline-none placeholder:text-text-faint" />
            </div>
          )}
        </Field>
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <Field label="Working folder">{(id) => <Input id={id} value={cwd} placeholder={folderHint} onChange={(event) => setCwd(event.target.value)} spellCheck={false} autoComplete="off" />}</Field>
          <Field label="Computer">{() => (
            <Select label="Computer" value={computer} onChange={(slot) => { setComputer(slot); if (from && slot !== from.target.computer) setPlace("computer"); }}
              options={options.map((candidate) => ({ value: candidate.slot, label: candidate.label }))} />
          )}</Field>
        </div>
        <div className="flex flex-col gap-3 border-t border-border-default pt-3.5">
          <Toggle label="Open in the background" hint="Runs in the background · card in parent." checked={background} onChange={setBackground} />
          <Toggle label="End with the parent" hint={`Off: keeps running if ${parentName ?? "the parent"} stops.`} checked={endWithParent} onChange={setEndWithParent} disabled={!parent} />
          <Toggle label="Keep and recover" hint="Comes back after a restart or reconnect." checked={keep} onChange={setKeep} />
          <Toggle label="Pin to the side" hint="Opens in the right column." checked={pinSide} onChange={setPinSide} />
        </div>
        {problem && validSpawnName(name.trim()) ? <span className="type-small text-tint-text-failed">{problem}</span> : null}
      </div>
    </Dialog>
  );
}

function Toggle({ label, hint, checked, onChange, disabled = false }: { label: string; hint: string; checked: boolean; onChange(next: boolean): void; disabled?: boolean }) {
  return (
    <div className={cx("flex items-center gap-3", disabled && "opacity-50")}>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="type-small-medium text-text-primary">{label}</span>
        <span className="type-caption text-text-muted">{hint}</span>
      </div>
      <Switch label={label} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}
