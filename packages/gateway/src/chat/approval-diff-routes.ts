import { isAbsolute, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Hono, type Context } from "hono";
import { CANONICAL_CHAT_APPROVAL_DIFF_MAX_BYTES, CanonicalChatIdSchema, CanonicalChatRunIdSchema } from "@matrix-os/contracts";
import { StudioSourceControlDiffSchema } from "@matrix-os/contracts/studio";
import { z } from "zod/v4";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import { createStudioSourceControl, SourceControlError } from "../studio-source-control/git-repo.js";
import { ChatExecutionRootError, type ChatExecutionRootProvenance, type ChatExecutionRootResolver } from "./execution-root.js";
import type { ChatOwner } from "./records.js";
import { ws5GateEnabled } from "./ws5-gates.js";
import { Ws5UnavailableError, ws5RouteFailure } from "./ws5-route-errors.js";

export interface PendingApprovalFileTarget {
  filePath: string;
  provenance: ChatExecutionRootProvenance;
  runSignal?: AbortSignal;
}

export interface ApprovalDiffOptions {
  homePath: string;
  ownerId: string;
  roots: Pick<ChatExecutionRootResolver, "revalidate">;
  readTarget(owner: ChatOwner, identity: { chatId: string; runId: string; approvalId: string }): Promise<PendingApprovalFileTarget | null>;
}

const ApprovalDiffParams = z.object({
  chatId: CanonicalChatIdSchema,
  runId: CanonicalChatRunIdSchema,
  approvalId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/),
});

function fileInsideRoot(root: string, filePath: string): string | null {
  const components = filePath.split(sep);
  const name = components.at(-1);
  if (!name || name === "." || components.includes("..") || /[\u0000-\u001f\u007f]/.test(filePath)) return null;
  const path = relative(root, resolve(root, filePath));
  // The Git preview treats this path literally. Only pass a file under the resolved checkout.
  if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path) || path.length > 1_024) return null;
  return path;
}

export function createChatApprovalDiffRoutes(input: {
  options?: ApprovalDiffOptions;
  env?: Readonly<Record<string, string | undefined>>;
  getPrincipal(context: Context): RequestPrincipal;
}) {
  const routes = new Hono();
  const sourceControl = input.options && createStudioSourceControl({ homePath: input.options.homePath });
  routes.get("/api/chats/:chatId/runs/:runId/approvals/:approvalId/diff", async context => {
    context.header("Cache-Control", "private, no-store");
    const unavailable = () => context.json({ error: "Diff not available" }, 404);
    let target: PendingApprovalFileTarget | null = null;
    try {
      const principal = input.getPrincipal(context);
      if (!input.options || !sourceControl || !ws5GateEnabled("studio_v2_chat", input.env)) throw new Ws5UnavailableError("approval diff disabled");
      if (principal.userId !== input.options.ownerId || !isInteractiveOwnerPrincipal(context, principal, { allowLocalOwner: true })) {
        return context.json({ error: "Forbidden" }, 403);
      }
      const refs = ApprovalDiffParams.parse(context.req.param());
      const owner = { type: "personal" as const, ownerId: principal.userId };
      target = await input.options.readTarget(owner, refs);
      if (!target || target.runSignal?.aborted || target.provenance.ref.kind === "bot_workspace") return unavailable();
      const root = await input.options.roots.revalidate(owner, target.provenance);
      const repositoryRoot = root.ref.kind === "project" ? root.primaryWorkspaceRoot : root.projectWorkspaceRoot;
      const path = fileInsideRoot(root.primaryWorkspaceRoot, target.filePath);
      if (!path || !repositoryRoot) return unavailable();
      const requestSignal = context.req.raw.signal;
      const signal = target.runSignal ? AbortSignal.any([requestSignal, target.runSignal]) : requestSignal;
      const preview = { readOnlyPreview: true, repositoryRoot, signal };
      const diff = StudioSourceControlDiffSchema.parse(await sourceControl.diff(root.primaryWorkspaceRoot, path, preview));
      await input.options.roots.revalidate(owner, target.provenance);
      const current = await input.options.readTarget(owner, refs);
      if (signal.aborted || diff.path !== path || !isDeepStrictEqual(target, current)) return unavailable();
      const body = JSON.stringify(diff);
      if (Buffer.byteLength(body) > CANONICAL_CHAT_APPROVAL_DIFF_MAX_BYTES) return unavailable();
      return context.body(body, 200, { "Content-Type": "application/json" });
    } catch (error: unknown) {
      if (target?.runSignal?.aborted || context.req.raw.signal.aborted) return unavailable();
      if (error instanceof ChatExecutionRootError && error.code !== "validation_unavailable") return unavailable();
      if (error instanceof SourceControlError && ["invalid_request", "not_a_project", "not_a_repository", "too_large"].includes(error.code)) return unavailable();
      return ws5RouteFailure(context, error, "chat/approval-diff");
    }
  });
  return routes;
}
