/**
 * color, stepper, slider, date, input.area and search. Real labelled controls
 * with 44 px targets; they emit only their manifest events. A bound value is
 * where a control starts, and it starts again there when the binding changes.
 */
import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { colorManifest, dateManifest, inputAreaManifest, searchManifest, sliderManifest, stepperManifest, COLOR_TOKENS } from "../manifests/input.js";
import { defineBlock } from "../manifest.js";
import { formatValue } from "../format.js";
import { label, quiet } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { num } from "../values.js";
import { dayOf, monthStart } from "../calendar/dates.js";
import { MonthGrid } from "../calendar/MonthGrid.js";
import { control, pressable } from "./inputs.js";

/** Local state that starts again at `start` whenever `key` (the bound value) changes, without an effect. */
function useStartingAt<T>(key: unknown, start: T): [T, (next: T) => void] {
  const [state, setState] = useState({ key, value: start });
  const value = Object.is(state.key, key) ? state.value : start;
  return [value, (next) => setState({ key, value: next })];
}

export const color = defineBlock({
  manifest: colorManifest,
  Component: ({ props, emit }) => {
    const [selected, setSelected] = useStartingAt(props.selected, props.selected);
    return (
      <div role="radiogroup" aria-label={props.label} style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {COLOR_TOKENS.map((token, index) => (
          <button
            key={token}
            type="button"
            role="radio"
            aria-checked={selected === token}
            aria-label={`Colour ${index + 1}`}
            onClick={() => {
              setSelected(token);
              emit("change", { color: token });
            }}
            style={{ minWidth: 44, minHeight: 44, display: "grid", placeItems: "center", padding: 0, background: "transparent", border: 0, borderRadius: 22, cursor: "pointer" }}
          >
            <span aria-hidden style={{ width: 32, height: 32, borderRadius: 16, background: `var(--${token})`, boxShadow: selected === token ? "0 0 0 2px var(--bg), 0 0 0 4px var(--tx)" : "none" }} />
          </button>
        ))}
      </div>
    );
  },
});

export const stepper = defineBlock({
  manifest: stepperManifest,
  Component: ({ props, data, emit }) => {
    const clamp = (value: number) => Math.min(Math.max(value, props.min), props.max);
    const [value, setValue] = useStartingAt(num(data.value), clamp(num(data.value) ?? props.min));
    const change = (next: number) => {
      const bounded = clamp(Number(next.toFixed(6)));
      if (bounded === value) return;
      setValue(bounded);
      emit("change", { value: bounded });
    };
    const keys = (event: KeyboardEvent<HTMLSpanElement>) => {
      const moves: Record<string, number> = { ArrowUp: value + props.step, ArrowRight: value + props.step, ArrowDown: value - props.step, ArrowLeft: value - props.step, Home: props.min, End: props.max };
      if (!(event.key in moves)) return;
      event.preventDefault();
      change(moves[event.key]!);
    };
    const side = { ...pressable, minWidth: 44, padding: 0, background: "transparent", border: 0, color: "var(--tx)", fontSize: 18 };
    return (
      <div style={{ display: "inline-flex", alignItems: "center", border: "1px solid var(--ln2)", borderRadius: "var(--r2)" }}>
        <button type="button" aria-label={`Decrease ${props.label}`} disabled={value <= props.min} onClick={() => change(value - props.step)} style={side}>−</button>
        <span
          role="spinbutton"
          tabIndex={0}
          aria-label={props.label}
          aria-valuenow={value}
          aria-valuemin={props.min}
          aria-valuemax={props.max}
          onKeyDown={keys}
          style={{ minWidth: 32, textAlign: "center", fontVariantNumeric: "tabular-nums" }}
        >
          {value}
        </span>
        <button type="button" aria-label={`Increase ${props.label}`} disabled={value >= props.max} onClick={() => change(value + props.step)} style={side}>+</button>
      </div>
    );
  },
});

export const slider = defineBlock({
  manifest: sliderManifest,
  Component: ({ props, data, emit }) => {
    const theme = useBlockTheme();
    const id = useId();
    const [value, setValue] = useStartingAt(num(data.value), Math.min(Math.max(num(data.value) ?? props.min, props.min), props.max));
    return (
      <div style={{ display: "grid", gap: 4 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space)" }}>
          <label htmlFor={id} style={{ fontSize: 14 }}>{props.label}</label>
          <output htmlFor={id} style={{ fontSize: 14, fontVariantNumeric: "tabular-nums" }}>{formatValue(value, props.format, theme)}</output>
        </div>
        <input
          id={id}
          type="range"
          min={props.min}
          max={props.max}
          step={props.step}
          value={value}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (!Number.isFinite(next)) return;
            setValue(next);
            emit("change", { value: next });
          }}
          style={{ width: "100%", minHeight: 44, margin: 0, accentColor: "var(--tx)" }}
        />
        <div aria-hidden style={{ ...label, fontSize: 11, display: "flex", justifyContent: "space-between" }}>
          <span>{formatValue(props.min, props.format, theme)}</span>
          <span>{formatValue(props.max, props.format, theme)}</span>
        </div>
      </div>
    );
  },
});

export const date = defineBlock({
  manifest: dateManifest,
  Component: ({ props, data, emit }) => {
    const theme = useBlockTheme();
    const bound = dayOf(data.value, theme);
    // With nothing bound the picker opens on today; that is where to start, not a figure shown as data.
    const [today] = useState(() => dayOf(Date.now(), theme));
    const [view, setView] = useStartingAt<{ picked: string | null; offset: number }>(bound, { picked: bound, offset: 0 });
    const base = bound ?? today ?? "2000-01-01";
    return (
      <section aria-label={props.label} style={{ display: "grid", gap: 4 }}>
        <p style={quiet}>{props.label}</p>
        <MonthGrid
          start={monthStart(base, view.offset)}
          zone={theme}
          selected={view.picked}
          onPick={(day) => {
            setView({ ...view, picked: day });
            emit("change", { date: day });
          }}
          onMove={(months) => setView({ ...view, offset: view.offset + months })}
        />
      </section>
    );
  },
});

export const inputArea = defineBlock({
  manifest: inputAreaManifest,
  Component: ({ props, emit }) => {
    const id = useId();
    return (
      <div style={{ display: "grid", gap: 6 }}>
        <label htmlFor={id} style={quiet}>{props.label}</label>
        <textarea
          id={id}
          rows={props.lines}
          placeholder={props.placeholder}
          maxLength={4000}
          onChange={(event) => emit("change", { value: event.target.value })}
          style={{ ...control, minHeight: 96, padding: "calc(var(--space) * 1.25) calc(var(--space) * 1.75)", resize: "vertical" }}
        />
      </div>
    );
  },
});

export const search = defineBlock({
  manifest: searchManifest,
  Component: ({ props, emit }) => {
    const submit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const field = event.currentTarget.elements.namedItem("q");
      emit("submit", { value: field instanceof HTMLInputElement ? field.value.slice(0, 200) : "" });
    };
    return (
      <form role="search" onSubmit={submit} style={{ position: "relative", display: "flex", alignItems: "center" }}>
        <svg aria-hidden width={16} height={16} viewBox="0 0 16 16" style={{ position: "absolute", insetInlineStart: 16, pointerEvents: "none" }}>
          <circle cx={7} cy={7} r={5} fill="none" stroke="var(--mu)" strokeWidth={1.5} />
          <path d="M11 11l3.5 3.5" stroke="var(--mu)" strokeWidth={1.5} strokeLinecap="round" />
        </svg>
        <input
          name="q"
          type="search"
          aria-label={props.label}
          placeholder={props.placeholder ?? props.label}
          maxLength={200}
          onChange={(event) => emit("change", { value: event.target.value })}
          style={{ ...control, borderRadius: 22, paddingInlineStart: 44, background: "var(--s2)", border: 0 }}
        />
      </form>
    );
  },
});
