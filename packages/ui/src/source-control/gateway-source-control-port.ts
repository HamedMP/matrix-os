import { StudioSourceControlGatewayError, type StudioSourceControlGateway } from "@matrix-os/client";
import {
  StudioSourceControlCommitResponseSchema,
  StudioSourceControlDiffSchema,
  StudioSourceControlErrorCodeSchema,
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
 * `gateway` is `createStudioSourceControlGateway(hostRequest)` from `@matrix-os/client`; `project` is the
 * project's folder as the right panel names it. Pull requests and suggested messages aren't offered yet.
 */
export function createGatewaySourceControlPort(options: { gateway: StudioSourceControlGateway; project: string }): SourceControlPort {
  const project = { project: options.project };
  const { gateway } = options;
  return {
    getStatus: () => guarded(async () => {
      const status = StudioSourceControlStatusSchema.parse(await gateway.status(project));
      return {
        branch: status.branch, base: status.base, ahead: status.ahead, behind: status.behind, files: status.files, pullRequest: null,
        sync: { push: status.hasRemote, pull: status.hasRemote && status.base !== null },
      };
    }),
    getDiff: (path) => guarded(async () => {
      const diff = StudioSourceControlDiffSchema.parse(await gateway.diff(project, path));
      return { path: diff.path, hunks: diff.hunks };
    }),
    commit: (message, commitOptions) => guarded(async () => StudioSourceControlCommitResponseSchema.parse(await gateway.commit(project, message, commitOptions?.paths))),
    push: () => guarded(async () => { await gateway.push(project); }),
    pull: () => guarded(async () => { await gateway.pull(project); }),
  };
}
