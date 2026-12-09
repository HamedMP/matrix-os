import tokens from "../../design/figma-tokens.json";
import { Board } from "./Board";

const cssName = (figma: string) => figma.replace(/^Studio\//, "").replace(/[/ ]+/g, "-").toLowerCase();

type ColorTokens = Record<string, { light: string; dark: string }>;

// Static class names so Tailwind generates every type utility (it cannot see built strings).
const TYPE_CLASS: Record<string, string> = {
  "Studio/display": "type-display",
  "Studio/title": "type-title",
  "Studio/heading": "type-heading",
  "Studio/chat": "type-chat",
  "Studio/body": "type-body",
  "Studio/body-medium": "type-body-medium",
  "Studio/body-strong": "type-body-strong",
  "Studio/small": "type-small",
  "Studio/small-medium": "type-small-medium",
  "Studio/caption": "type-caption",
  "Studio/caption-medium": "type-caption-medium",
  "Studio/overline": "type-overline",
  "Studio/metric": "type-metric",
  "Studio/mono": "type-mono",
  "Studio/mono-medium": "type-mono-medium",
  "Studio/mono-13": "type-mono-13",
};

/** 02 Foundations (3055:16774): colour (per mode), type, radii, elevation, sizes. */
export function Foundations({ theme }: { theme: "light" | "dark" }) {
  const colors = tokens.color as ColorTokens;
  const groups = new Map<string, string[]>();
  for (const name of Object.keys(colors)) {
    const group = name.split("/")[0] ?? name;
    groups.set(group, [...(groups.get(group) ?? []), name]);
  }
  return (
    <>
      <Board title={`Color · ${theme === "light" ? "Light" : "Dark"}`} node="3055:16774" note="Studio collection. Orca-derived neutrals; Matrix brand green only for brand moments. Color = state, never decoration.">
        <div className="flex flex-col gap-3">
          {[...groups.entries()].map(([group, names]) => (
            <div key={group} className="flex flex-col gap-1.5">
              <span className="type-overline text-text-faint">{group}</span>
              <div className="flex flex-wrap gap-3">
                {names.map((name) => (
                  <div key={name} className="flex w-[88px] flex-col gap-1">
                    <span className="h-7 rounded-md border border-border-default" style={{ background: `var(--${cssName(name)})` }} />
                    <span className="type-caption truncate text-text-primary" title={name}>{name}</span>
                    <span className="type-caption font-mono text-text-faint">{colors[name]?.[theme]}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Board>
      <div className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] gap-6">
        <Board title="Type" node="3055:16774" note="Geist 13px UI with 1% tracking, Geist Mono for paths, terminals and code. Chat body 14/22 for long reading.">
          {Object.entries(tokens.type).map(([name, t]) => (
            <div key={name} className="flex items-baseline gap-4">
              <span className="type-caption w-[132px] shrink-0 text-text-muted">
                {name}
                <br />
                <span className="text-text-faint">{`${t.family === "mono" ? "Mono" : "Geist"} ${t.weight} · ${t.size}/${t.line}`}</span>
              </span>
              <span className={`${TYPE_CLASS[name] ?? "type-body"} min-w-0 truncate text-text-primary`}>{t.family === "mono" ? "~/matrix-os · fix-ci ❯ bun run test" : "Agents finished fix-ci on Main computer"}</span>
            </div>
          ))}
        </Board>
        <div className="flex flex-col gap-6">
          <Board title="Radii" node="3055:16774" note="sm 6 (chips) · md 8 (controls, rows, tabs) · lg 10 (cards, panes) · xl 14 (dialogs, popovers; composer 16) · full.">
            <div className="flex gap-3">
              {Object.entries(tokens.radius).map(([name, px]) => (
                <div key={name} className="flex flex-col items-center gap-1">
                  <span className="size-10 border border-border-strong bg-surface-sunken" style={{ borderRadius: Math.min(px, 20) }} />
                  <span className="type-caption text-text-muted">{name}</span>
                  <span className="type-caption text-text-faint">{px}</span>
                </div>
              ))}
            </div>
          </Board>
          <Board title="Elevation" node="3055:16774" note="Three steps only. Surfaces separate by hairlines first; shadows only on things that float.">
            <div className="flex gap-4">
              {(["card", "float", "dialog"] as const).map((name) => (
                <div key={name} className="flex flex-col gap-1.5">
                  <span className="h-14 w-24 rounded-lg border border-border-default bg-surface-raised" style={{ boxShadow: `var(--shadow-${name})` }} />
                  <span className="type-caption text-text-muted">Studio/{name}</span>
                </div>
              ))}
            </div>
          </Board>
        </div>
        <Board title="Sizes and motion" node="3055:16774" note="4px base. Rows 28, controls 28, tab 28, status bar 24, titlebar 36, rail 40, sidebar 260. Fast and quiet: nothing on the main path waits for an animation.">
          {Object.entries(tokens.size).map(([name, px]) => (
            <div key={name} className="flex items-center gap-3">
              <span className="type-caption w-24 text-text-muted">size/{name}</span>
              <span className="h-2 rounded-full bg-status-info" style={{ width: Math.min(px, 160) / 2 }} />
              <span className="type-caption text-text-faint">{px}px</span>
            </div>
          ))}
          {Object.entries(tokens.motion).map(([name, ms]) => (
            <div key={name} className="flex items-center gap-3">
              <span className="type-caption w-24 text-text-muted">motion/{name}</span>
              <span className="type-caption text-text-faint">{ms}</span>
            </div>
          ))}
        </Board>
      </div>
    </>
  );
}
