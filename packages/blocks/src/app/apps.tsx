/** app.shelf, app.grid and app.folder: many apps as icons. Icons load only for slugs the gateway accepts. */
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { SLUG } from "../manifests/app.js";
import { appFolderManifest, appGridManifest, appShelfManifest } from "../manifests/navigation.js";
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

const PREVIEW_ICONS = 4;

function FolderPreview({ apps, icons }: { apps: AppEntry[]; icons: AppIconStyle }) {
  return (
    <span aria-hidden style={{ width: 56, height: 56, boxSizing: "border-box", padding: 6, borderRadius: "var(--r3)", background: "var(--s3)", border: "1px solid var(--ln)", display: "grid", gridTemplateColumns: "repeat(2, 20px)", gridAutoRows: 20, gap: 4, alignContent: "center", justifyContent: "center" }}>
      {apps.slice(0, PREVIEW_ICONS).map((app) => <AppIcon key={app.slug} slug={app.slug} name={app.name} size={20} variant={icons} />)}
    </span>
  );
}

/** A disclosure: the folder button opens and closes the apps inside; Escape closes and returns focus. */
function AppFolder({ label, icons, startOpen, apps, onOpen }: { label: string; icons: AppIconStyle; startOpen: boolean; apps: AppEntry[]; onOpen: (slug: string) => void }) {
  const [open, setOpen] = useState(startOpen);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div role="group" aria-label={label} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1)", padding: "calc(var(--space) * 1)" }}>
      <button ref={button} type="button" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={`${label}, ${apps.length} ${apps.length === 1 ? "app" : "apps"}`} onClick={() => setOpen((value) => !value)} style={{ ...tileButton, justifySelf: "start", cursor: "pointer" }}>
        <FolderPreview apps={apps} icons={icons} />
        <span>{label}</span>
      </button>
      {open ? (
        <ul id={listId} aria-label={label} onKeyDown={closeOnEscape} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(76px, 1fr))", gap: "calc(var(--space) * 1.5)" }}>
          {apps.map((app) => (
            <li key={app.slug} style={{ display: "grid" }}>
              <AppButton app={app} size={48} named icons={icons} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export const appFolder = defineBlock({
  manifest: appFolderManifest,
  Component: ({ props, data, emit }) => (
    <AppFolder label={props.label} icons={props.icons} startOpen={props.open} apps={appsOf(data.apps)} onOpen={(slug) => emit("open", { slug })} />
  ),
});
