/** nav.tabs, nav.segmented and nav.spaces. Real tab, radio and button controls with 44 px targets. */
import type { CSSProperties, KeyboardEvent } from "react";
import { navSegmentedManifest, navSpacesManifest, navTabsManifest } from "../manifests/navigation.js";
import { defineBlock } from "../manifest.js";
import { rowsOf } from "../format.js";
import { useStartingAt } from "../hooks.js";
import { colorFor, text } from "../values.js";

export interface Option {
  value: string;
  label: string;
}

/** Arrow keys, Home and End move the choice and the focus, as in a tab list or radio group. */
export function moveWithKeys(event: KeyboardEvent<HTMLButtonElement>, options: Option[], index: number, choose: (value: string) => void) {
  const last = options.length - 1;
  const targets: Record<string, number> = { ArrowRight: index === last ? 0 : index + 1, ArrowDown: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, ArrowUp: index === 0 ? last : index - 1, Home: 0, End: last };
  const target = targets[event.key];
  if (target === undefined) return;
  event.preventDefault();
  choose(options[target]!.value);
  const sibling = event.currentTarget.parentElement?.children[target];
  if (sibling instanceof HTMLElement) sibling.focus();
}

export function useChoice(options: Option[], selected: string | undefined, emit: (event: string, payload: unknown) => void): [string | undefined, (value: string) => void] {
  const initial = options.some((option) => option.value === selected) ? selected : options[0]?.value;
  const [value, setValue] = useStartingAt(initial, initial);
  return [
    value,
    (next) => {
      if (next === value) return;
      setValue(next);
      emit("change", { value: next });
    },
  ];
}

const plain: CSSProperties = { minHeight: 44, padding: "0 calc(var(--space) * 1.75)", background: "transparent", border: 0, font: "inherit", fontSize: 14, cursor: "pointer", whiteSpace: "nowrap" };

export const navTabs = defineBlock({
  manifest: navTabsManifest,
  Component: ({ props, emit }) => {
    const [value, choose] = useChoice(props.options, props.selected, emit);
    return (
      <div role="tablist" aria-label={props.label} style={{ display: "flex", overflowX: "auto", borderBottom: "1px solid var(--ln)" }}>
        {props.options.map((option, index) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => choose(option.value)}
              onKeyDown={(event) => moveWithKeys(event, props.options, index, choose)}
              style={{ ...plain, color: active ? "var(--tx)" : "var(--mu)", boxShadow: active ? "inset 0 -2px 0 var(--tx)" : "none" }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    );
  },
});

export const navSegmented = defineBlock({
  manifest: navSegmentedManifest,
  Component: ({ props, emit }) => {
    const [value, choose] = useChoice(props.options, props.selected, emit);
    return (
      <div role="radiogroup" aria-label={props.label} style={{ display: "inline-flex", gap: 2, padding: 3, borderRadius: "var(--r2)", background: "var(--s2)", maxWidth: "100%", overflowX: "auto" }}>
        {props.options.map((option, index) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              onClick={() => choose(option.value)}
              onKeyDown={(event) => moveWithKeys(event, props.options, index, choose)}
              style={{ ...plain, borderRadius: "var(--r1)", color: active ? "var(--tx)" : "var(--mu)", background: active ? "var(--s3)" : "transparent" }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    );
  },
});

const TOKEN = /^c[1-6]$/;

export const navSpaces = defineBlock({
  manifest: navSpacesManifest,
  Component: ({ node, props, data, emit }) => {
    const current = typeof data.current === "string" ? data.current : null;
    const spaces = rowsOf(data.spaces, 24).map((row) => ({ id: text(row.id, 80), name: text(row.name, 40), color: text(row.color, 4) })).filter((space) => space.id && space.name);
    return (
      <nav aria-label={props.label} style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto" }}>
        {spaces.map((space) => {
          const active = space.id === current;
          return (
            <button
              key={space.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => emit("open", { id: space.id })}
              style={{ ...plain, display: "inline-flex", alignItems: "center", gap: 8, borderRadius: 22, border: "1px solid var(--ln2)", background: active ? "var(--tx)" : "transparent", color: active ? "var(--bg)" : "var(--tx)" }}
            >
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: TOKEN.test(space.color) ? `var(--${space.color})` : colorFor(space.name) }} />
              {space.name}
            </button>
          );
        })}
        {node.actions?.add ? (
          <button type="button" aria-label="Add a space" onClick={() => emit("add", {})} style={{ ...plain, minWidth: 44, padding: 0, color: "var(--mu)", fontSize: 20 }}>+</button>
        ) : null}
      </nav>
    );
  },
});
