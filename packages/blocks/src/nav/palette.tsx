/**
 * command.palette: a combobox over bound items, grouped, with asking Matrix
 * as the last option. The block only reports the pick or the question; the
 * view's actions decide what happens.
 */
import { useId, useState, type KeyboardEvent } from "react";
import { commandPaletteManifest } from "../manifests/navigation.js";
import { defineBlock } from "../manifest.js";
import { rowKey, rowsOf } from "../format.js";
import { label, surface } from "../styles.js";
import { text } from "../values.js";

const MAX_ITEMS = 500;

interface Choice {
  key: string;
  group: string;
  title: string;
  meta: string;
  row?: Record<string, unknown>;
}

function choicesFor(value: unknown, query: string, max: number): Choice[] {
  const needle = query.trim().toLowerCase();
  const groups = new Map<string, Choice[]>();
  let count = 0;
  rowsOf(value, MAX_ITEMS).forEach((row, index) => {
    const title = text(row.title, 80);
    if (!title || count >= max || (needle && !title.toLowerCase().includes(needle))) return;
    const group = text(row.group, 24);
    const list = groups.get(group) ?? [];
    list.push({ key: rowKey(row, index), group, title, meta: text(row.meta, 24), row });
    groups.set(group, list);
    count += 1;
  });
  const choices = [...groups.values()].flat();
  const question = query.trim().slice(0, 500);
  if (question) choices.push({ key: "ask", group: "ask matrix", title: `Ask Matrix: ${question}`, meta: "" });
  return choices;
}

export const commandPalette = defineBlock({
  manifest: commandPaletteManifest,
  Component: ({ props, data, emit }) => {
    const id = useId();
    const [search, setSearch] = useState({ query: "", active: 0 });
    const choices = choicesFor(data.items, search.query, props.max);
    const active = Math.min(search.active, Math.max(choices.length - 1, 0));
    const optionId = (index: number) => `${id}-option-${index}`;
    const choose = (choice: Choice | undefined) => {
      if (!choice) return;
      if (choice.row) emit("pick", { row: choice.row });
      else emit("ask", { text: search.query.trim().slice(0, 500) });
    };
    const keys = (event: KeyboardEvent<HTMLInputElement>) => {
      const moves: Record<string, number> = { ArrowDown: Math.min(active + 1, choices.length - 1), ArrowUp: Math.max(active - 1, 0) };
      if (event.key in moves) {
        event.preventDefault();
        setSearch({ ...search, active: moves[event.key]! });
      } else if (event.key === "Enter") {
        event.preventDefault();
        choose(choices[active]);
      }
    };
    const groups = [...new Set(choices.map((choice) => choice.group))];
    return (
      <div style={{ ...surface, padding: 0, display: "grid" }}>
        <input
          type="text"
          role="combobox"
          aria-label={props.label}
          aria-expanded={choices.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={choices.length > 0 ? optionId(active) : undefined}
          placeholder={props.placeholder ?? props.label}
          maxLength={500}
          onChange={(event) => setSearch({ query: event.target.value, active: 0 })}
          onKeyDown={keys}
          style={{ minHeight: 52, padding: "0 calc(var(--space) * 2)", background: "transparent", border: 0, borderBottom: "1px solid var(--ln)", color: "var(--tx)", font: "inherit", fontSize: 16 }}
        />
        <div id={`${id}-list`} role="listbox" aria-label={props.label} style={{ display: "grid", gap: 2, padding: "var(--space)" }}>
          {groups.map((group) => (
            <div key={group} role="group" aria-label={group || "Results"} style={{ display: "grid", gap: 2 }}>
              {group ? <span aria-hidden style={{ ...label, fontSize: 11, padding: "6px calc(var(--space) * 1.5) 2px" }}>{group}</span> : null}
              {choices.map((choice, index) => {
                if (choice.group !== group) return null;
                return (
                  <div
                    key={choice.key}
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === active}
                    tabIndex={-1}
                    onClick={() => choose(choice)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") choose(choice);
                    }}
                    style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space)", minHeight: 44, padding: "0 calc(var(--space) * 1.5)", borderRadius: "var(--r2)", background: index === active ? "var(--s3)" : "transparent", cursor: "pointer", fontSize: 14 }}
                  >
                    <span>{choice.title}</span>
                    {choice.meta ? <span style={{ ...label, fontSize: 12 }}>{choice.meta}</span> : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    );
  },
});
