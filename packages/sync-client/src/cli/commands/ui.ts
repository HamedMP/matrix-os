import { isDeepStrictEqual } from "node:util";
import { defineCommand } from "citty";
import { MatrixClientError } from "@matrix-os/client";
import { applyUiConfigPatch, UiConfigSchemas, UI_CONFIG_SURFACES, type UiConfig, type UiConfigSurface } from "@matrix-os/contracts/studio";
import { cliApiClient } from "../api-client.js";
import { reportApiFailure } from "./api.js";

/**
 * `matrix ui` uses the owner's account configuration through `studio.ui.*`.
 * Reviewed writes send the exact revision printed by the preview or previous edit.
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

async function readConfig<S extends UiConfigSurface>(client: UiClient, surface: S): Promise<UiConfig<S>> {
  const parsed = UiConfigSchemas[surface].safeParse(await uiGet(client, surface));
  if (!parsed.success) throw new MatrixClientError("unavailable");
  return parsed.data as UiConfig<S>;
}

async function withRevision(
  client: UiClient, surface: UiConfigSurface, baseRevision: number | undefined, retry: boolean,
  write: (baseRevision: number) => Promise<unknown>,
): Promise<unknown> {
  if (baseRevision !== undefined) return write(baseRevision);
  const current = await readConfig(client, surface);
  try {
    return await write(current.revision);
  } catch (err: unknown) {
    if (!retry || errorCode(err) !== "conflict") throw err;
    return write((await readConfig(client, surface)).revision);
  }
}

export async function uiGet(client: UiClient, surfaceInput: unknown): Promise<unknown> {
  return client.studio.ui.get({ surface: surfaceOf(surfaceInput) });
}

function parsePatch(json: string): Record<string, unknown> {
  let patch: unknown;
  try { patch = JSON.parse(json); } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    throw invalid();
  }
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw invalid();
  return patch as Record<string, unknown>;
}

async function uiDiff(client: UiClient, surfaceInput: unknown, json: string) {
  if (surfaceOf(surfaceInput) !== "sidebar") throw invalid();
  const patch = parsePatch(json);
  const current = await readConfig(client, "sidebar");
  const baseRevision = current.revision;
  const applied = applyUiConfigPatch("sidebar", current, { baseRevision, patch });
  if (!applied.ok) throw new MatrixClientError(applied.reason === "conflict" ? "conflict" : "invalid_request");
  const changes = (Object.keys(current) as (keyof typeof current)[]).sort()
    .filter((key) => key !== "version" && key !== "revision" && !isDeepStrictEqual(current[key], applied.config[key]))
    .map((key) => ({ key, before: current[key], after: applied.config[key] }));
  return { surface: "sidebar", baseRevision, changes };
}

function patchConfig(client: UiClient, surface: UiConfigSurface, patch: Record<string, unknown>, revision?: number) {
  const retry = !Object.values(patch).some(Array.isArray);
  return withRevision(client, surface, revision, retry, (baseRevision) => client.studio.ui.patch({ surface, baseRevision, patch }));
}

export async function uiPatch(client: UiClient, surfaceInput: unknown, json: string, revision?: number): Promise<unknown> {
  return patchConfig(client, surfaceOf(surfaceInput), parsePatch(json), revision);
}

export async function uiSet(client: UiClient, surfaceInput: unknown, key: string, value: string, revision?: number): Promise<unknown> {
  const surface = surfaceOf(surfaceInput);
  if (!/^[A-Za-z]{1,32}$/.test(key)) throw invalid();
  return patchConfig(client, surface, { [key]: parseUiValue(value) }, revision);
}

export async function uiUndo(client: UiClient, surfaceInput: unknown, revision?: number): Promise<unknown> {
  const surface = surfaceOf(surfaceInput);
  return withRevision(client, surface, revision, false, (baseRevision) => client.studio.ui.undo({ surface, baseRevision }));
}

export async function uiReset(client: UiClient, surfaceInput: unknown, revision?: number): Promise<unknown> {
  const surface = surfaceOf(surfaceInput);
  return withRevision(client, surface, revision, false, (baseRevision) => client.studio.ui.reset({ surface, baseRevision }));
}

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
} as const;
const surfaceArg = { surface: { type: "positional", required: true, description: `One of ${UI_CONFIG_SURFACES.join(", ")}` } } as const;
const patchArg = { json: { type: "positional", required: true } } as const;
const revisionArg = { "base-revision": { type: "string", description: "Require this exact revision" } } as const;

function revisionFromArgs(args: Record<string, unknown>): number | undefined {
  const value = args["base-revision"];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value))) throw invalid();
  return Number(value);
}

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
    diff: action("diff", "Preview a sidebar patch and print its base revision", patchArg,
      (client, args) => uiDiff(client, args.surface, String(args.json))),
    set: action("set", "Set one key: matrix ui set sidebar groupBy status", {
      ...revisionArg, key: { type: "positional", required: true }, value: { type: "positional", required: true },
    }, (client, args) => uiSet(client, args.surface, String(args.key), String(args.value), revisionFromArgs(args))),
    patch: action("patch", "Apply a JSON patch to a surface", { ...patchArg, ...revisionArg },
      (client, args) => uiPatch(client, args.surface, String(args.json), revisionFromArgs(args))),
    undo: action("undo", "Undo the latest change to a surface", revisionArg,
      (client, args) => uiUndo(client, args.surface, revisionFromArgs(args))),
    reset: action("reset", "Reset a surface to the defaults", revisionArg,
      (client, args) => uiReset(client, args.surface, revisionFromArgs(args))),
  },
});
