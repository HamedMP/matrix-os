/**
 * swarm-stub: Switch from WS-3 (`packages/ui/src/studio/primitives/Switch.tsx`, Figma 3030:199).
 * Identical props; replace the import when WS-3 lands on main.
 */
export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  id?: string;
}

export function Switch({ checked, onCheckedChange, label, disabled, id }: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      style={{
        width: 32, height: 18, borderRadius: 999, border: "none", padding: 2, flexShrink: 0,
        background: checked ? "var(--matrix-fg, var(--foreground))" : "var(--matrix-border, var(--border))",
        opacity: disabled ? 0.5 : 1, cursor: disabled ? "not-allowed" : "pointer", display: "flex",
        justifyContent: checked ? "flex-end" : "flex-start", transition: "background 120ms ease",
      }}
    >
      <span aria-hidden="true" style={{ width: 14, height: 14, borderRadius: 999, background: "var(--matrix-card, #fff)" }} />
    </button>
  );
}
