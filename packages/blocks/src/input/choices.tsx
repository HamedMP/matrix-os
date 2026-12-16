/**
 * switch, checkbox, radio and select: the Settings controls. Native labelled
 * controls (the package's inputs are native, and a portalled menu would leave
 * the theme's container), with 44 px targets. Each starts at its bound value,
 * starts again when the binding changes, and emits only `change`.
 */
import { useId } from "react";
import { checkboxManifest, radioManifest, selectManifest, switchManifest } from "../manifests/choices.js";
import { defineBlock } from "../manifest.js";
import { label as labelStyle, quiet } from "../styles.js";
import { useStartingAt } from "../hooks.js";
import { control } from "./inputs.js";
import { SwitchTrack } from "./SwitchTrack.js";

function Hint({ text }: { text: string | undefined }) {
  return text ? <span style={{ ...labelStyle, fontSize: 12 }}>{text}</span> : null;
}

function useToggle(value: unknown, emit: (event: string, payload: unknown) => void): [boolean, (next: boolean) => void] {
  const bound = value === true;
  const [on, setOn] = useStartingAt(value, bound);
  return [
    on,
    (next) => {
      setOn(next);
      emit("change", { value: next });
    },
  ];
}

export const switchBlock = defineBlock({
  manifest: switchManifest,
  Component: ({ props, data, emit }) => {
    const [on, set] = useToggle(data.value, emit);
    return (
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => set(!on)}
        style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)", minHeight: 44, width: "100%", padding: 0, border: 0, background: "transparent", color: "var(--tx)", font: "inherit", fontSize: 15, textAlign: "start", cursor: "pointer" }}
      >
        <SwitchTrack on={on} />
        <span style={{ display: "grid", minWidth: 0 }}>
          <span>{props.label}</span>
          <Hint text={props.hint} />
        </span>
      </button>
    );
  },
});

export const checkbox = defineBlock({
  manifest: checkboxManifest,
  Component: ({ props, data, emit }) => {
    const [on, set] = useToggle(data.value, emit);
    return (
      <label style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)", minHeight: 44, cursor: "pointer", fontSize: 15 }}>
        <input type="checkbox" checked={on} onChange={(event) => set(event.currentTarget.checked)} style={{ width: 20, height: 20, margin: 0, flex: "none", accentColor: "var(--tx)" }} />
        <span style={{ display: "grid", minWidth: 0 }}>
          <span>{props.label}</span>
          <Hint text={props.hint} />
        </span>
      </label>
    );
  },
});

export const radio = defineBlock({
  manifest: radioManifest,
  Component: ({ props, data, emit }) => {
    const name = useId();
    const [value, setValue] = useStartingAt(data.value, typeof data.value === "string" ? data.value : "");
    return (
      <div role="radiogroup" aria-label={props.label} style={{ display: "grid", gap: 2 }}>
        <span style={labelStyle}>{props.label}</span>
        {props.options.length === 0 ? <p style={quiet}>No options</p> : null}
        {props.options.map((option) => (
          <label key={option.value} style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)", minHeight: 44, cursor: "pointer", fontSize: 15 }}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => {
                setValue(option.value);
                emit("change", { value: option.value });
              }}
              style={{ width: 20, height: 20, margin: 0, flex: "none", accentColor: "var(--tx)" }}
            />
            {option.label}
          </label>
        ))}
      </div>
    );
  },
});

export const select = defineBlock({
  manifest: selectManifest,
  Component: ({ props, data, emit }) => {
    const id = useId();
    const bound = typeof data.value === "string" && props.options.some((option) => option.value === data.value) ? data.value : "";
    const [value, setValue] = useStartingAt(data.value, bound);
    return (
      <div style={{ display: "grid", gap: 6 }}>
        <label htmlFor={id} style={labelStyle}>{props.label}</label>
        <select
          id={id}
          value={value}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setValue(next);
            emit("change", { value: next });
          }}
          style={{ ...control, cursor: "pointer" }}
        >
          {value === "" ? <option value="" disabled>Choose</option> : null}
          {props.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>
    );
  },
});
