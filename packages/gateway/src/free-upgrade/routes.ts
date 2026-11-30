import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  FREE_UPGRADE_CONTROL_PATH, FreeUpgradeCommand, freeUpgradeCommandProofInput,
} from "@matrix-os/contracts/free-upgrade-transfer";
import type { ExecutionAdmissionFence } from "../execution-admission-fence.js";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import { runHostControl } from "./databases.js";
import { FREE_UPGRADE_FENCE_FILE, FREE_UPGRADE_HOST_DIRECTORY } from "./worker.js";

const MovingResponse = { code: "runtime_moving" } as const;

export async function guestIsFenced(): Promise<boolean> {
  if (!process.env.MATRIX_MACHINE_ID) return false;
  try {
    await lstat(FREE_UPGRADE_FENCE_FILE);
    return true;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function authorized(c: Context, command: FreeUpgradeCommand) {
  const credential = process.env.UPGRADE_TOKEN;
  if (!credential || command.machine !== process.env.MATRIX_MACHINE_ID
    || command.owner !== process.env.MATRIX_CLERK_USER_ID
    || command.expiresAt < Date.now() || command.expiresAt > Date.now() + 30_000) return false;
  const verify = (value: string) => createHmac("sha256", credential).update(value).digest("hex");
  return timingSafeStringEquals(c.req.header("authorization"), `Bearer ${credential}`)
    && timingSafeStringEquals(c.req.header("x-platform-verified"), verify(command.owner))
    && timingSafeStringEquals(c.req.header("x-matrix-upgrade-command"), verify(freeUpgradeCommandProofInput(command)));
}

async function result(command: FreeUpgradeCommand): Promise<"complete" | "failed" | null> {
  const path = join(FREE_UPGRADE_HOST_DIRECTORY, command.id, command.operation + ".result");
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > 16) throw new Error("invalid_guest_job_result");
    const buffer = Buffer.alloc(info.size);
    const read = await handle.read(buffer, 0, info.size, 0);
    if (read.bytesRead !== info.size) throw new Error("invalid_guest_job_result");
    const state = buffer.toString("utf8").trim();
    return state === "complete" || state === "failed" ? state : null;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

function sendHostCommand(command: FreeUpgradeCommand): Promise<void> {
  const runtimeTokens = command.runtimeTokens;
  const args = runtimeTokens ? [command.operation, command.id] : ["queue", command.id, command.operation];
  const payload = runtimeTokens ? { machineId: command.machine, runtimeSlot: "primary", ...runtimeTokens } : command;
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/sudo", ["-n", "/opt/matrix/bin/matrix-free-upgrade-host", ...args], {
      stdio: ["pipe", "ignore", "ignore"], signal: AbortSignal.timeout(8_000),
    });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error("upgrade_queue_failed")));
    child.stdin.once("error", reject);
    child.stdin.end(JSON.stringify(payload));
  });
}

export function createGuestUpgradeControl(options: {
  fence: ExecutionAdmissionFence;
  idle(): boolean;
  onFence(): void;
  onResume(): void;
  cancelRuns(): void;
}) {
  const app = new Hono();
  let release: (() => void) | null = null;
  let fencingSince = 0;
  let operationId: string | null = null;

  const middleware: MiddlewareHandler = async (c, next) => {
    if (c.req.path === FREE_UPGRADE_CONTROL_PATH || c.req.path === "/health") return next();
    const read = ["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("upgrade")?.toLowerCase() !== "websocket";
    if (!read && (release !== null || process.env.MATRIX_FREE_UPGRADE_STAGED === "true" || await guestIsFenced())) {
      return c.json(MovingResponse, 423);
    }
    return next();
  };

  app.post("/", bodyLimit({ maxSize: 4096 }), async (c) => {
    c.header("Cache-Control", "no-store");
    let input: unknown;
    try {
      input = await c.req.json();
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) console.warn("[free-upgrade] guest command read failed", error instanceof Error ? error.name : typeof error);
      return c.json({ code: "unavailable" }, 400);
    }
    const parsed = FreeUpgradeCommand.safeParse(input);
    if (!parsed.success || !authorized(c, parsed.data)) return c.json({ code: "unavailable" }, 401);
    const command = parsed.data;
    const staged = process.env.MATRIX_FREE_UPGRADE_STAGED === "true";
    if (["capture_warm", "capture_final", "quiesce", "resume_source", "capture_rollback", "thaw_rollback", "refresh_source_tokens"].includes(command.operation) && staged) {
      return c.json({ code: "unavailable" }, 409);
    }
    if (["restore_warm", "restore_final", "verify"].includes(command.operation) && !staged) {
      return c.json({ code: "unavailable" }, 409);
    }
    try {
      if (command.operation === "probe") {
        await runHostControl("probe", command.id, AbortSignal.timeout(5_000));
        return c.json({ state: "complete" });
      }
      if (command.operation === "refresh_source_tokens") {
        await sendHostCommand(command);
        return c.json({ state: "complete" });
      }
      const state = await result(command);
      if (state === "complete") {
        if ((command.operation === "resume_source" || command.operation === "thaw_rollback") && operationId === command.id) {
          release?.();
          release = null;
          operationId = null;
          options.onResume();
        }
        return c.json({ state });
      }
      if (command.operation === "quiesce") {
        if (operationId && operationId !== command.id) return c.json({ code: "unavailable" }, 409);
        if (!release) {
          release = options.fence.tryAcquire();
          if (!release) return c.json({ state: "working" }, 202);
          operationId = command.id;
          fencingSince = Date.now();
          options.onFence();
        }
        if (!options.idle()) {
          if (Date.now() - fencingSince >= 10 * 60_000) options.cancelRuns();
          return c.json({ state: "working" }, 202);
        }
      }
      await sendHostCommand(command);
      return c.json({ state: "working" }, 202);
    } catch (error: unknown) {
      console.warn("[free-upgrade] guest command unavailable", error instanceof Error ? error.name : typeof error);
      return c.json({ code: "unavailable" }, 503);
    }
  });
  return { middleware, app };
}

export function closeForFreeUpgrade(sockets: Iterable<{ close(code: number, reason: string): void }>) {
  for (const socket of sockets) {
    try {
      socket.close(1012, "Computer moving");
    } catch (error: unknown) {
      console.warn("[free-upgrade] socket close failed", error instanceof Error ? error.name : typeof error);
    }
  }
}
