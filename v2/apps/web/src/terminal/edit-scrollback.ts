import type { NewTerminal, TerminalsPort } from "@mos/client";
import { maxHistoryBytes, type SessionId } from "@mos/contracts";
import { dismissToast, toast } from "@mos/ui/lib/toast";
import type { Terminal } from "@xterm/xterm";

export const editScrollback = (
  term: Terminal,
  terminals: TerminalsPort,
  session: () => SessionId | null,
  open: (editor: NonNullable<NewTerminal["editor"]>) => void,
) => {
  const element = term.element;
  if (!element) throw new Error("Missing terminal");
  let disposed = false;
  let exporting = false;
  const save = async (id: SessionId) => {
    exporting = true;
    const progress = toast({ title: "Opening scrollback…", durationMs: 0 });
    try {
      const buffer = term.buffer.normal;
      const length = buffer.length;
      const parts: Blob[] = [];
      let bytes = 0;
      const line = buffer.baseY + buffer.cursorY;
      let target = 1;
      for (let start = 0; start < length; start += 1000) {
        if (disposed || id !== session()) return;
        let text = "";
        for (let i = start; i < Math.min(start + 1000, length); i++) {
          const wrapped = buffer.getLine(i + 1)?.isWrapped;
          text += buffer.getLine(i)?.translateToString(!wrapped) ?? "";
          if (!wrapped) {
            text += "\n";
            if (i < line) target++;
          }
        }
        const part = new Blob([text]);
        bytes += part.size;
        if (bytes > maxHistoryBytes) throw new RangeError("History too large");
        parts.push(part);
        // eslint-disable-next-line no-await-in-loop -- yield during long scrollback exports
        if (start + 1000 < length) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      if (!terminals.saveHistory) throw new Error("No history transport");
      const path = await terminals.saveHistory(id, new Blob(parts));
      if (!disposed && id === session()) open({ path, line: target, column: 1 });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast({
        title: error instanceof RangeError ? "Scrollback is larger than 32 MB" : "Couldn’t open scrollback",
        tone: "failed",
      });
    } finally {
      exporting = false;
      dismissToast(progress);
    }
  };
  const keydown = (event: KeyboardEvent) => {
    if (
      !event.metaKey ||
      !event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.isComposing ||
      event.code !== "KeyE"
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const id = session();
    if (id && !event.repeat && !exporting) void save(id);
  };
  element.addEventListener("keydown", keydown, true);
  return () => {
    disposed = true;
    element.removeEventListener("keydown", keydown, true);
  };
};
