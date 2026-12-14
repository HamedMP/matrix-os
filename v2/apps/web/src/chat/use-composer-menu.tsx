import type { ComputerId, FolderPath, HarnessCommands, HarnessKind, WorkspaceEntry } from "@mos/contracts";
import { ComposerMenu, optionId, type ComposerMenuItem } from "@mos/ui/components/composer-menu";
import { File, Folder, MessagesSquare, Sparkles, SquareSlash } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import { useFileSearch, useHarnessCommands, type Loaded } from "./commands";
import { rank, scoreMatch, scoreNamed } from "./search";
import { detectTrigger, mentionOf, replaceTrigger, type Trigger } from "./triggers";

type Pick = { readonly item: ComposerMenuItem; readonly insert: string | null; readonly side?: true };

type Options = {
  readonly text: string;
  readonly cursor: number;
  readonly harness: HarnessKind | null;
  readonly computerId: ComputerId;
  readonly cwd: FolderPath | null;
  readonly sideChat: boolean;
  readonly onReplace: (value: string, cursor: number) => void;
  readonly onSide?: (text: string) => void;
};

const headings = { path: "Files and folders", slash: "Commands", skill: "Skills" } as const;
const empties = {
  path: "No matching files or folders.",
  slash: "No matching command.",
  skill: "No skills found. Try / to browse commands.",
} as const;

const baseName = (path: string) => path.replace(/\/$/, "").split("/").at(-1) ?? path;
const parentOf = (path: string) => path.replace(/\/$/, "").split("/").slice(0, -1).join("/");

const pathPicks = (entries: readonly WorkspaceEntry[]): Pick[] =>
  entries.map((entry) => {
    const folder = entry.kind === "directory";
    const path = folder ? `${entry.path.replace(/\/$/, "")}/` : entry.path;
    return {
      item: {
        id: `path:${entry.path}`,
        icon: folder ? <Folder /> : <File />,
        label: baseName(entry.path),
        description: parentOf(entry.path),
      },
      insert: `${mentionOf(path)} `,
    };
  });

const slashPicks = (commands: HarnessCommands | null, query: string, sideChat: boolean): Pick[] => {
  const builtIn: Pick[] = sideChat
    ? [
        {
          item: {
            id: "slash:side",
            icon: <MessagesSquare />,
            label: "/side",
            description: "Ask a side question in a side chat",
          },
          insert: null,
          side: true,
        },
        {
          item: { id: "slash:btw", icon: <MessagesSquare />, label: "/btw", description: "Same as /side" },
          insert: null,
          side: true,
        },
      ]
    : [];
  const skills = new Set(commands?.skills.map((skill) => skill.name));
  const provided: Pick[] = (commands?.commands ?? [])
    .flatMap((command) => (skills.has(command.name) ? [] : [command]))
    .map((command) => ({
      item: {
        id: `cmd:${command.name}`,
        icon: <SquareSlash />,
        label: `/${command.name}`,
        description: command.description || command.hint,
        ...(command.hint ? { meta: command.hint } : {}),
      },
      insert: `/${command.name} `,
    }));
  return rank([...builtIn, ...provided], query, (pick, needle) =>
    scoreNamed(pick.item.label.slice(1), pick.item.description ?? "", needle),
  );
};

const skillPicks = (commands: HarnessCommands | null, query: string): Pick[] =>
  rank(
    (commands?.skills ?? []).map((skill) => ({
      item: {
        id: `skill:${skill.name}`,
        icon: <Sparkles />,
        label: skill.name,
        description: skill.description,
        meta: skill.scope,
      },
      insert: `$${skill.name} `,
    })),
    query.replace(/^\$+/, ""),
    (pick, needle) =>
      scoreNamed(pick.item.label, pick.item.description ?? "", needle) ??
      scoreMatch(pick.item.meta ?? "", needle, { exact: 40, prefix: 42, includes: 44 }),
  );

const ready = <T,>(loaded: Loaded<T>) => (loaded.state === "ready" ? loaded.value : null);

export const useComposerMenu = ({ text, cursor, harness, computerId, cwd, sideChat, onReplace, onSide }: Options) => {
  const listId = useId();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const detected = detectTrigger(text, cursor);
  const trigger: Trigger | null = detected && dismissed !== `${detected.kind}:${detected.start}` ? detected : null;
  const commands = useHarnessCommands(computerId, harness, cwd, trigger?.kind === "slash" || trigger?.kind === "skill");
  const files = useFileSearch(computerId, cwd, trigger?.kind === "path" ? trigger.query : null);

  const picks: Pick[] = !trigger
    ? []
    : trigger.kind === "path"
      ? pathPicks(ready(files.current)?.entries ?? files.stale?.entries ?? [])
      : trigger.kind === "slash"
        ? slashPicks(ready(commands), trigger.query, sideChat && !!onSide)
        : skillPicks(ready(commands), trigger.query);
  const activeId = picks.some((pick) => pick.item.id === active) ? active : (picks[0]?.item.id ?? null);
  const loading = trigger?.kind === "path" ? files.current.state === "loading" : commands.state === "loading";

  const choose = (pick: Pick) => {
    if (!trigger) return;
    setActive(null);
    if (pick.side && onSide) {
      onSide(`${text.slice(0, trigger.start)}${text.slice(trigger.end)}`.trim());
      return;
    }
    if (pick.insert === null) return;
    const next = replaceTrigger(text, trigger, pick.insert);
    onReplace(next.value, next.cursor);
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!trigger || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissed(`${trigger.kind}:${trigger.start}`);
      return true;
    }
    if (picks.length === 0) return false;
    const index = picks.findIndex((pick) => pick.item.id === activeId);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(picks[(index + step + picks.length) % picks.length]?.item.id ?? null);
      return true;
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      const pick = picks[index];
      if (!pick) return false;
      event.preventDefault();
      choose(pick);
      return true;
    }
    return false;
  };

  const menu = trigger
    ? {
        listId,
        activeOptionId: activeId ? optionId(listId, activeId) : null,
        node: (
          <ComposerMenu
            id={listId}
            heading={headings[trigger.kind]}
            items={picks.map((pick) => pick.item)}
            activeId={activeId}
            loading={loading}
            empty={
              trigger.kind !== "path" && commands.state === "failed"
                ? "Could not read this harness's commands."
                : empties[trigger.kind]
            }
            onActive={setActive}
            onPick={(id) => {
              const pick = picks.find((candidate) => candidate.item.id === id);
              if (pick) choose(pick);
            }}
          />
        ),
      }
    : null;

  return { menu, onKey };
};
