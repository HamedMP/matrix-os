import { defineCommand } from "citty";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import {
  defaultSyncPath,
  generatePeerId,
  type SyncConfig,
} from "../../lib/config.js";
import {
  loadProfileSyncConfig,
  saveProfileSyncConfig,
} from "../../lib/profile-sync-config.js";
import {
  isDaemonClientError,
  sendCommand,
  isDaemonRunning,
} from "../daemon-client.js";
import {
  createSourceDaemonServiceCommand,
  createStandaloneDaemonServiceCommand,
  installService,
  startService,
} from "../../daemon/service.js";
import { resolveCliProfile } from "../profiles.js";
import { isStandaloneRuntime } from "../standalone-runtime.js";
import { formatCliError, formatCliSuccess } from "../output.js";

const SUBCOMMANDS = new Set(["status", "pause", "resume"]);
type SyncDaemonRuntime = NonNullable<SyncConfig["syncDaemonRuntime"]>;

function currentSyncDaemonRuntime(): SyncDaemonRuntime {
  return isStandaloneRuntime() ? "standalone" : "source";
}

export function shouldReuseRunningSyncService({
  previous,
  syncPath,
  gatewayFolder,
  currentRuntime,
}: {
  previous: SyncConfig | null;
  syncPath: string;
  gatewayFolder: string;
  currentRuntime: SyncDaemonRuntime;
}): boolean {
  const sameTarget =
    previous?.syncPath === syncPath &&
    (previous?.gatewayFolder ?? "") === gatewayFolder;
  if (!sameTarget) return false;

  // Configs written before standalone binaries existed did not record a daemon
  // runtime. Those are source/npm services, so a standalone install must force
  // one service rewrite instead of reusing the old launcher.
  const previousRuntime = previous?.syncDaemonRuntime ?? "source";
  return previousRuntime === currentRuntime;
}

function writeSyncError(err: unknown, json: boolean): void {
  const code = isDaemonClientError(err) ? err.code : "sync_failed";
  const message = isDaemonClientError(err) ? err.message : "Sync command failed.";
  console.error(json ? formatCliError(code, message) : `Error: ${message}`);
  process.exitCode = 1;
}

async function runStatus(json: boolean): Promise<void> {
  const running = await isDaemonRunning();
  if (!running) {
    if (json) {
      console.log(formatCliSuccess({ running: false }));
      return;
    }
    console.log("Sync daemon is not running.");
    return;
  }
  const status = await sendCommand("status");
  if (json) {
    console.log(formatCliSuccess({ ...status, running: true }));
    return;
  }
  console.log("Sync status:");
  const knownStatuses = ["paused", "conflict", "offline", "syncing", "synced", "error"];
  const displayStatus = status.paused === true ? "paused"
    : typeof status.status === "string" && knownStatuses.includes(status.status) ? status.status : "unknown";
  console.log(`  Status: ${displayStatus}`);
  if (status.restartRequired === true) {
    console.log("  Sign-in changed. Run 'matrix sync' again with the same profile and sync path.");
  }
  console.log(`  Manifest version: ${status.manifestVersion}`);
  console.log(`  Files tracked: ${status.fileCount}`);
  if (typeof status.lastSyncAt === "number" && status.lastSyncAt > 0) {
    console.log(`  Last sync: ${new Date(status.lastSyncAt).toISOString()}`);
  }
}

async function runStart(
  rawPath: string | undefined,
  folder: string | undefined,
  args: Record<string, unknown>,
): Promise<void> {
  const syncPath = rawPath ? resolve(rawPath) : defaultSyncPath();
  await mkdir(syncPath, { recursive: true });

  const profile = await resolveCliProfile(args);
  const previous = (await loadProfileSyncConfig({ profileName: profile.name }))?.config ?? null;
  const currentRuntime = currentSyncDaemonRuntime();
  const gatewayFolder = folder ?? previous?.gatewayFolder ?? "";
  const config = previous
    ? {
        ...previous,
        platformUrl: profile.platformUrl,
        gatewayUrl: profile.gatewayUrl,
        profile: profile.name,
        syncPath,
        gatewayFolder,
      }
    : {
        profile: profile.name,
        platformUrl: profile.platformUrl,
        gatewayUrl: profile.gatewayUrl,
        syncPath,
        gatewayFolder,
        peerId: generatePeerId(),
        pauseSync: false,
      };
  const serviceCommand = currentRuntime === "standalone"
    ? createStandaloneDaemonServiceCommand()
    : createSourceDaemonServiceCommand(new URL("../../daemon/launcher.mjs", import.meta.url).pathname);

  // Skip the launchctl unload/load bounce if the daemon is already running
  // and neither the sync target nor the daemon launcher runtime changed.
  // Bouncing for no reason creates a race where `matrix sync status`
  // immediately after returns "not running" while the socket is being
  // recreated.
  let live: Record<string, unknown> | null = null;
  try {
    live = await isDaemonRunning() ? await sendCommand("getConfig") : null;
  } catch (err: unknown) {
    console.warn("[sync] Live daemon probe failed; repairing service", err instanceof Error ? err.name : "unknown");
  }
  if (
    live?.profile === profile.name &&
    live.startupFailed !== true &&
    live.restartRequired !== true &&
    live.gatewayUrl === config.gatewayUrl &&
    live.platformUrl === config.platformUrl &&
    live.syncPath === syncPath &&
    (live.gatewayFolder ?? "") === gatewayFolder &&
    live.syncDaemonRuntime === currentRuntime &&
    shouldReuseRunningSyncService({
      previous,
      syncPath,
      gatewayFolder,
      currentRuntime,
    })
  ) {
    await saveProfileSyncConfig({ ...config, syncDaemonRuntime: currentRuntime });
    console.log(`Sync already running for: ${syncPath}`);
    console.log(`Peer ID: ${config.peerId}`);
    if (gatewayFolder) console.log(`Gateway folder: ${gatewayFolder}`);
    return;
  }

  await installService(serviceCommand);
  const installedConfig = { ...config, syncDaemonRuntime: currentRuntime };
  await saveProfileSyncConfig(installedConfig);
  await startService();

  console.log(`Sync started for: ${syncPath}`);
  console.log(`Peer ID: ${config.peerId}`);
  if (gatewayFolder) {
    console.log(`Gateway folder: ${gatewayFolder}`);
  } else {
    console.log(`Gateway folder: <full mirror>`);
  }
}

// Citty's subCommands feature rejects unknown first-positional args before
// the parent's `run` fires, which conflicts with our "first positional is
// the sync path" UX (e.g. `matrix sync ~/foo`). Inspect rawArgs ourselves
// so paths and the status/pause/resume verbs both work.
export const syncCommand = defineCommand({
  meta: {
    name: "sync",
    description: "Manage file sync. Usage: matrixos sync [<path>|status|pause|resume]",
  },
  args: {
    profile: {
      type: "string",
      description: "Profile to use for gateway configuration",
      required: false,
    },
    dev: {
      type: "boolean",
      description: "Use the local profile",
      required: false,
      default: false,
    },
    platform: {
      type: "string",
      description: "Override platform URL for this command",
      required: false,
    },
    gateway: {
      type: "string",
      description: "Override gateway URL for this command",
      required: false,
    },
    token: {
      type: "string",
      description: "Override bearer token for this command",
      required: false,
    },
    json: {
      type: "boolean",
      description: "Emit machine-readable JSON output",
      required: false,
      default: false,
    },
    path: {
      type: "string",
      alias: "p",
      description: "Local folder to sync (default: ~/matrixos/)",
      required: false,
    },
    folder: {
      type: "string",
      alias: "f",
      description:
        "Gateway subtree to scope sync to. Default: \"\" (full mirror of the user's sync root).",
      required: false,
    },
  },
  run: async ({ args, rawArgs }) => {
    const first = rawArgs?.find((a) => !a.startsWith("-"));
    const json = args.json === true;

    if (first && SUBCOMMANDS.has(first)) {
      try {
        switch (first) {
          case "status":
            return await runStatus(json);
          case "pause":
            await sendCommand("pause");
            console.log(json ? formatCliSuccess({ paused: true }) : "Sync paused.");
            return;
          case "resume":
            await sendCommand("resume");
            console.log(json ? formatCliSuccess({ resumed: true }) : "Sync resumed.");
            return;
        }
      } catch (err: unknown) {
        writeSyncError(err, json);
        return;
      }
    }

    // Positional path: prefer rawArgs[0] if not a flag, else --path.
    const path = first ?? (typeof args.path === "string" ? args.path : undefined);
    const folder = typeof args.folder === "string" ? args.folder : undefined;
    await runStart(path, folder, args);
  },
});
