import { useEffect, useState } from "react";
import { ListTasksResponseSchema, type ProjectTask, type TaskStatus } from "@matrix-os/contracts/project-tasks";
import { currentBearer, useClient } from "@/platform/client";
import { joinGatewayPath } from "@/platform/gateway-path";
import { computerBase } from "@/features/terminals/events";

/**
 * A project's board (Figma 14.2): the project's own tasks from its computer
 * (`GET /api/projects/:slug/tasks`, spec 2699), parsed with the contract. Read-only here.
 */
const TIMEOUT_MS = 10_000;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_PAGES = 3;

export type BoardState = { status: "idle" | "loading" } | { status: "ready"; tasks: ProjectTask[] } | { status: "error" };

export const BOARD_COLUMNS: readonly { status: TaskStatus; label: string }[] = [
  { status: "backlog", label: "Backlog" },
  { status: "todo", label: "Todo" },
  { status: "in_progress", label: "In progress" },
  { status: "in_review", label: "In review" },
  { status: "done", label: "Done" },
];

export function useProjectBoard(computer: string | null, slug: string | null): BoardState {
  const client = useClient();
  const [state, setState] = useState<BoardState>({ status: "idle" });
  useEffect(() => {
    if (!computer || !slug || !SLUG.test(slug)) { setState({ status: "idle" }); return; }
    const controller = new AbortController();
    setState({ status: "loading" });
    void (async () => {
      try {
        const [base, token] = await Promise.all([computerBase(client, computer), currentBearer()]);
        const tasks: ProjectTask[] = [];
        let cursor: string | null = null;
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const path: string = `/api/projects/${slug}/tasks?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
          const response = await fetch(base ? joinGatewayPath(base, path) : path, {
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]),
          });
          if (!response.ok) throw new Error(`board ${response.status}`);
          const parsed = ListTasksResponseSchema.parse(await response.json());
          tasks.push(...parsed.tasks.filter((task) => task.archivedAt === null));
          cursor = parsed.nextCursor;
          if (!cursor) break;
        }
        if (!controller.signal.aborted) setState({ status: "ready", tasks });
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        console.warn("[studio] project board unavailable", error instanceof Error ? error.message : "unknown");
        setState({ status: "error" });
      }
    })();
    return () => controller.abort();
  }, [client, computer, slug]);
  return state;
}
