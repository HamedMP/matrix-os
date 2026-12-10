import { z } from "zod/v4";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ShellContext } from "@/platform/feature";
import { failed, isTerminalTab, isThisMac, layoutOf, openTerminal, preferredComputer, showBeside, startTerminal } from "@/features/terminals/actions";
import { focusedLeaf } from "@/features/terminals/layout";

/**
 * 18.16 Quick commands (`3088:37835`): frequent commands, one shortcut away. LOCAL ONLY (backend gap,
 * studio-next-gaps.md "round 3 settings"): there is no owner store for them yet, so they live on this
 * device. Running one is real: a terminal on the chosen computer, in the project's folder, that runs
 * the command and stays open at a shell afterwards.
 */
export const MAX_QUICK_COMMANDS = 40;
export const MAX_NAME = 60;
export const MAX_RUN = 500;

const Scope = z.object({
  computer: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  projectId: z.string().min(1).max(128),
  projectName: z.string().min(1).max(120),
  cwd: z.string().min(1).max(512),
});
export type QuickScope = z.infer<typeof Scope>;

const QuickCommandSchema = z.object({
  id: z.string().regex(/^qc_[a-z0-9]{4,32}$/),
  name: z.string().trim().min(1).max(MAX_NAME),
  run: z.string().trim().min(1).max(MAX_RUN).regex(/^[^\u0000-\u0008\u000b-\u001f\u007f]*$/),
  /** "mod+shift+t" style, "" when none. */
  keys: z.string().max(40),
  scope: Scope.nullable(),
});
export type QuickCommand = z.infer<typeof QuickCommandSchema>;
export type QuickDraft = Omit<QuickCommand, "id">;

export interface QuickState {
  commands: QuickCommand[];
  showInPalette: boolean;
  newTab: boolean;
  save(draft: QuickDraft, id?: string): QuickCommand;
  remove(id: string): void;
  setFlag(key: "showInPalette" | "newTab", value: boolean): void;
}

/** Validates a draft from the editor; returns the first problem in plain words, or null. */
export function draftProblem(draft: QuickDraft, others: readonly QuickCommand[], id?: string): string | null {
  if (!draft.name.trim()) return "Give it a name.";
  if (!draft.run.trim()) return "Add the command it runs.";
  if (draft.name.trim().length > MAX_NAME) return `Names are up to ${MAX_NAME} characters.`;
  if (draft.run.trim().length > MAX_RUN) return `Commands are up to ${MAX_RUN} characters.`;
  if (/\n/.test(draft.run.trim())) return "Use one line. Join steps with && or ;.";
  if (!QuickCommandSchema.shape.run.safeParse(draft.run).success) return "Remove the control characters.";
  if (others.some((other) => other.id !== id && other.name.trim().toLowerCase() === draft.name.trim().toLowerCase())) return "Another quick command has that name.";
  if (draft.keys && others.some((other) => other.id !== id && other.keys === draft.keys)) return "Another quick command uses those keys.";
  if (!id && others.length >= MAX_QUICK_COMMANDS) return `Keep up to ${MAX_QUICK_COMMANDS} quick commands.`;
  return null;
}

const newId = () => `qc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const useQuickCommands = create<QuickState>()(persist((set, get) => ({
  commands: [],
  showInPalette: true,
  newTab: false,
  save(draft, id) {
    const command = QuickCommandSchema.parse({ ...draft, id: id ?? newId(), name: draft.name.trim(), run: draft.run.trim() });
    const commands = get().commands;
    set({ commands: id ? commands.map((existing) => (existing.id === id ? command : existing)) : [...commands, command].slice(0, MAX_QUICK_COMMANDS) });
    return command;
  },
  remove(id) { set({ commands: get().commands.filter((command) => command.id !== id) }); },
  setFlag(key, value) { set({ [key]: value } as Partial<QuickState>); },
}), {
  name: "studio-next.quick-commands",
  version: 1,
  partialize: (state) => ({ commands: state.commands, showInPalette: state.showInPalette, newTab: state.newTab }),
  // A hand-edited or older store never breaks Settings: keep only rows that still validate.
  merge: (persisted, current) => {
    const saved = (persisted ?? {}) as Partial<QuickState>;
    const commands = Array.isArray(saved.commands) ? saved.commands.flatMap((row) => { const parsed = QuickCommandSchema.safeParse(row); return parsed.success ? [parsed.data] : []; }).slice(0, MAX_QUICK_COMMANDS) : [];
    return { ...current, commands, showInPalette: saved.showInPalette !== false, newTab: saved.newTab === true };
  },
}));

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** The argv for the terminal: show the command, run it, then stay at a login shell so the output stays readable. */
export function quickArgv(run: string): string[] {
  return ["sh", "-lc", `printf '$ %s\\n' ${quote(run)}; ${run}; exec "\${SHELL:-sh}" -l`];
}

/**
 * Runs a quick command: in its project on its computer, else beside the focused terminal (same computer
 * and folder) or on the preferred computer. With "Run in a new tab" off and a terminal tab in front, it
 * opens as a pane beside the focused terminal instead of a new tab.
 */
export async function runQuickCommand(ctx: ShellContext, command: QuickCommand, newTab = useQuickCommands.getState().newTab): Promise<void> {
  const active = isTerminalTab(ctx.activeTab) ? ctx.activeTab : null;
  const layout = active ? layoutOf(active) : null;
  const near = layout ? focusedLeaf(layout).target : undefined;
  const wanted = command.scope?.computer ?? near?.computer ?? preferredComputer(ctx, null);
  // This Mac's app-private terminals can't start with a command yet: run on a Matrix computer instead.
  const computer = isThisMac(wanted) ? preferredComputer({ ...ctx, activeTab: null }, null) : wanted;
  try {
    const target = await startTerminal(
      ctx.client, computer, command.scope || computer !== wanted ? undefined : near,
      command.scope ? { id: command.scope.projectId, cwd: command.scope.cwd } : undefined,
      quickArgv(command.run), command.name.slice(0, 40),
    );
    if (!newTab && active && layout && showBeside(active.id, target, "right")) return;
    openTerminal(ctx, target);
  } catch (error: unknown) {
    failed(ctx, `Couldn't run ${command.name}`, error);
  }
}
