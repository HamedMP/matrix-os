import { Field } from "@base-ui/react/field";
import { Input } from "@base-ui/react/input";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { useColumn, type BrowserChoice, type BrowserFolder, type FolderSource } from "./column-browser-data";
import { columnRowForKey, columnShortcut } from "./column-browser-keys";
import { folderTrail, parentFolder, typedFolder } from "./column-browser-path";
import { ColumnBrowserPopup } from "./column-browser-popup";

export type { BrowserFolder, BrowserPage, BrowserResult, FolderSource } from "./column-browser-data";
export { cleanFolderPath, folderBasename, joinFolderPath } from "./column-browser-path";

type Props = {
  readonly label: string;
  readonly hideLabel?: boolean;
  readonly value: string;
  readonly onValueChange: (path: string) => void;
  readonly onChoose: (path: string) => void;
  readonly source: FolderSource;
  readonly disabled?: boolean;
};

type Navigation = { readonly paths: readonly string[]; readonly active: number };

export const ColumnBrowser = ({
  label,
  hideLabel,
  value,
  onValueChange,
  onChoose,
  source,
  disabled = false,
}: Props) => {
  const input = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusColumn = useRef<number | null>(null);
  const typeahead = useRef({ text: "", time: 0 });
  const popupId = useId();
  const [open, setOpen] = useState(false);
  const [present, setPresent] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [navigation, setNavigation] = useState<Navigation | null>(null);
  const [editor, setEditor] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const typed = typedFolder(value);
  const trail = navigation?.paths ?? folderTrail(typed.path).slice(-2);
  const active = navigation?.active ?? trail.length - 1;
  const start = Math.max(0, Math.min(active - 1, trail.length - 3));
  const visible = present && !disabled ? trail.slice(start, start + 3) : [];
  const first = useColumn(source, visible[0], hidden, refresh);
  const second = useColumn(source, visible[1], hidden, refresh);
  const third = useColumn(source, visible[2], hidden, refresh);
  const columns = [first, second, third];
  const base = columns[active - start]?.result;
  const exact =
    navigation === null && typed.prefix && base?.ok
      ? base.value.entries.find((folder) => folder.name === typed.prefix)?.path
      : undefined;
  const completion = useColumn(source, exact, hidden, refresh);
  const paths = exact ? [...trail, exact] : trail;
  const choices: readonly BrowserChoice[] = (exact ? [...visible, exact] : visible).map((path, index) => {
    const column = index < visible.length ? columns[index] : completion;
    const page = column?.result?.ok ? column.result.value : undefined;
    const prefix = navigation === null && start + index === active ? typed.prefix.toLowerCase() : "";
    const folders = (page?.entries ?? []).filter((folder) => folder.name.toLowerCase().startsWith(prefix));
    const selected = paths[start + index + 1] ?? (prefix ? folders[0]?.path : undefined);
    const match = folders.find((folder) => folder.path === selected)?.path;
    const choice = (navigation && selected) || match || (prefix ? undefined : page?.folder);
    return { path, column, prefix, folders, selected, choice };
  });
  const current = choices[active - start];
  const chosenPath = current?.choice;
  const up = current ? parentFolder(current.path) : null;
  const currentPath = current?.path;
  const canCreate = current?.column?.result?.ok === true && !creating;

  useLayoutEffect(() => {
    const target = focusColumn.current;
    if (target === null || !open) return;
    panel.current?.querySelectorAll<HTMLElement>("[role=listbox]")[target - start]?.focus();
    focusColumn.current = null;
  });

  const changeOpen = (next: boolean) => {
    if (!next && creating) return;
    setOpen(next);
    if (next) setPresent(true);
  };

  const close = () => {
    changeOpen(false);
    input.current?.focus();
  };

  const choose = (path: string) => {
    if (creating) return;
    onChoose(path);
    close();
  };

  const activate = (index: number, next: readonly string[] = paths) => {
    focusColumn.current = index;
    setNavigation({ paths: next, active: index });
  };

  const goUp = () => {
    if (!up) return;
    const next = folderTrail(up);
    activate(next.length - 1, next);
  };

  const select = (index: number, target: BrowserFolder) => activate(index, [...paths.slice(0, index + 1), target.path]);

  const openNewFolder = () => {
    if (!currentPath || !canCreate) return;
    setDraft("");
    setProblem(null);
    setEditor(currentPath);
  };

  const create = async () => {
    if (editor === null || creating || !draft.trim()) return;
    setProblem(null);
    setCreating(true);
    const made = await source.create(editor, draft.trim());
    setCreating(false);
    if (!made.ok) {
      setProblem(made.error);
      return;
    }
    if (made.value.name.startsWith(".")) setHidden(true);
    setEditor(null);
    setRefresh((version) => version + 1);
    const index = paths.indexOf(editor);
    const next =
      index < 0 ? [...folderTrail(editor), made.value.path] : [...paths.slice(0, index + 1), made.value.path];
    activate(next.length - 1, next);
  };

  const onShortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || !open) return true;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (editor !== null && !creating) {
        setEditor(null);
        activate(active);
      } else if (!creating) close();
      return true;
    }
    if (columnShortcut(event, "Period") || columnShortcut(event, "KeyN")) {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Period") setHidden((show) => !show);
      else openNewFolder();
      return true;
    }
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key === "ArrowUp") {
      event.preventDefault();
      goUp();
      return true;
    }
    return event.metaKey || event.ctrlKey || event.altKey;
  };

  const onColumnKey = (event: KeyboardEvent<HTMLDivElement>, index: number, choice: (typeof choices)[number]) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowLeft") {
      if (index > 0) activate(index - 1);
    } else if (event.key === "ArrowRight") {
      const firstFolder = choice.folders[0];
      if (paths[index + 1]) activate(index + 1);
      else if (firstFolder) activate(index + 1, [...paths.slice(0, index + 1), firstFolder.path]);
    } else if (event.key === "Enter") {
      if (choice.choice) choose(choice.choice);
    } else {
      const next = columnRowForKey(event.key, choice, typeahead.current, performance.now());
      if (next === null) return;
      typeahead.current = next.typeahead;
      if (next.folder) select(index, next.folder);
    }
    event.preventDefault();
  };

  return (
    <Popover.Root
      open={open && !disabled}
      onOpenChangeComplete={(next) => {
        if (next) return;
        focusColumn.current = null;
        setPresent(false);
        setNavigation(null);
        setEditor(null);
        typeahead.current = { time: 0, text: "" };
      }}
      onOpenChange={(next, details) => {
        if (
          details.reason === "escape-key" ||
          (details.reason === "outside-press" &&
            details.event.target instanceof Node &&
            anchor.current?.contains(details.event.target))
        )
          return;
        changeOpen(next);
      }}
    >
      <Field.Root className="flex min-w-0 flex-col gap-1.5">
        <Field.Label className={hideLabel ? "sr-only" : "text-small font-medium text-foreground"}>{label}</Field.Label>
        <div ref={anchor} className="relative flex items-center">
          <Input
            ref={input}
            value={value}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            maxLength={4096}
            placeholder="~"
            aria-haspopup="dialog"
            aria-controls={open ? popupId : undefined}
            aria-expanded={open && !disabled}
            onValueChange={(next) => {
              setNavigation(null);
              changeOpen(true);
              onValueChange(next);
            }}
            onKeyDown={(event) => {
              if (onShortcut(event)) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusColumn.current = active;
                if (open) panel.current?.querySelectorAll<HTMLElement>("[role=listbox]")[active - start]?.focus();
                else changeOpen(true);
              }
              if (event.key === "Enter" && open) {
                event.preventDefault();
                if (chosenPath) choose(chosenPath);
              }
            }}
            className="h-9 w-full min-w-0 rounded-md border border-input bg-card pr-9 pl-3 text-body text-foreground outline-none placeholder:text-faint-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
          <Popover.Trigger
            disabled={disabled}
            aria-label="Browse folders"
            title="Browse folders · ↓"
            className="absolute right-1 grid size-control place-items-center rounded-sm text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onKeyDown={onShortcut}
          >
            <ChevronDown className="size-4" aria-hidden="true" />
          </Popover.Trigger>
        </div>
      </Field.Root>
      <ColumnBrowserPopup
        anchor={anchor}
        panel={panel}
        popupId={popupId}
        choices={choices}
        start={start}
        active={active}
        chosenPath={chosenPath}
        canGoUp={up !== null}
        canCreate={canCreate}
        creating={creating}
        hidden={hidden}
        editor={
          editor === null
            ? undefined
            : {
                path: editor,
                draft,
                problem,
                onChange: (next) => {
                  setDraft(next);
                  setProblem(null);
                },
                create: () => void create(),
              }
        }
        onShortcut={onShortcut}
        onColumnKey={onColumnKey}
        onFocus={(index) => {
          if (index !== active) setNavigation({ paths, active: index });
        }}
        select={select}
        choose={choose}
        onUp={goUp}
        openNewFolder={openNewFolder}
        onToggleHidden={() => setHidden((show) => !show)}
        onClose={close}
      />
    </Popover.Root>
  );
};
