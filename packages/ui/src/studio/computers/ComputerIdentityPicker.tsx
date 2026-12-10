import { useState } from "react";
import { X } from "lucide-react";
import type { ComputerIdentityChoice } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { ComputerGlyph, ComputerMark } from "../primitives/ComputerMark.js";
import { COMPUTER_COLORS, COMPUTER_EMOJI, COMPUTER_ICONS, type ComputerColor, type ComputerIcon, type ComputerIdentity } from "./computer-identity.js";

/** What Done returns: exactly the values the platform store accepts. */
export type ComputerIdentityPickerChoice = ComputerIdentityChoice;
type PickerEmoji = (typeof COMPUTER_EMOJI)[number];
const isPickerEmoji = (value: string): value is PickerEmoji => (COMPUTER_EMOJI as readonly string[]).includes(value);

const capitalized = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/**
 * Figma Studio/Icon and color picker `3433:237374`: the computer's mark and name, 8 colors, then 24 emoji or 16 icons.
 * Done returns the choice; Auto returns null (the deterministic default). `hosted` when a dialog already wraps it.
 */
export function ComputerIdentityPicker({ name, identity, busy = false, error, hosted = false, onDone, onClose }: {
  name: string;
  identity: ComputerIdentity;
  busy?: boolean;
  error?: string | null;
  hosted?: boolean;
  onDone: (choice: ComputerIdentityPickerChoice | null) => void;
  onClose: () => void;
}) {
  const [color, setColor] = useState<ComputerColor>(identity.color);
  const [emoji, setEmoji] = useState<PickerEmoji>(isPickerEmoji(identity.emoji) ? identity.emoji : COMPUTER_EMOJI[0]);
  const [icon, setIcon] = useState<ComputerIcon | undefined>(identity.icon);
  const [tab, setTab] = useState<"emoji" | "icon">(identity.icon ? "icon" : "emoji");
  const draft: ComputerIdentity = tab === "icon" && icon ? { color, emoji, icon } : { color, emoji };
  const choice: ComputerIdentityPickerChoice = tab === "icon" && icon ? { color, icon } : { color, emoji };
  return (
    <div className="st-identity-picker" {...(hosted ? {} : { role: "dialog", "aria-label": "Icon and color" })}>
      <div className="st-identity-picker-head">
        <span className="st-identity-picker-title">Icon and color</span>
        <span className="st-section-header-spacer" />
        <button type="button" className="st-icon-btn" data-size="sm" aria-label="Close" onClick={onClose}><X aria-hidden strokeWidth={1.75} /></button>
      </div>
      <div className="st-identity-picker-preview">
        <ComputerMark identity={draft} size="lg" />
        <span className="st-identity-picker-name" aria-label="Computer name">{name}</span>
      </div>
      <span className="st-identity-picker-label">Color</span>
      <div className="st-identity-swatches" role="radiogroup" aria-label="Color">
        {COMPUTER_COLORS.map((option) => (
          <button key={option} type="button" role="radio" aria-checked={option === color} aria-label={`${capitalized(option)} color`}
            className="st-identity-swatch" data-color={option} onClick={() => setColor(option)} />
        ))}
      </div>
      <div className="st-identity-tabs" role="tablist" aria-label="Mark style">
        {(["emoji", "icon"] as const).map((option) => (
          <button key={option} type="button" role="tab" aria-selected={tab === option} className="st-identity-tab" onClick={() => setTab(option)}>
            {option === "emoji" ? "Emoji" : "Icon"}
          </button>
        ))}
      </div>
      <div className="st-identity-grid" role="radiogroup" aria-label={tab === "emoji" ? "Emoji" : "Icon"} data-color={color}>
        {tab === "emoji"
          ? COMPUTER_EMOJI.map((option) => (
            <button key={option} type="button" role="radio" aria-checked={option === emoji} aria-label={`Emoji ${option}`}
              className="st-identity-cell" onClick={() => setEmoji(option)}>{option}</button>
          ))
          : COMPUTER_ICONS.map((option) => (
            <button key={option} type="button" role="radio" aria-checked={option === icon} aria-label={`Icon ${option}`}
              className="st-identity-cell" onClick={() => setIcon(option)}><ComputerGlyph identity={{ emoji, icon: option }} size="lg" /></button>
          ))}
      </div>
      {error ? <p role="alert" className="st-identity-picker-error">{error}</p> : null}
      <div className="st-identity-picker-foot">
        <Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => onDone(null)}>Auto</Button>
        <span className="st-section-header-spacer" />
        <Button tone="studio" variant="primary" size="sm" disabled={busy || (tab === "icon" && !icon)} onClick={() => onDone(choice)}>Done</Button>
      </div>
    </div>
  );
}
