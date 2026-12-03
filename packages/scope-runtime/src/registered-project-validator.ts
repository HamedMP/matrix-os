import { ScopeRuntimeSandboxManifestSchema } from "./protocol.js";
import { managedPiSandboxRootsForHome, validateSandboxMountSources } from "./sandbox.js";

try {
  const [home, input] = process.argv.slice(2);
  if (!home || !input || input.length > 12_288) throw new Error("Invalid Project validation request");
  const manifest = ScopeRuntimeSandboxManifestSchema.parse(JSON.parse(input));
  if (!manifest.registeredProject) throw new Error("Project identity is required");
  const source = await validateSandboxMountSources(manifest, {
    allowedRoots: managedPiSandboxRootsForHome(home),
    managedPiProjectHome: home,
  });
  if (!source.workspaceIdentity) throw new Error("Missing registered Project mount identity");
  process.stdout.write(source.workspaceIdentity);
} catch (error: unknown) {
  console.error("[scope-runtime] Project validation failed:", error instanceof Error ? error.name : "UnknownError");
  process.exitCode = 1;
}
