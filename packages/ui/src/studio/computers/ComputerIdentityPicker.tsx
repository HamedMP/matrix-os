import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { COMPUTER_NAME_MAX, type ComputerIdentityChoice } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { ComputerGlyph, ComputerMark } from "../primitives/ComputerMark.js";
import { COMPUTER_COLORS, COMPUTER_EMOJI, COMPUTER_ICONS, type ComputerColor, type ComputerIcon, type ComputerIdentity } from "./computer-identity.js";

/** What Done returns: exactly the values the platform store accepts. */
export type ComputerIdentityPickerChoice = ComputerIdentityChoice;
type PickerEmoji = (typeof COMPUTER_EMOJI)[number];
const isPickerEmoji = (value: string): value is PickerEmoji => (COMPUTER_EMOJI as readonly string[]).includes(value);
const capitalized = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const NEXT: Record<string, (index: number, count: number) => number> = {
  ArrowRight: (i, n) => (i + 1) % n, ArrowDown: (i, n) => (i + 1) % n,
  ArrowLeft: (i, n) => (i - 1 + n) % n, ArrowUp: (i, n) => (i - 1 + n) % n,
  Home: () => 0, End: (_i, n) => n - 1,
};

/**
 * A radio group with one tab stop (the checked item, else the first); arrows, Home and End move the selection and
 * focus, as WAI-ARIA radio groups do.
 */
function RovingRadioGroup<T extends string>({ label, values, value, onChange, labelOf, itemColor, className, itemClassName, children, ...rest }: {
  label: string; values: readonly T[]; value: T | undefined; onChange: (next: T) => void; labelOf: (item: T) => string;
  /** A swatch's own color (sets its accent); grids take the computer color from the group instead. */
  itemColor?: (item: T) => string;
  className: string; itemClassName: string; children: (item: T) => ReactNode; "data-color"?: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const checked = value === undefined ? -1 : values.indexOf(value);
  const stop = checked < 0 ? 0 : checked;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const move = NEXT[event.key];
    if (!move) return;
    event.preventDefault();
    const next = move(index, values.length);
    onChange(values[next]!);
    refs.current[next]?.focus();
  };
  return (
    <div className={className} role="radiogroup" aria-label={label} {...rest}>
      {values.map((item, index) => (
        <button key={item} ref={(node) => { refs.current[index] = node; }} type="button" role="radio" aria-checked={index === checked}
          aria-label={labelOf(item)} tabIndex={index === stop ? 0 : -1} className={itemClassName} data-color={itemColor?.(item)}
          onClick={() => onChange(item)} onKeyDown={(event) => onKeyDown(event, index)}>
          {children(item)}
        </button>
      ))}
    </div>
  );
}

/**
 * Figma Studio/Icon and color picker `3433:237374`: the computer's mark and name, 8 colors, then 24 emoji or 16 icons.
 * Done returns the choice and the name; Auto returns null for the icon (its deterministic default) and keeps the name.
 * `hosted` when a dialog already wraps it. The draft lives here, so a failed save (conflict) keeps what the owner picked.
 */
export function ComputerIdentityPicker({ name, nameEditable = true, identity, busy = false, error, hosted = false, onDone, onClose }: {
  name: string;
  /** False where names can't be stored (a platform from before them): the name shows read-only. */
  nameEditable?: boolean;
  identity: ComputerIdentity;
  busy?: boolean;
  error?: string | null;
  hosted?: boolean;
  onDone: (choice: ComputerIdentityPickerChoice | null, name: string) => void;
  onClose: () => void;
}) {
  const ids = useId();
  const [draftName, setDraftName] = useState(name);
  const nameValid = !nameEditable || draftName.trim().length > 0;
  const [color, setColor] = useState<ComputerColor>(identity.color);
  const [emoji, setEmoji] = useState<PickerEmoji>(isPickerEmoji(identity.emoji) ? identity.emoji : COMPUTER_EMOJI[0]);
  const [icon, setIcon] = useState<ComputerIcon | undefined>(identity.icon);
  const [tab, setTab] = useState<"emoji" | "icon">(identity.icon ? "icon" : "emoji");
  const draft: ComputerIdentity = tab === "icon" && icon ? { color, emoji, icon } : { color, emoji };
  const choice: ComputerIdentityPickerChoice = tab === "icon" && icon ? { color, icon } : { color, emoji };
  const tabId = (option: "emoji" | "icon") => `${ids}-tab-${option}`;
  const panelId = `${ids}-panel`;
  return (
    <div className="st-identity-picker" {...(hosted ? {} : { role: "dialog", "aria-label": "Icon and color" })}>
      <div className="st-identity-picker-head">
        <span className="st-identity-picker-title">Icon and color</span>
        <span className="st-section-header-spacer" />
        <button type="button" className="st-icon-btn" data-size="sm" aria-label="Close" onClick={onClose}><X aria-hidden strokeWidth={1.75} /></button>
      </div>
      <div className="st-identity-picker-preview">
        <ComputerMark identity={draft} size="lg" />
        {nameEditable
          ? <input className="st-identity-picker-name" aria-label="Computer name" value={draftName} maxLength={COMPUTER_NAME_MAX}
            onChange={(event) => setDraftName(event.target.value)} />
          : <span className="st-identity-picker-name" aria-label="Computer name">{name}</span>}
      </div>
      <span className="st-identity-picker-label">Color</span>
      <RovingRadioGroup label="Color" values={COMPUTER_COLORS} value={color} onChange={setColor} labelOf={(item) => `${capitalized(item)} color`}
        itemColor={(item) => item} className="st-identity-swatches" itemClassName="st-identity-swatch">{() => null}</RovingRadioGroup>
      <div className="st-identity-tabs" role="tablist" aria-label="Mark style">
        {(["emoji", "icon"] as const).map((option) => (
          <button key={option} id={tabId(option)} type="button" role="tab" aria-selected={tab === option} aria-controls={panelId}
            tabIndex={tab === option ? 0 : -1} className="st-identity-tab" onClick={() => setTab(option)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const next = option === "emoji" ? "icon" : "emoji";
              setTab(next);
              document.getElementById(tabId(next))?.focus();
            }}>
            {option === "emoji" ? "Emoji" : "Icon"}
          </button>
        ))}
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={tabId(tab)}>
        {tab === "emoji" ? (
          <RovingRadioGroup label="Emoji" values={COMPUTER_EMOJI} value={emoji} onChange={setEmoji} labelOf={(item) => `Emoji ${item}`}
            className="st-identity-grid" itemClassName="st-identity-cell" data-color={color}>{(item) => item}</RovingRadioGroup>
        ) : (
          <RovingRadioGroup label="Icon" values={COMPUTER_ICONS} value={icon} onChange={setIcon} labelOf={(item) => `Icon ${item}`}
            className="st-identity-grid" itemClassName="st-identity-cell" data-color={color}>{(item) => <ComputerGlyph identity={{ emoji, icon: item }} size="lg" />}</RovingRadioGroup>
        )}
      </div>
      {error ? <p role="alert" className="st-identity-picker-error">{error}</p> : null}
      <div className="st-identity-picker-foot">
        <Button tone="studio" variant="ghost" size="sm" disabled={busy || !nameValid} onClick={() => onDone(null, draftName)}>Auto</Button>
        <span className="st-section-header-spacer" />
        <Button tone="studio" variant="primary" size="sm" disabled={busy || !nameValid || (tab === "icon" && !icon)} onClick={() => onDone(choice, draftName)}>Done</Button>
      </div>
    </div>
  );
}
