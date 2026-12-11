import { readHostedCheckoutProof, type TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import { TerminalRefSchema, type TerminalWorkspace } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { canonicalProjectFolder } from "./project-folder-path.js";
import type { ResolveFolderProject } from "./project-folder-metadata.js";
import type { OwnerScope } from "./state-ops.js";

const DiscoveryTerminal = TerminalRefSchema.extend({ incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/) });
export const StudioProjectDiscoverySchema = z.strictObject({ terminals: z.array(DiscoveryTerminal).min(1).max(12) });
type Terminal = z.infer<typeof DiscoveryTerminal>;

function launchFolder(workspaces: readonly TerminalWorkspace[], ref: Terminal) {
  const workspace = workspaces.find(({ id, scope }) => id === ref.workspaceId && scope !== "herdr");
  const tab = workspace?.tabs.find(({ id }) => id === ref.tabId);
  return tab?.incarnation === ref.incarnation && tab.workspaceId === ref.workspaceId && tab.accessScope === "owner"
    && (tab.status === "running" || tab.status === "idle") ? tab.cwd : undefined;
}

export function createStudioProjectDiscovery(options: {
  homePath: string;
  runtime: Pick<TerminalRuntimeSocketClient, "listWorkspaces">;
  ensureFolderProject: ResolveFolderProject;
}) {
  const { homePath } = options;
  const readTerminals = () => options.runtime.listWorkspaces({ timeoutMs: 1_000 });
  return async (terminals: readonly Terminal[], ownerScope: OwnerScope, requestSignal: AbortSignal) => {
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(10_000)]);
    const workspaces = await readTerminals();
    const projects = [];
    const paths = new Set<string>();
    for (const ref of terminals) {
      signal.throwIfAborted();
      const cwd = launchFolder(workspaces, ref);
      if (!cwd) continue;
      const folder = await canonicalProjectFolder(homePath, cwd);
      if (!folder) continue;
      const proof = await readHostedCheckoutProof(homePath, folder.directory, cwd);
      if (!proof) continue;
      const root = await canonicalProjectFolder(homePath, proof.checkout);
      if (!root || paths.has(root.path)) continue;
      const result = await options.ensureFolderProject({
        path: root.path, ownerScope, requireExactPath: true,
        async validateTarget() {
          signal.throwIfAborted();
          if (launchFolder(await readTerminals(), ref) !== cwd) return false;
          const current = await readHostedCheckoutProof(homePath, folder.directory, cwd);
          if (current?.identity !== proof.identity) return false;
          // The pane can retire while Git is running, even if its checkout has not changed.
          const stillAtLaunch = launchFolder(await readTerminals(), ref) === cwd;
          signal.throwIfAborted();
          return stillAtLaunch;
        },
      });
      if (!result.ok) {
        if (result.status === 503) throw new Error("Project registry unavailable during discovery");
        continue;
      }
      paths.add(result.path);
      projects.push({ path: result.path, projectId: result.project.id, projectSlug: result.project.slug });
    }
    return projects;
  };
}
