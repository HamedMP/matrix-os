/** app.shelf and app.grid: many apps as icons. Icons load only for slugs the gateway accepts. */
import type { CSSProperties } from "react";
import { SLUG } from "../manifests/app.js";
import { appGridManifest, appShelfManifest } from "../manifests/navigation.js";
import { defineBlock } from "../manifest.js";
import { rowsOf } from "../format.js";
import { surface } from "../styles.js";
import { text } from "../values.js";
import { AppIcon, type AppIconStyle } from "./AppIcon.js";

const MAX_APPS = 60;

interface AppEntry {
  slug: string;
  name: string;
}

function appsOf(value: unknown): AppEntry[] {
  const seen = new Set<string>();
  return rowsOf(value, MAX_APPS).flatMap((row) => {
    const slug = text(row.slug, 80);
    if (!slug || seen.has(slug)) return [];
    seen.add(slug);
    return [{ slug, name: text(row.name, 40) || slug }];
  });
}

const tileButton: CSSProperties = { display: "grid", justifyItems: "center", gap: 6, minWidth: 44, minHeight: 44, padding: 4, background: "transparent", border: 0, borderRadius: "var(--r2)", color: "var(--tx)", font: "inherit", fontSize: 12 };

function AppButton({ app, size, named, icons, onOpen }: { app: AppEntry; size: number; named: boolean; icons: AppIconStyle | "none"; onOpen: (slug: string) => void }) {
  const safe = SLUG.test(app.slug);
  return (
    <button type="button" aria-label={`Open ${app.name}`} disabled={!safe} onClick={() => onOpen(app.slug)} style={{ ...tileButton, cursor: safe ? "pointer" : "default" }}>
      {icons === "none" ? null : <AppIcon slug={app.slug} name={app.name} size={size} variant={icons} />}
      {named || icons === "none" ? <span>{app.name}</span> : null}
    </button>
  );
}

function AddButton({ size, named, onAdd }: { size: number; named: boolean; onAdd: () => void }) {
  return (
    <button type="button" aria-label="Add an app" onClick={onAdd} style={{ ...tileButton, cursor: "pointer", color: "var(--mu)" }}>
      <span aria-hidden style={{ width: size, height: size, borderRadius: "var(--r2)", border: "1px dashed var(--ln2)", display: "grid", placeItems: "center", fontSize: size / 2.5, boxSizing: "border-box" }}>+</span>
      {named ? <span>Build</span> : null}
    </button>
  );
}

export const appShelf = defineBlock({
  manifest: appShelfManifest,
  Component: ({ node, props, data, emit }) => (
    <ul aria-label={props.label || "Apps"} style={{ ...surface, listStyle: "none", margin: 0, padding: "calc(var(--space) * 0.75)", display: "flex", alignItems: "center", gap: 4, overflowX: "auto", borderRadius: "var(--r4)" }}>
      {appsOf(data.apps).map((app) => (
        <li key={app.slug}>
          <AppButton app={app} size={44} named={false} icons={props.icons} onOpen={(slug) => emit("open", { slug })} />
        </li>
      ))}
      {node.actions?.add ? (
        <li style={{ borderInlineStart: "1px solid var(--ln)", paddingInlineStart: 4 }}>
          <AddButton size={44} named={false} onAdd={() => emit("add", {})} />
        </li>
      ) : null}
    </ul>
  ),
});

export const appGrid = defineBlock({
  manifest: appGridManifest,
  Component: ({ node, props, data, emit }) => (
    <ul aria-label={props.label || "Apps"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(76px, 1fr))", gap: "calc(var(--space) * 1.5)" }}>
      {appsOf(data.apps).map((app) => (
        <li key={app.slug} style={{ display: "grid" }}>
          <AppButton app={app} size={56} named icons={props.icons} onOpen={(slug) => emit("open", { slug })} />
        </li>
      ))}
      {node.actions?.add ? (
        <li style={{ display: "grid" }}>
          <AddButton size={56} named onAdd={() => emit("add", {})} />
        </li>
      ) : null}
    </ul>
  ),
});
