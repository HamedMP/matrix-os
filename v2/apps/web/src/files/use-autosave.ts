import { useEffect, useEffectEvent } from "react";

import type { TextFile } from "./use-text-file";

export const autosaveDelayMs = 1200;

export const useAutosave = (file: TextFile, enabled: boolean) => {
  const save = useEffectEvent((typed: string) => {
    if (file.dirty && file.status.state === "idle" && file.text === typed) void file.save();
  });
  const pending = enabled && file.dirty && file.status.state === "idle";
  const text = file.text;
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => save(text), autosaveDelayMs);
    return () => window.clearTimeout(timer);
  }, [pending, text]);
};
