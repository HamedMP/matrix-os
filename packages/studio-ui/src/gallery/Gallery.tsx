import { Moon, Sun } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { IconButton } from "../components/button";
import { Toast } from "../components/feedback";
import { PageTabs } from "../components/form";
import { ChatPartsBoards } from "./ChatPartsBoards";
import { Composites } from "./Composites";
import { Foundations } from "./Foundations";
import { Primitives } from "./Primitives";

type Section = "foundations" | "primitives" | "composites";
type Theme = "light" | "dark";

function initial<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const value = new URLSearchParams(location.search).get(name);
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * The living reference for @matrix-os/studio-ui: every component from Figma 03 Component library
 * (3030:3) and 02 Foundations (3055:16774), interactive, in Light and Dark.
 * URL: ?theme=light|dark&section=foundations|primitives|composites|all
 */
export function Gallery() {
  const [theme, setTheme] = useState<Theme>(() => initial("theme", ["light", "dark"] as const, "light"));
  const [section, setSection] = useState<Section | "all">(() => initial("section", ["foundations", "primitives", "composites", "all"] as const, "all"));
  const [notes, setNotes] = useState<Array<{ id: number; text: string }>>([]);
  const nextId = useRef(1);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const notify = useCallback((text: string) => {
    const id = nextId.current++;
    setNotes((list) => [...list.slice(-2), { id, text }]);
    window.setTimeout(() => setNotes((list) => list.filter((note) => note.id !== id)), 2400);
  }, []);

  const show = (name: Section) => section === "all" || section === name;
  return (
    <div className="h-full overflow-auto bg-surface-chrome text-text-primary">
      <header className="sticky top-0 z-10 flex items-center gap-6 border-b border-border-default bg-surface-chrome/95 px-8 py-3 backdrop-blur">
        <div className="flex flex-col">
          <span className="type-title">Studio design system</span>
          <span className="type-small text-text-muted">@matrix-os/studio-ui · Figma 02 Foundations and 03 Component library</span>
        </div>
        <PageTabs
          label="Sections"
          value={section}
          onChange={(next) => setSection(next as typeof section)}
          tabs={[
            { value: "all", label: "All" },
            { value: "foundations", label: "Foundations" },
            { value: "primitives", label: "Primitives" },
            { value: "composites", label: "Composites" },
          ]}
        />
        <span className="flex-1" />
        <IconButton size="md" icon={theme === "light" ? Moon : Sun} label={theme === "light" ? "Dark appearance" : "Light appearance"} onClick={() => setTheme(theme === "light" ? "dark" : "light")} />
      </header>
      <main className="flex flex-col gap-6 p-8">
        {show("foundations") ? <Foundations theme={theme} /> : null}
        {show("primitives") ? <Primitives notify={notify} /> : null}
        {show("composites") ? <Composites notify={notify} /> : null}
        {show("composites") ? <ChatPartsBoards notify={notify} /> : null}
      </main>
      <div aria-live="polite" className="fixed top-16 right-6 z-[70] flex flex-col gap-2">
        {notes.map((note) => (
          <Toast key={note.id} kind="done" title={note.text} onDismiss={() => setNotes((list) => list.filter((item) => item.id !== note.id))} />
        ))}
      </div>
    </div>
  );
}

export default Gallery;
