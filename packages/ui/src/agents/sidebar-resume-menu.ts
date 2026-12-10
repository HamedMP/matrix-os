import { Copy } from "lucide-react";
import { toast } from "sonner";
import { TerminalRefSchema, TerminalTabSchema } from "@matrix-os/contracts";
import type { AppOsInput, AppOsOutput } from "@matrix-os/contracts/app-os";
import { registerSidebarRowMenu, type RowMenuContext } from "../studio/registry/registries.js";

type ResumeInput = AppOsInput<"agents.sessions.resumeCommand">;
type ResumeResult = AppOsOutput<"agents.sessions.resumeCommand">;
type ResumeReader = (computerId: string, input: ResumeInput, signal: AbortSignal) => Promise<ResumeResult | null>;

function target(context: RowMenuContext) {
  const { computerId, id, incarnation } = context;
  if (!computerId || !incarnation || !TerminalTabSchema.shape.incarnation.safeParse(incarnation).success) return null;
  const [workspaceId, tabId, extra] = id.split(":");
  if (extra !== undefined || !TerminalRefSchema.safeParse({ workspaceId, tabId }).success) return null;
  return { computerId, input: { sessionRef: `terminal:${workspaceId}:${tabId}`, incarnation } };
}

function copyText(result: Extract<ResumeResult, { available: true }>): string {
  if (result.harness !== "claude") return result.command;
  // Claude searches by conversation and directory. Quote the owner-relative folder as one shell word.
  const path = result.cwd ? `"$HOME"/'${result.cwd.replaceAll("'", "'\\''")}'` : '"$HOME"';
  return `cd -- ${path} && ${result.command}`;
}

export function registerSidebarResumeMenu(id: string, read: ResumeReader): void {
  async function lookup(context: RowMenuContext, signal: AbortSignal) {
    const row = target(context);
    return row && await read(row.computerId, row.input, signal);
  }
  registerSidebarRowMenu({
    id, rowKinds: ["session"], group: "open", order: 60, label: "Copy resume command", icon: Copy,
    flag: "studio_v2_agents",
    when: context => Boolean(target(context)),
    resolve: async (context, signal) => Boolean((await lookup(context, signal))?.available),
    run(context) {
      const clipboard = navigator.clipboard;
      if (!clipboard) {
        toast.error("Clipboard access is unavailable.");
        return;
      }
      // A fresh lookup can reject a replaced pane or return a newer conversation from the same pane.
      const text = lookup(context, AbortSignal.timeout(10_000)).then(result => {
        if (!result?.available) throw new Error("Resume command unavailable");
        return copyText(result);
      });
      // Browser clipboard access may need the click's activation before the lookup settles.
      const write = typeof ClipboardItem === "function" && typeof clipboard.write === "function"
        ? clipboard.write([new ClipboardItem({ "text/plain": text.then(command => new Blob([command], { type: "text/plain" })) })])
        : text.then(command => clipboard.writeText(command));
      void write.then(() => toast.success("Resume command copied"), (error: unknown) => {
        console.warn("[agents] resume command copy failed:", error instanceof Error ? error.name : "unknown");
        toast.error("Couldn’t copy the resume command. Reopen the menu and try again.");
      });
    },
  });
}
