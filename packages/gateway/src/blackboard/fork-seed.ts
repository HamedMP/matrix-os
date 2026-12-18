/**
 * Where a fork starts (spec 2797 → Owner-made blocks: "Forking a built-in
 * generates an owner-made block whose source starts from the built-in's").
 *
 * A built-in's component is host code that imports the blocks package; an
 * owner-made block is one sandboxed JSX module with React only. So a fork
 * starts from the built-in's manifest, translated to `block.json` (props and
 * events as JSON Schema, binds as data shapes), and a standalone source seeded
 * from that manifest: it draws each bound value with the theme's variables,
 * the built-in's empty text and label, and the same events. The owner then
 * changes it at rungs 1 to 3.
 *
 * Only data-drawing blocks fork: a layout that holds other blocks cannot,
 * because an owner-made block draws no children.
 */
import { z } from "zod/v4";
import type { BlockManifest } from "@matrix-os/blocks/manifests";
import {
  describeShape,
  isHostOwnedType,
  OWNER_BLOCK_LIMITS,
  OwnerBlockManifestSchema,
  type OwnerBlockManifest,
} from "@matrix-os/contracts/blackboard";

const SCHEMA_BYTES = 8 * 1024;
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const OPEN_OBJECT = Object.freeze({ type: "object" });

function clip(text: string, max: number, fallback: string): string {
  const trimmed = text.trim();
  return (trimmed.length > 0 ? trimmed : fallback).slice(0, max);
}

/** A built-in's zod schema as a small JSON Schema; an open object when it cannot be written down. */
function jsonSchema(schema: unknown): Record<string, unknown> {
  try {
    const { $schema: _drop, ...rest } = z.toJSONSchema(schema as z.ZodType, { unrepresentable: "any", io: "input" }) as Record<string, unknown>;
    return JSON.stringify(rest).length <= SCHEMA_BYTES ? rest : { ...OPEN_OBJECT };
  } catch (error) {
    if (error instanceof Error) return { ...OPEN_OBJECT };
    throw error;
  }
}

/** Why a built-in cannot be forked, or null when it can. */
export function unforkable(manifest: BlockManifest<unknown> | undefined): string | null {
  if (!manifest) return "unknown";
  if (isHostOwnedType(manifest.type)) return "host";
  if ((manifest.children?.max ?? 0) > 0) return "children";
  return null;
}

/** The fork's `block.json`, before the owner or the kernel changes it. */
export function seedManifest(builtIn: BlockManifest<unknown>, type: string): OwnerBlockManifest {
  const binds = Object.fromEntries(Object.entries(builtIn.binds)
    .filter(([key]) => KEY.test(key))
    .slice(0, OWNER_BLOCK_LIMITS.maxBinds)
    .map(([key, shape]) => {
      const text = describeShape(shape);
      return [key, text.length <= 200 ? text : "any"];
    }));
  const events = Object.fromEntries(Object.entries(builtIn.events)
    .filter(([key]) => KEY.test(key))
    .slice(0, OWNER_BLOCK_LIMITS.maxEvents)
    .map(([key, schema]) => [key, jsonSchema(schema)]));
  const lines = (items: string[]) => items.map((item) => clip(item, 120, "")).filter(Boolean).slice(0, 4);
  return OwnerBlockManifestSchema.parse({
    type,
    version: 1,
    category: builtIn.category,
    summary: clip(builtIn.summary, 160, "A forked block"),
    props: jsonSchema(builtIn.props),
    binds,
    events,
    size: {
      minSpan: Math.min(12, Math.max(1, builtIn.size.minSpan)),
      idealSpan: Math.min(12, Math.max(1, builtIn.size.idealSpan)),
      minHeight: Math.min(2000, Math.max(0, builtIn.size.minHeight)),
    },
    use: lines(builtIn.use),
    avoid: lines(builtIn.avoid),
    empty: clip(builtIn.empty, 120, "Nothing yet"),
    a11y: { role: clip(builtIn.a11y.role, 40, "group"), label: clip(builtIn.a11y.label, 80, "Block") },
    scopes: [],
    capabilities: [],
    forkedFrom: { type: builtIn.type, version: builtIn.version },
  });
}

/** The fork's first `Block.jsx`: a standalone module seeded from the built-in's manifest. */
export function seedSource(builtIn: BlockManifest<unknown>, manifest: OwnerBlockManifest): string {
  const constants = [
    `const EMPTY = ${JSON.stringify(manifest.empty)};`,
    `const LABEL = ${JSON.stringify(manifest.a11y.label)};`,
    `const EVENTS = ${JSON.stringify(Object.keys(manifest.events))};`,
  ].join("\n");
  return `// Fork of the built-in "${builtIn.type}" block, version ${builtIn.version}.
// Matrix seeded this module from the built-in's manifest: change anything.
// Colours, radii and spacing come from the theme's CSS variables.
${constants}

const muted = { color: "var(--mu)", fontSize: 13, margin: 0 };
const box = { background: "var(--s1)", border: "1px solid var(--ln)", borderRadius: "var(--r3)", padding: "calc(var(--space, 8px) * 2)", color: "var(--tx)", boxSizing: "border-box" };

function text(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function isEmpty(value) {
  return value === null || value === undefined || (Array.isArray(value) && value.length === 0);
}

function Rows({ rows, columns, onSelect }) {
  const fields = (columns && columns.length ? columns.map((column) => column.field || column) : Object.keys(rows[0] || {})).slice(0, 8);
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
      <thead>
        <tr>{fields.map((field) => <th key={field} style={{ ...muted, textAlign: "start", padding: "4px 8px" }}>{field}</th>)}</tr>
      </thead>
      <tbody>
        {rows.slice(0, 200).map((row, index) => (
          <tr key={row.id ?? index} onClick={onSelect ? () => onSelect(row) : undefined} style={{ borderTop: "1px solid var(--ln)", cursor: onSelect ? "pointer" : "default" }}>
            {fields.map((field) => <td key={field} style={{ padding: "6px 8px" }}>{text(row[field])}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Value({ value, columns, onSelect }) {
  if (Array.isArray(value)) return <Rows rows={value.filter((row) => row && typeof row === "object")} columns={columns} onSelect={onSelect} />;
  if (value && typeof value === "object") {
    return <dl style={{ margin: 0 }}>{Object.entries(value).slice(0, 12).map(([key, item]) => <div key={key}><dt style={muted}>{key}</dt><dd style={{ margin: 0 }}>{text(item)}</dd></div>)}</dl>;
  }
  return <p style={{ fontSize: 32, fontWeight: 300, margin: 0 }}>{text(value)}</p>;
}

export default function Block({ props, data, emit }) {
  const values = Object.entries(data || {}).filter(([, value]) => !isEmpty(value));
  const heading = (props && (props.label || props.title)) || "";
  const select = EVENTS.length > 0 ? (row) => emit(EVENTS[0], { row }) : undefined;
  return (
    <section aria-label={heading || LABEL} style={box}>
      {heading ? <h3 style={{ ...muted, marginBottom: 8 }}>{heading}</h3> : null}
      {values.length === 0 ? <p style={muted}>{EMPTY}</p> : values.map(([key, value]) => <Value key={key} value={value} columns={props && props.columns} onSelect={select} />)}
    </section>
  );
}
`;
}
