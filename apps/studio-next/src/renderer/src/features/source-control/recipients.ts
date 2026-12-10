import { useEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import type { Recipient } from "./ReviewBatchCard";
import type { RepoRef } from "./types";

/** FIXTURE (`?fixture=figma`): the two agents on Figma 3h.4's "Send to" row. */
const FIXTURE_RECIPIENTS: Recipient[] = [
  { id: "fix-ci", name: "fix-ci", harness: "claude" },
  { id: "ux-pass", name: "ux-pass", harness: "codex" },
];

const REFRESH_MS = 30_000;

/** Live agents on the repo's computer (not archived, not finished), newest first, for "Send to". */
export function useRecipients(repo: RepoRef | null, enabled: boolean): Recipient[] {
  const client = useClient();
  const figma = fixtureActive("figma");
  const [list, setList] = useState<Recipient[]>([]);
  const computer = repo?.computer ?? null;

  useEffect(() => {
    if (figma || !computer || !enabled) return;
    let cancelled = false;
    const read = () => {
      client.computer(computer).agents.nodes.list({}, { signal: AbortSignal.timeout(10_000) }).then((result) => {
        if (cancelled) return;
        const live = result.nodes
          .filter((node) => !node.archived && (node.state === "live" || node.state === "starting"))
          .sort((a, b) => Date.parse(b.lastProgressAt) - Date.parse(a.lastProgressAt))
          .slice(0, 12)
          .map((node) => ({ id: node.id, name: node.name, harness: node.harness ?? null }));
        setList(live);
      }, (error: unknown) => {
        console.warn("[source-control] agents unavailable", error instanceof Error ? error.name : "unknown");
        if (!cancelled) setList([]);
      });
    };
    read();
    const timer = setInterval(read, REFRESH_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [client, computer, enabled, figma]);

  return figma ? FIXTURE_RECIPIENTS : list;
}
