import * as RadixSwitch from "@radix-ui/react-switch";
import type { ComponentProps, CSSProperties } from "react";

export interface SetupTipsSwitchProps
  extends Omit<ComponentProps<typeof RadixSwitch.Root>, "asChild" | "checked" | "children" | "defaultChecked" | "onCheckedChange" | "style"> {
  checked: boolean;
  onCheckedChange(checked: boolean): void;
  /** Track color when on, e.g. `var(--accent)`. Each surface supplies its own tokens. */
  checkedColor: string;
  /** Track color when off. */
  uncheckedColor: string;
  thumbColor?: string;
}

/**
 * The "Setup tips" switch for every Settings surface (Web Canvas, Web Desktop,
 * Web Mobile, Electron Desktop): Radix keyboard, focus and ARIA behavior with
 * shared geometry. Surfaces pass colors and their focus ring via `className`.
 * Geometry is inline so it renders without the host scanning this package.
 */
export function SetupTipsSwitch({ checked, checkedColor, uncheckedColor, thumbColor = "#fff", disabled, ...props }: SetupTipsSwitchProps) {
  const root: CSSProperties = {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    width: 36,
    height: 20,
    borderRadius: 9999,
    border: "2px solid transparent",
    padding: 0,
    background: checked ? checkedColor : uncheckedColor,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
    transition: "background-color 150ms ease",
  };
  const thumb: CSSProperties = {
    display: "block",
    width: 16,
    height: 16,
    borderRadius: 9999,
    background: thumbColor,
    boxShadow: "0 1px 2px rgb(0 0 0 / 0.25)",
    pointerEvents: "none",
    transform: checked ? "translateX(16px)" : "translateX(0)",
    transition: "transform 150ms ease",
  };
  return (
    <RadixSwitch.Root data-slot="setup-tips-switch" checked={checked} disabled={disabled} style={root} {...props}>
      <RadixSwitch.Thumb data-slot="setup-tips-switch-thumb" style={thumb} />
    </RadixSwitch.Root>
  );
}
