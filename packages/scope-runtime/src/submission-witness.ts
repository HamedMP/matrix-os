import { constants, open } from "node:fs/promises";
import { join } from "node:path";
import { RuntimeHandleSchema, type ScopeRuntimeIdentity, type ScopeRuntimeLaunchBinding } from "./protocol.js";
import { sameRuntimeIdentity, type createBoundRunStore } from "./bound-run-store.js";
import { SCOPE_RUNTIME_PROFILE_ID } from "./profile.js";

const WITNESS_FILE = "submission-observed";

async function saveSubmissionWitness(runtimeRoot: string, runtimeHandle: string): Promise<void> {
  const marker = `${RuntimeHandleSchema.parse(runtimeHandle)}\n`;
  const file = await open(join(runtimeRoot, WITNESS_FILE),
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(marker);
    await file.sync();
  } finally {
    await file.close();
  }
  const directory = await open(runtimeRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function hasSubmissionWitness(runtimeRoot: string, runtimeHandle: string): Promise<boolean> {
  const marker = `${RuntimeHandleSchema.parse(runtimeHandle)}\n`;
  let file;
  try {
    file = await open(join(runtimeRoot, WITNESS_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error: unknown) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.geteuid?.() || (stat.mode & 0o777) !== 0o600 || stat.size !== marker.length) {
      return false;
    }
    const data = Buffer.alloc(marker.length);
    const { bytesRead } = await file.read(data);
    return bytesRead === data.length && data.toString("utf8") === marker;
  } finally {
    await file.close();
  }
}

export function createSubmissionEvidence(bindings: ReturnType<typeof createBoundRunStore>) {
  async function persist(
    runtimeRoot: string, binding: ScopeRuntimeLaunchBinding, identity: ScopeRuntimeIdentity,
  ): Promise<void> {
    try {
      await bindings.advance(binding, identity, "launched");
    } catch (error: unknown) {
      // Keep positive evidence durable in the private runtime directory when
      // the binding journal cannot commit its transition.
      try {
        await saveSubmissionWitness(runtimeRoot, identity.runtimeHandle);
      } catch (witnessError: unknown) {
        console.warn("[scope-runtime] submission witness write failed:",
          witnessError instanceof Error ? witnessError.name : "UnknownError");
      }
      throw error;
    }
  }

  async function rememberObserved(
    runtimeRoot: string, provenance: ScopeRuntimeIdentity & { bindingKey?: string; profileId?: string }, currentGeneration: string,
  ): Promise<boolean> {
    if (!provenance.bindingKey || BigInt(provenance.executionGeneration) >= BigInt(currentGeneration)) return true;
    try {
      const bound = await bindings.readByKey(provenance.bindingKey);
      if (bound.state !== "stopped" && sameRuntimeIdentity(bound.identity, provenance)
        && bound.profileId === (provenance.profileId ?? SCOPE_RUNTIME_PROFILE_ID)) {
        await persist(runtimeRoot, bound.binding, bound.identity);
      }
      return true;
    } catch (error: unknown) {
      console.warn("[scope-runtime] prior launch witness unavailable:",
        error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }

  return { persist, rememberObserved };
}
