"use client";

import { X } from "lucide-react";
import { Cut, Icon, Row } from "../ui/shared.js";
import { directoryLetters, modifierLabel, placeKeys, views, type Bindings } from "./preferences.js";
import { numbered, type NumberTarget } from "./shortcuts.js";

export interface KeyRow {
  id: string;
  title: string;
}

export type KeyRows = Readonly<Record<NumberTarget["type"], readonly KeyRow[]>>;

export interface KeysProps {
  bindings: Bindings;
  rows: KeyRows;
  browser?: boolean;
  detached?: boolean;
  onJump: (target: NumberTarget) => void;
  onCustomize: () => void;
  onClose: () => void;
}

const directoryNames = ["Computers", "Projects", "Spaces"];
const rowGroups = [
  ["place", "Place tabs", "top"],
  ["tab", "Session tabs", "left"],
  ["machine", "Computers", "computer"],
  ["space", "Spaces", "space"],
] as const;

export function Keys({ bindings, rows, browser, detached, onJump, onCustomize, onClose }: KeysProps) {
  const closeRows = detached
    ? [["Close session", browser ? undefined : "⌘W"]]
    : (["top", "left"] as const).map(row => [
      row === "top" ? "Close top tab" : "Close left tab",
      browser && bindings[row] === "Meta" ? undefined : modifierLabel(bindings[row]) + "W",
    ]);
  const navigation = [
    ["All computers", "⌥0"],
    ["Current overview", "⌘0"],
    ...closeRows,
    ["New chat", browser ? "⌥⇧N" : "⌘N"],
    ["New terminal", browser ? "⌥⇧T" : "⌘T"],
    [detached ? "Move tabs" : "Toggle sidebar", "⌘B"],
    ["Search Studio", "⌘K"],
    ["Back / Forward", "⌘[ / ⌘]"],
    ["Studio settings", "⌘,"],
    ["Shortcuts", "?"],
  ];
  const directories = placeKeys(bindings);
  const choices = [
    ...views.map((view, i) => [view, "⌘⌥" + (i + 1)]),
    ...directoryNames.map((name, i) => [name, directories[i]]),
    ["Cancel selection", "Esc"],
  ];

  return <div className="st-lib-key-reference">
    <header>
      <h2>Keyboard shortcuts</h2>
      <Row className="st-lib-key-action" variant="outline" onClick={onCustomize}>Customize</Row>
      <Icon icon={X} label="Close menu" action={onClose} />
    </header>
    {rowGroups.map(([type, title, group]) => {
      if (type === "place" && detached) return null;
      const mod = detached && type === "tab" ? "Meta" : bindings[group];
      const values = numbered([rows[type]]);
      return <section key={type}>
        <h3>{detached && type === "tab" ? "Open tabs" : title}</h3>
        {values.map(({ id, title: item }, i) => (
          <Row key={id} onClick={() => { onClose(); onJump({ type, i }); }}>
            <Cut>{item}</Cut>
            {(!browser || mod !== "Meta") && <kbd>{modifierLabel(mod)}{i + 1}</kbd>}
          </Row>
        ))}
        {values.length === 0 && <small className="st-lib-key-empty">No tabs in this view.</small>}
      </section>;
    })}
    <section>
      <h3>Navigation</h3>
      {navigation.map(([name, keys]) => keys && <div className="st-lib-key-line" key={name}>
        <span>{name}</span><kbd>{keys}</kbd>
      </div>)}
    </section>
    <section className="st-lib-key-choices">
      <h3>Choose a view, then press 1–9</h3>
      {choices.map(([name, keys]) => <div className="st-lib-key-line" key={name}><span>{name}</span><kbd>{keys}</kbd></div>)}
    </section>
    <p>
      {browser ? "Use a different modifier for any row whose Command shortcut is reserved by your browser."
        : detached ? "Hold ⌘ to number sessions."
          : "Hold " + modifierLabel(bindings.top) + " for top tabs or " + modifierLabel(bindings.left) + " for left tabs."}
      {" While typing, use ⌘⇧C, ⌘⇧P or ⌘⇧S to switch views."}
    </p>
  </div>;
}

export function ChoiceHint() {
  return <strong className="st-lib-choice-hint" role="status">1–9 to open · Esc to cancel</strong>;
}

/** Mount next to the corresponding Library directory trigger. */
export function DirectoryHint({ section }: { section: 0 | 1 | 2 }) {
  return <kbd className="st-lib-dir-key" aria-hidden>{directoryLetters[section]}</kbd>;
}
