import type { LiveControlCommand } from "@matrix-os/contracts/live-control";
import { parseCommandLine, parseKeyChord } from "./command-lines.js";

export interface InstantContext {
  /** Names of the apps the owner can open. `open` only matches one of these. */
  apps: readonly string[];
}

const SCROLL_AMOUNTS: Record<string, number> = { "a bit": 1, "a little": 1, "a lot": 10 };

/**
 * Turns a simple request into commands with no model call, or returns null so
 * the planner handles it. It only matches a whole request: anything with more
 * to it ("scroll down until...", "open X and...") is left to the planner.
 */
export function matchInstantCommand(request: string, context: InstantContext): LiveControlCommand[] | null {
  const text = request.trim().replace(/[.!]+$/, "").replace(/^please\s+/i, "").trim();
  if (!text) return null;
  let match: RegExpExecArray | null;

  if ((match = /^scroll\s+(up|down)(?:\s+(a bit|a little|a lot|\d{1,2}))?$/i.exec(text))) {
    const amount = match[2]?.toLowerCase();
    const steps = amount === undefined ? 3 : SCROLL_AMOUNTS[amount] ?? Number(amount);
    return single(parseCommandLine(`scroll ${match[1]!.toLowerCase()} ${steps}`));
  }
  if ((match = /^press\s+(\S+)$/i.exec(text))) {
    const keys = parseKeyChord(match[1]!);
    return keys ? [{ kind: "press", keys }] : null;
  }
  // Only quoted text is typed as is; unquoted text usually describes a task.
  if (/^type\s+"/i.test(text)) {
    const command = parseCommandLine(text);
    return command?.kind === "type" && command.element === undefined ? [command] : null;
  }
  if ((match = /^open\s+(?:the\s+)?(.+?)(?:\s+app)?$/i.exec(text))) {
    const wanted = match[1]!.trim().toLowerCase();
    // "the chats app" still means Chat.
    const app = context.apps.find((name) => { const known = name.trim().toLowerCase(); return known === wanted || `${known}s` === wanted; });
    return app ? single(parseCommandLine(`open "${app.replace(/(["\\])/g, "\\$1")}"`)) : null;
  }
  return null;
}

const single = (command: LiveControlCommand | null) => (command ? [command] : null);
