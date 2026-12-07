import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WorkspaceMountIdentitySchema, type ScopeRuntimeSandboxManifest } from "./protocol.js";
import { encodeSandboxBindSource, validateSandboxMountSources, type SandboxMountSources } from "./sandbox.js";

const validator = fileURLToPath(new URL("./registered-project-validator.js", import.meta.url));

export async function resolveManagedPiMountSources(
  manifest: ScopeRuntimeSandboxManifest,
  paths: { managedPiSandboxRoots: readonly string[]; managedPiProjectHome?: string; nodeBinary: string },
  runCommand: (command: string, args: readonly string[]) => Promise<{ stdout: string }>,
): Promise<SandboxMountSources> {
  const { hostPath } = manifest.worktree;
  const { managedPiProjectHome: home, managedPiSandboxRoots: allowedRoots } = paths;
  if (!home || !manifest.registeredProject || allowedRoots.some(root => hostPath === root || hostPath.startsWith(`${root}${sep}`))) {
    return validateSandboxMountSources(manifest, { allowedRoots });
  }

  // The installed Gateway unit defines the owner account, including on standalone hosts.
  const { stdout } = await runCommand("/usr/bin/systemctl", [
    "show", "--property=User", "--value", "matrix-gateway.service",
  ]);
  const owner = stdout.trim();
  if (owner === "root" || !/^[a-z_][a-z0-9_-]{0,31}$/.test(owner)) {
    throw new Error("Registered Project validator requires a non-root Gateway owner");
  }

  // Give the short-lived validator owner access without expanding the supervisor or worker mounts.
  const result = await runCommand("/usr/bin/systemd-run", [
    "--quiet", "--collect", "--wait", "--pipe", "--service-type=exec", "--expand-environment=no",
    `--property=User=${owner}`, "--property=ProtectHome=tmpfs",
    `--property=BindReadOnlyPaths=${encodeSandboxBindSource(home)}`, "--property=ProtectSystem=strict",
    "--property=InaccessiblePaths=-/opt/matrix/env -/etc/matrix -/root",
    "--property=PrivateNetwork=yes", "--property=PrivateDevices=yes",
    "--property=NoNewPrivileges=yes", "--property=RestrictNamespaces=yes", "--property=RuntimeMaxSec=5",
    "--property=MemoryMax=128M", "--property=TasksMax=16",
    "--", paths.nodeBinary, validator, home, JSON.stringify(manifest),
  ]);
  const identity = WorkspaceMountIdentitySchema.safeParse(result.stdout.trim());
  if (!identity.success) throw new Error("Registered Project validation failed");
  return { worktreeHostPath: hostPath, workspaceIdentity: identity.data };
}
