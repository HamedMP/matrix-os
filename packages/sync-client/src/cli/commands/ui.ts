import { defineCommand } from "citty";
import { MatrixClientError } from "@matrix-os/client";
import { UI_CONFIG_SURFACES, type UiConfigSurface } from "@matrix-os/contracts/studio";
import { cliApiClient } from "../api-client.js";
import { reportApiFailure } from "./api.js";

/**
 * `matrix ui get|set|patch|undo|reset` (composable UI): the owner's sidebar, rail, tabs and status
 * bar config, owner-global through `studio.ui.*`. Agents use this (see ~/matrix.md): every write
 * reads the current revision first and retries once if another writer got in between.
 */
export interface UiClient {
  studio: {
    ui: {
      get(input: { surface: UiConfigSurface }): Promise<unknown>;
      patch(input: { surface: UiConfigSurface; baseRevision: number; patch: Record<string, unknown> }): Promise<unknown>;
      undo(input: { surface: UiConfigSurface; baseRevision: number }): Promise<unknown>;
      reset(input: { surface: UiConfigSurface; baseRevision: number }): Promise<unknown>;
    };
  };
}

function invalid(): MatrixClientError {
  return new MatrixClientError("invalid_request");
}

function surfaceOf(value: unknown): UiConfigSurface {
  if (typeof value === "string" && (UI_CONFIG_SURFACES as readonly string[]).includes(value)) return value as UiConfigSurface;
  throw invalid();
}

/** A command-line value: JSON when it parses (true, 7, ["a"]), otherwise the text itself. */
export function parseUiValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return raw;
  }
}

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : undefined;
}

async function revisionOf(client: UiClient, surface: UiConfigSurface): Promise<number> {
  const current = await client.studio.ui.get({ surface }) as { revision?: unknown };
  return typeof current.revision === "number" ? current.revision : 0;
}

async function withRevision(client: UiClient, surface: UiConfigSurface, write: (baseRevision: number) => Promise<unknown>): Promise<unknown> {
  try {
    return await write(await revisionOf(client, surface));
  } catch (err: unknown) {
    if (errorCode(err) !== "conflict") throw err;
    return write(await revisionOf(client, surface));
  }
}

export async function uiGet(client: UiClient, surfaceInput: unknown): Promise<unknown> {
  return client.studio.ui.get({ surface: surfaceOf(surfaceInput) });
}

export async function uiPatch(client: UiClient, surfaceInput: unknown, json: string): Promise<unknown> {
  const surface = surfaceOf(surfaceInput);
  let patch: unknown;
  try { patch = JSON.parse(json); } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    throw invalid();
  }
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw invalid();
  return withRevision(client, surface, (baseRevision) => client.studio.ui.patch({ surface, baseRevision, patch: patch as Record<string, unknown> }));
}

export async function uiSet(client: UiClient, surfaceInput: unknown, key: string, value: string): Promise<unknown> {
  const surface = surfaceOf(surfaceInput);
  if (!/^[A-Za-z]{1,32}$/.test(key)) throw invalid();
  return withRevision(client, surface, (baseRevision) => client.studio.ui.patch({ surface, baseRevision, patch: { [key]: parseUiValue(value) } }));
}

export async function uiUndo(client: UiClient, surfaceInput: unknown): Promise<unknown> {
  const surface = surfaceOf(surfaceInput);
  return withRevision(client, surface, (baseRevision) => client.studio.ui.undo({ surface, baseRevision }));
}

export async function uiReset(client: UiClient, surfaceInput: unknown): Promise<unknown> {
  const surface = surfaceOf(surfaceInput);
  return withRevision(client, surface, (baseRevision) => client.studio.ui.reset({ surface, baseRevision }));
}

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
} as const;
const surfaceArg = { surface: { type: "positional", required: true, description: `One of ${UI_CONFIG_SURFACES.join(", ")}` } } as const;
const sessionClient = async (args: Record<string, unknown>) => (await cliApiClient(args, { session: true })) as unknown as UiClient;

const action = (name: string, description: string, args: Record<string, unknown>, run: (client: UiClient, args: Record<string, unknown>) => Promise<unknown>) =>
  defineCommand({
    meta: { name, description },
    args: { ...profileArgs, ...surfaceArg, ...args } as never,
    run: async ({ args }) => {
      try {
        console.log(JSON.stringify(await run(await sessionClient(args), args), null, 2));
      } catch (error: unknown) {
        reportApiFailure(error, false);
      }
    },
  });

export const uiCommand = defineCommand({
  meta: { name: "ui", description: "Read and change your Studio sidebar, rail, tabs and status bar (owner-global, with undo)" },
  subCommands: {
    get: action("get", "Print a surface's config", {}, (client, args) => uiGet(client, args.surface)),
    set: action("set", "Set one key: matrix ui set sidebar groupBy status", {
      key: { type: "positional", required: true }, value: { type: "positional", required: true },
    }, (client, args) => uiSet(client, args.surface, String(args.key), String(args.value))),
    patch: action("patch", "Apply a JSON patch: matrix ui patch sidebar '{\"thenBy\":\"none\"}'", {
      json: { type: "positional", required: true },
    }, (client, args) => uiPatch(client, args.surface, String(args.json))),
    undo: action("undo", "Undo the latest change to a surface", {}, (client, args) => uiUndo(client, args.surface)),
    reset: action("reset", "Reset a surface to the defaults", {}, (client, args) => uiReset(client, args.surface)),
  },
});
