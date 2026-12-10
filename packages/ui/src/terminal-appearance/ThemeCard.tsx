// One terminal look in the gallery (Figma 19.1, 3113:57957): a three-line
// terminal sample in the look's colours, its name, a source badge and the
// selected check.
import type { ReactElement } from "react";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";

const SOURCE_BADGE: Partial<Record<TerminalTheme["source"], string>> = { plugin: "Plugin", imported: "Imported" };

export function TerminalThemeSample({ theme, lines = "card" }: { theme: TerminalTheme; lines?: "card" | "preview" }): ReactElement {
  const rows = lines === "card"
    ? [
        { text: "~/matrix-os $ git status", color: theme.foreground },
        { text: "On branch fix-ci", color: theme.cursor },
        { text: "M  shell/Studio.tsx", color: theme.foreground },
      ]
    : [
        { text: "~/matrix-os $ bun run test --filter studio", color: theme.foreground },
        { text: "✓ shell/studio/tab-bar.test.ts (12)", color: theme.palette.green },
        { text: "✗ shell/studio/status-bar.test.ts > shows usage segment", color: theme.palette.red },
        { text: "Tests 1 failed | 411 passed", color: theme.foreground },
      ];
  return (
    <div className="matrix-terminal-theme-sample" style={{ background: theme.background }} aria-hidden="true">
      {rows.map((row) => <div key={row.text} style={{ color: row.color }}>{row.text}</div>)}
    </div>
  );
}

export function ThemeCard(props: {
  theme: TerminalTheme;
  selected: boolean;
  focused: boolean;
  onSelect(): void;
  onHover?(entering: boolean): void;
}): ReactElement {
  const { theme, selected } = props;
  const badge = SOURCE_BADGE[theme.source];
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-label={`${theme.name}, ${theme.base}${selected ? ", selected" : ""}`}
      tabIndex={props.focused ? 0 : -1}
      className="matrix-terminal-theme-card"
      data-selected={selected ? "true" : undefined}
      onClick={props.onSelect}
      onPointerEnter={() => props.onHover?.(true)}
      onPointerLeave={() => props.onHover?.(false)}
      onFocus={() => props.onHover?.(true)}
      onBlur={() => props.onHover?.(false)}
    >
      <TerminalThemeSample theme={theme} />
      <span className="matrix-terminal-theme-card__row">
        <span className="matrix-terminal-theme-card__name">{theme.name}</span>
        {badge ? <span className="matrix-terminal-theme-card__badge">{badge}</span> : null}
        {selected ? <span className="matrix-terminal-theme-card__check" aria-hidden="true">✓</span> : null}
      </span>
    </button>
  );
}
