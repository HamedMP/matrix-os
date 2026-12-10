"use client";

import type { ReactNode } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../Select.js";
import { Switch } from "../../studio/primitives/Switch.js";
import { STUDIO_DENSITIES } from "../../studio/density.js";
import { AppearanceSection } from "./AppearanceSection.js";

/** One row of a 3g.13 settings card: label and detail on the left, its control on the right. */
function Row({ label, detail, control }: { label: string; detail?: string; control: ReactNode }) {
  return (
    <div className="mx-pool__toggle">
      <div>
        <span>{label}</span>
        {detail ? <small>{detail}</small> : null}
      </div>
      {control}
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: ReadonlyArray<{ id: T; label: string }>; onChange(value: T): void;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)}>
      <SelectTrigger tone="studio" aria-label={label} className="mx-appearance__select"><SelectValue /></SelectTrigger>
      <SelectContent>{options.map((option) => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}</SelectContent>
    </Select>
  );
}

export type DefaultView = "studio" | "desktop" | "canvas";
const VIEWS: ReadonlyArray<{ id: DefaultView; label: string }> = [
  { id: "studio", label: "Studio" }, { id: "desktop", label: "Desktop" }, { id: "canvas", label: "Canvas" },
];

export interface AppearanceLayoutProps {
  /** t14m: the remembered presentation on this host. */
  view: { value: DefaultView; onChange(view: DefaultView): void };
  density: { value: string; onChange(density: string): void };
  /** Only where the host can size text. */
  textSize?: { value: number; options: readonly number[]; onChange(size: number): void };
}

/** Figma 3g.13 Layout: Default view, Density, Text size. */
export function AppearanceLayout({ view, density, textSize }: AppearanceLayoutProps) {
  return (
    <AppearanceSection title="Layout">
      <div className="mx-settings-card mx-pool__behavior-card">
        <Row label="Default view" detail="Studio, Desktop, or Canvas." control={<Choice label="Default view" value={view.value} options={VIEWS} onChange={view.onChange} />} />
        <Row label="Density" control={<Choice label="Density" value={density.value} options={STUDIO_DENSITIES} onChange={density.onChange} />} />
        {textSize ? (
          <Row label="Text size" control={(
            <Choice label="Text size" value={String(textSize.value)} onChange={(size) => textSize.onChange(Number(size))}
              options={textSize.options.map((size) => ({ id: String(size), label: `${size} px` }))} />
          )} />
        ) : null}
      </div>
    </AppearanceSection>
  );
}

/** Figma 3g.13 Material: Rex material is macOS Electron window vibrancy (WS-3); elsewhere it reads 'macOS app only'. */
export function AppearanceMaterial({ state, onChange }: { state: { supported: boolean; enabled: boolean } | null; onChange?(on: boolean): void }) {
  const supported = state?.supported === true && onChange !== undefined;
  return (
    <AppearanceSection title="Material">
      <div className="mx-settings-card mx-pool__behavior-card">
        <div className="mx-pool__toggle">
          <div>
            <span>Rex material</span>
            <small>Translucent sidebar (macOS Electron only).</small>
          </div>
          {state && !state.supported ? <span className="mx-this-computer__tag">macOS app only</span> : null}
          <Switch label="Rex material" checked={state?.enabled === true} disabled={!supported} onCheckedChange={(on) => onChange?.(on)} />
        </div>
      </div>
    </AppearanceSection>
  );
}

export type ReduceMotion = "system" | "on" | "off";
const MOTION: ReadonlyArray<{ id: ReduceMotion; label: string }> = [
  { id: "system", label: "System" }, { id: "on", label: "On" }, { id: "off", label: "Off" },
];

/** Figma 3g.13 Motion: Reduce motion follows the OS by default (t14m: System / On / Off). */
export function AppearanceMotion({ value, onChange }: { value: ReduceMotion; onChange(value: ReduceMotion): void }) {
  return (
    <AppearanceSection title="Motion">
      <div className="mx-settings-card mx-pool__behavior-card">
        <Row label="Reduce motion" detail="Panels open instantly; dialogs skip the fade."
          control={<Choice label="Reduce motion" value={value} options={MOTION} onChange={onChange} />} />
      </div>
    </AppearanceSection>
  );
}
