import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import type { ProviderSettingsMutation } from "@matrix-os/contracts";
import { readSavedProviderSettingsConfiguration } from "./provider-settings-persistence.js";

/** Treat a generated setup row differently from an owner who explicitly turned every OpenCode route off. */
export async function openCodeOwnerDisabled(homePath: string): Promise<boolean> {
  try {
    const settings = await readSavedProviderSettingsConfiguration(join(homePath, "system/ai-providers/settings.json"));
    const rows = settings?.harnesses.filter(row => row.harness === "opencode") ?? [];
    return rows.some(row => row.enablementOrigin === "owner_configuration") && rows.every(row => !row.enabled);
  } catch (error: unknown) {
    console.warn("[provider-settings] OpenCode discovery settings unavailable:", error instanceof Error ? error.name : "UnknownError");
    return true;
  }
}

/** A stale or unrelated write never opts a disabled agent into live discovery. */
export async function shouldDiscoverOpenCodeForMutation(settingsPath: string, mutation: ProviderSettingsMutation): Promise<boolean> {
  const adding = mutation.type === "add_harness" && mutation.harness === "opencode";
  const enabling = mutation.type === "set_harness_enabled" && mutation.enabled
    || (mutation.type === "set_route" || mutation.type === "select_access_source") && mutation.enableHarness === true;
  if (!adding && !enabling) return false;
  const saved = await readSavedProviderSettingsConfiguration(settingsPath);
  if (mutation.expectedRevision !== (saved?.revision ?? 0)) return false;
  return adding || enabling && "harnessInstanceId" in mutation
    && saved?.harnesses.some(row => row.id === mutation.harnessInstanceId && row.harness === "opencode") === true;
}

/** An installed file is enough to offer explicit setup. Never start a disabled CLI for its version. */
export async function openCodeExecutablePresent(command: string, searchPath: string): Promise<boolean> {
  const suffixes = process.platform === "win32" ? ["", ".exe", ".cmd"] : [""];
  const basePaths = isAbsolute(command) ? [command] : searchPath.slice(0, 32768).split(delimiter).slice(0, 64)
    .filter(isAbsolute).map(directory => join(directory, command));
  for (const basePath of basePaths) {
    for (const suffix of suffixes) {
      const path = basePath + suffix;
      try {
        if (!(await stat(path)).isFile()) continue;
        await access(path, constants.X_OK);
        return true;
      } catch (error: unknown) {
        if (!(error instanceof Error && "code" in error
          && ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].some(code => code === error.code))) throw error;
      }
    }
  }
  return false;
}
