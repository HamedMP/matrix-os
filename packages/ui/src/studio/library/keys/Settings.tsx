"use client";

import { Keyboard, PanelsTopLeft, Play, RotateCcw, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Choice } from "../ui/Controls.js";
import { Cut, Icon, Row } from "../ui/shared.js";
import {
  changeBinding, directoryMods, example, groups, layouts, maxModeLength, maxModes, modifierLabel, numberGroups, numberMods,
  parseMode, resetBindings, saveBindings, savedModes, saveModes, saveWindowTabs, statuses, views,
  type Bindings, type LibraryMode, type WindowTabs,
} from "./preferences.js";

const help = [
  "Design a Matrix Studio mode. Return only JSON using these fields.",
  "name: up to 32 characters",
  "layout: " + layouts.join(" | "),
  "view: " + views.join(" | "),
  "group: " + groups.join(" | "),
  "status: " + statuses.join(" | "),
  "I want to see agents waiting for my input, grouped by checkout.",
].join("\n");

type SettingGroup = keyof Bindings;
const labels: Record<SettingGroup, string> = {
  top: "Top tabs", left: "Left tabs", computer: "Computers", space: "Spaces", directory: "Jump to a view",
};
const names: Record<Bindings[SettingGroup], string> = {
  Meta: "Command", Alt: "Option", Ctrl: "Control", "Meta+Ctrl": "Cmd Control", "Meta+Shift": "Cmd Shift",
};
const positions = [{ id: "top", text: "Top" }, { id: "left", text: "Left" }] as const;

function modeValidation(raw: string): { spec?: LibraryMode; issue?: string } {
  try {
    return { spec: parseMode(raw) };
  } catch (error) {
    return { issue: error instanceof Error ? error.message : "The mode could not be read." };
  }
}

function Modes({ onApply }: { onApply: (mode: LibraryMode) => void }) {
  const [modes, setModes] = useState(savedModes);
  const [raw, setRaw] = useState(() => JSON.stringify(example, null, 2));
  const [guide, setGuide] = useState(false);
  const [failed, setFailed] = useState(false);
  const { spec, issue } = modeValidation(raw);

  function save(list: LibraryMode[]) {
    const saved = saveModes(list);
    setFailed(!saved);
    if (saved) setModes(list);
    return saved;
  }

  return <section className="st-lib-mode-editor">
    {modes.map((mode, index) => <div className="st-lib-mode-saved" key={mode.name}>
      <Row onClick={() => onApply(mode)}><Play aria-hidden /><Cut>{mode.name}</Cut><small>{mode.layout}</small></Row>
      <Row className="st-lib-key-action" onClick={() => setRaw(JSON.stringify(mode, null, 2))}>Duplicate</Row>
      <Icon icon={Trash2} label={"Remove mode " + mode.name} action={() => save(modes.filter((_, i) => index !== i))} />
    </div>)}
    <h3>Create a mode with an agent</h3>
    <p>Ask your agent for a view, then paste its JSON below. Modes reuse your sessions and leave the built-in layouts intact.</p>
    <Row variant="outline" className="st-lib-key-action" aria-expanded={guide} onClick={() => setGuide(!guide)}>
      {guide ? "Hide" : "Show"} example prompt
    </Row>
    {guide && <textarea readOnly rows={6} aria-label="Example prompt" onFocus={event => event.currentTarget.select()} value={help} />}
    <textarea aria-label="Mode JSON" rows={7} maxLength={maxModeLength} spellCheck={false} value={raw} onChange={event => setRaw(event.currentTarget.value)} />
    <p role="status">{issue ?? (spec && [spec.layout, spec.view, spec.group + " groups", spec.status].join(" · "))}</p>
    {failed && <p role="alert">Couldn’t save modes on this device.</p>}
    <footer>
      <Row className="st-lib-key-action" variant="outline" disabled={!spec} onClick={() => { if (spec) onApply(spec); }}>Try once</Row>
      <Row className="st-lib-key-action" variant="primary"
        disabled={!spec || modes.length >= maxModes || modes.some(mode => mode.name === spec.name)}
        onClick={() => { if (spec && save([...modes, spec])) onApply(spec); }}>Save and open</Row>
    </footer>
  </section>;
}

export interface SettingsProps {
  bindings: Bindings;
  windowPosition: WindowTabs;
  onClose: () => void;
  onApplyMode: (mode: LibraryMode) => void;
}

export function Settings({ bindings, windowPosition, onClose, onApplyMode }: SettingsProps) {
  const [tab, setTab] = useState<"shortcuts" | "modes">("shortcuts");
  const [failed, setFailed] = useState(false);

  return <div className="st-lib-key-settings">
    <header><h2>Studio settings</h2><Icon icon={X} label="Close settings" action={onClose} /></header>
    <div className="st-lib-key-segments" aria-label="Studio settings sections">
      <Row aria-pressed={tab === "shortcuts"} onClick={() => setTab("shortcuts")}><Keyboard aria-hidden />Shortcuts</Row>
      <Row aria-pressed={tab === "modes"} onClick={() => setTab("modes")}><PanelsTopLeft aria-hidden />Modes</Row>
    </div>
    {tab === "modes" ? <Modes onApply={onApplyMode} /> : <>
      <div className="st-lib-key-setting">
        <span>Separate windows<small>⌘1–9 and ⌘W follow the tabs</small></span>
        <Choice label="Session tab position" value={windowPosition} options={positions} onChange={position => setFailed(!saveWindowTabs(position))} />
      </div>
      <p>Hold a modifier to reveal its shortcuts. Press a number to switch, or W to close the active tab in that row.</p>
      {([...numberGroups, "directory"] as const).map(group => (
        <div className="st-lib-key-setting" key={group}>
          <span>{labels[group]}<small>
            {group === "directory" ? "C, P or S, then 1–9" : group === "top" || group === "left" ? "1–9 to select · W to close" : "1–9 to select"}
          </small></span>
          <Choice label={labels[group]} value={bindings[group]}
            options={(group === "directory" ? directoryMods : numberMods).map(id => ({ id, text: modifierLabel(id) + "  " + names[id] }))}
            onChange={key => setFailed(!saveBindings(changeBinding(bindings, group, key)))} />
        </div>
      ))}
      <p>Assigning a modifier already in use swaps the two assignments. In a separate window, ⌘B moves the tabs.</p>
      {failed && <p role="alert">Couldn’t save shortcuts on this device.</p>}
      <footer>
        <Row className="st-lib-key-action" variant="outline" onClick={() => setFailed(!resetBindings())}>
          <RotateCcw aria-hidden />Restore defaults
        </Row>
        <Row className="st-lib-key-action" variant="primary" onClick={onClose}>Done</Row>
      </footer>
    </>}
  </div>;
}
