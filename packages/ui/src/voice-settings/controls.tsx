"use client";

import type { ReactNode } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";

// swarm-stub: Switch from WS-3 (`packages/ui/src/studio/primitives/Switch.tsx`, same props).
export function Switch({ checked, onCheckedChange, label, disabled }: { checked: boolean; onCheckedChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className="voice-settings-switch" onClick={() => onCheckedChange(!checked)} />;
}

export function Segmented<T extends string>({ value, options, onChange, label, disabled }: {
  value: T; options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>; onChange: (value: T) => void; label: string; disabled?: boolean;
}) {
  return <div role="radiogroup" aria-label={label} className="voice-settings-segmented">
    {options.map((option) => (
      <button key={option.value} type="button" role="radio" aria-checked={value === option.value} disabled={disabled || option.disabled}
        onClick={() => onChange(option.value)}>{option.label}</button>
    ))}
  </div>;
}

export function Choice<T extends string>({ value, options, onChange, label, disabled }: {
  value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (value: T) => void; label: string; disabled?: boolean;
}) {
  return <Select value={value} onValueChange={(next) => onChange(next as T)} disabled={disabled}>
    <SelectTrigger aria-label={label} className="voice-settings-select"><SelectValue /></SelectTrigger>
    <SelectContent>{options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
  </Select>;
}

export function Row({ title, detail, children, badge }: { title: string; detail?: string; children?: ReactNode; badge?: string }) {
  return <div className="voice-settings-row">
    <div className="voice-settings-row-text">
      <p className="voice-settings-row-title">{title}{badge ? <span className="voice-settings-badge">{badge}</span> : null}</p>
      {detail ? <p className="voice-settings-row-detail">{detail}</p> : null}
    </div>
    {children ? <div className="voice-settings-row-control">{children}</div> : null}
  </div>;
}

export function Section({ title, detail, aside, children }: { title: string; detail?: string; aside?: ReactNode; children: ReactNode }) {
  return <section className="voice-settings-section" aria-label={title}>
    <header><div><h3>{title}</h3>{detail ? <p>{detail}</p> : null}</div>{aside}</header>
    <div className="voice-settings-card">{children}</div>
  </section>;
}
