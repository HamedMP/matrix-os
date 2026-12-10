import { StudioSourceControlGatewayError, type StudioSourceControlGateway, type StudioSourceControlProject } from "@matrix-os/client";
import { z } from "zod/v4";
import {
  isHomeRelativeFolderPath,
  StudioSourceControlCommitResponseSchema,
  StudioSourceControlCreatePullRequestResponseSchema,
  StudioSourceControlPullRequestResponseSchema,
  StudioSourceControlDiffSchema,
  StudioSourceControlErrorCodeSchema,
  StudioSourceControlCommitMessageResponseSchema,
  StudioSourceControlDraftAgentResponseSchema,
  StudioSourceControlProjectQuerySchema,
  StudioSourceControlStatusSchema,
  type StudioSourceControlErrorCode,
} from "@matrix-os/contracts/studio";
import type { SourceControlPort } from "./source-control-port.js";

/** Fixed copy per known failure; anything else shows the view's generic "try again" line. */
const COPY: Partial<Record<StudioSourceControlErrorCode, string>> = {
  identity_missing: "Set your Git name and email on this computer first.",
  nothing_to_commit: "Nothing to commit.",
  no_remote: "This project has no remote to sync with.",
  push_rejected: "The push was rejected. Pull first, then push again.",
  pull_conflict: "Can't pull without a merge. Resolve it in a terminal.",
  not_a_repository: "This project isn't a Git repository.",
  busy: "Another change is still running. Try again in a moment.",
  github_unavailable: "Sign in to GitHub on this computer first.",
  pull_request_exists: "A pull request for this branch is already open.",
  not_ready: "Set a Matrix AI default in Settings to draft messages.",
  too_large: "These changes are too large to draft a message from.",
};

/** A failed Source control request. `copy` is fixed text for a known failure, or null for "try again". */
export class SourceControlPortError extends Error {
  constructor(readonly code: StudioSourceControlErrorCode | null) {
    super(code ?? "unavailable");
    this.name = "SourceControlPortError";
  }
  get copy(): string | null {
    return this.code ? COPY[this.code] ?? null : null;
  }
}

/** Only codes the contract names survive; anything else is a generic failure. */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error: unknown) {
    if (error instanceof StudioSourceControlGatewayError) {
      const code = StudioSourceControlErrorCodeSchema.safeParse(error.code);
      throw new SourceControlPortError(code.success ? code.data : null);
    }
    throw error;
  }
}

/**
 * The real Source control port (Figma 3h.1 / 83.7): one project's git work tree through the computer's gateway.
 * `gateway` is `createStudioSourceControlGateway(hostRequest)` from `@matrix-os/client`; the right panel
 * names the project by absolute folder, and the folder page names it by the registered slug.
 */
export function createGatewaySourceControlPort(options: { gateway: StudioSourceControlGateway; project: string | StudioSourceControlProject }): SourceControlPort {
  const project = typeof options.project === "string" ? { project: options.project } : options.project;
  const { gateway } = options;
  /** The branch's PR; GitHub being unreadable shows no PR (and no way to open one) rather than failing the view. */
  async function readPullRequest() {
    try {
      return StudioSourceControlPullRequestResponseSchema.parse(await gateway.pullRequest(project));
    } catch (error: unknown) {
      console.warn("[source-control] pull request unavailable", error instanceof Error ? error.name : typeof error);
      return { pullRequest: null, canOpen: false };
    }
  }
  return {
    getStatus: () => guarded(async () => {
      const [rawStatus, pr] = await Promise.all([gateway.status(project), readPullRequest()]);
      const status = StudioSourceControlStatusSchema.parse(rawStatus);
      return {
        branch: status.branch, base: status.base, ahead: status.ahead, behind: status.behind, files: status.files,
        pullRequest: pr.pullRequest,
        sync: { push: status.hasRemote, pull: status.hasRemote && status.base !== null, pullRequest: pr.canOpen },
      };
    }),
    createDraftPullRequest: () => guarded(async () => StudioSourceControlCreatePullRequestResponseSchema.parse(await gateway.createPullRequest(project)).pullRequest),
    getDiff: (path) => guarded(async () => {
      const diff = StudioSourceControlDiffSchema.parse(await gateway.diff(project, path));
      return { path: diff.path, hunks: diff.hunks };
    }),
    commit: (message, commitOptions) => guarded(async () => StudioSourceControlCommitResponseSchema.parse(await gateway.commit(project, message, commitOptions?.paths))),
    push: () => guarded(async () => { await gateway.push(project); }),
    pull: () => guarded(async () => { await gateway.pull(project); }),
    getDraftAgent: () => guarded(async () => StudioSourceControlDraftAgentResponseSchema.parse(await gateway.draftAgent(project))),
    suggestCommitMessage: (draftOptions) => guarded(async () => {
      const draft = StudioSourceControlCommitMessageResponseSchema.parse(await gateway.commitMessage(project, draftOptions?.paths, draftOptions?.signal));
      return draft.body ? `${draft.subject}\n\n${draft.body}` : draft.subject;
    }),
  };
}

const FolderTargetSchema = z.object({ path: z.string(), projectSlug: z.string() });

/** Resolve the exact git folder on demand before using its project slug for Source control. */
export async function openFolderSourceControlPort(gateway: StudioSourceControlGateway, path: string, signal: AbortSignal): Promise<SourceControlPort> {
  if (!path || !isHomeRelativeFolderPath(path)) throw new Error("Invalid Source control folder");
  const { path: registeredPath, projectSlug } = FolderTargetSchema.parse(await gateway.folderTarget(path, signal));
  if (registeredPath !== path || !StudioSourceControlProjectQuerySchema.safeParse({ slug: projectSlug }).success) {
    throw new Error("Invalid Source control folder target");
  }
  return createGatewaySourceControlPort({ gateway, project: { slug: projectSlug } });
}
