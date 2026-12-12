import { z } from "zod/v4";
import { StudioComputerIdSchema } from "#studio/computer-id";

// Same ids as `TerminalRefSchema` in `@matrix-os/contracts` (kept local so this subpath stays small).
const TerminalRefSchema = z.strictObject({
  workspaceId: z.string().regex(/^tws_[0-9a-f]{32}$/),
  tabId: z.string().regex(/^tt_[0-9a-f]{32}$/),
});

export const STUDIO_BUILTIN_PATHS = ["__terminal__", "__file-browser__", "__chat__", "__preview-window__"] as const;
export type StudioBuiltinPath = (typeof STUDIO_BUILTIN_PATHS)[number];

const SafeId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const AppPath = z.string().min(1).max(256).refine((p) => !p.includes("..") && !p.startsWith("/") && !p.startsWith("__"), "Invalid app path");

export const StudioTabRefSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("terminal"), computerId: StudioComputerIdSchema, terminal: TerminalRefSchema }),
  z.strictObject({ kind: z.literal("chat"), computerId: StudioComputerIdSchema, chatId: SafeId }),
  z.strictObject({ kind: z.literal("app"), computerId: StudioComputerIdSchema, path: AppPath }),
  z.strictObject({ kind: z.literal("computer"), computerId: StudioComputerIdSchema }),
  z.strictObject({ kind: z.literal("project"), computerId: StudioComputerIdSchema, projectId: SafeId }),
  z.strictObject({ kind: z.literal("builtin"), computerId: StudioComputerIdSchema, path: z.enum(STUDIO_BUILTIN_PATHS), instance: SafeId.optional() }),
]);
export type StudioTabRef = z.infer<typeof StudioTabRefSchema>;
export type StudioTabKind = StudioTabRef["kind"];

/** One stable key per surface instance, so opening a row focuses its existing tab (R10). */
export function studioTabKey(ref: StudioTabRef): string {
  switch (ref.kind) {
    case "terminal": return `terminal|${ref.computerId}|${ref.terminal.workspaceId}|${ref.terminal.tabId}`;
    case "chat": return `chat|${ref.computerId}|${ref.chatId}`;
    case "app": return `app|${ref.computerId}|${ref.path}`;
    case "computer": return `computer|${ref.computerId}`;
    case "project": return `project|${ref.computerId}|${ref.projectId}`;
    case "builtin": return `builtin|${ref.computerId}|${ref.path}|${ref.instance ?? ""}`;
    default: {
      const never: never = ref;
      return never;
    }
  }
}
