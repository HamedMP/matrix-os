import { useCallback, useEffect, useState } from "react";
import type { BrainClient } from "./brain-client.js";
import { wikiTargets } from "./markdown-blocks.js";
import type { WikiLinkStatus } from "./MarkdownView.js";

const RESOLVE_DEBOUNCE_MS = 400;
const MAX_CACHED = 200;

function leaf(target: string): string {
  return (target.split("/").pop() ?? target).toLowerCase();
}

function noteName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "").toLowerCase();
}

/**
 * Resolves a note's [[wiki link]] targets to note paths with Brain search (file name or title, the
 * same rule the index uses). Unknown until searched, so a link is never shown as missing by guess;
 * a failed search leaves it unknown. Bounded: 30 targets per note, 200 cached names.
 */
export function useWikiLinks(client: Pick<BrainClient, "search">, content: string, changeSeq: number) {
  const [resolved, setResolved] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const [seq, setSeq] = useState(changeSeq);
  if (seq !== changeSeq) {
    // A note changed somewhere: earlier answers may be stale.
    setSeq(changeSeq);
    setResolved(new Map());
  }

  useEffect(() => {
    const targets = wikiTargets(content).filter((target) => !resolved.has(target.toLowerCase()));
    if (targets.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void Promise.all(targets.map(async (target) => {
        try {
          const response = await client.search(leaf(target), 10);
          const hit = response.groups.find((group) => group.type === "note")?.results
            .find((result) => result.path && (noteName(result.path) === leaf(target) || result.title.toLowerCase() === leaf(target)));
          return [target.toLowerCase(), hit?.path ?? null] as const;
        } catch (error: unknown) {
          console.debug("[brain] wiki link lookup failed:", error instanceof Error ? error.name : typeof error);
          return null;
        }
      })).then((entries) => {
        if (cancelled) return;
        setResolved((current) => {
          const next = new Map(current);
          for (const entry of entries) if (entry) next.set(entry[0], entry[1]);
          while (next.size > MAX_CACHED) next.delete(next.keys().next().value!);
          return next;
        });
      });
    }, RESOLVE_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, content, resolved]);

  const status = useCallback((target: string): WikiLinkStatus => {
    const key = target.toLowerCase();
    if (!resolved.has(key)) return "unknown";
    return resolved.get(key) ? "resolved" : "unresolved";
  }, [resolved]);
  const pathFor = useCallback((target: string): string | null | undefined => resolved.get(target.toLowerCase()), [resolved]);
  return { status, pathFor };
}

/** A note file name for a new link target: one safe segment, or null when nothing usable is left. */
export function newNoteName(target: string): string | null {
  const name = (target.split("/").pop() ?? target).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  return name.length > 0 && name.length <= 120 ? name : null;
}
