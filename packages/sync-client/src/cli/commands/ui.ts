import { isDeepStrictEqual } from "node:util";
import { defineCommand } from "citty";
import { MatrixClientError } from "@matrix-os/client";
import { studioUiResponseSchema, type StudioUiSelection } from "@matrix-os/contracts/public-api";
import {
  applySidebarUiConfigPatch, applyUiConfigPatch, SidebarUiConfigV2Schema, UiConfigSchemas, UI_CONFIG_SURFACES, type UiConfigSurface,
} from "@matrix-os/contracts/studio";
import { cliApiClient } from "../api-client.js";
import { reportApiFailure } from "./api.js";

/**
 * `matrix ui` uses the owner's account configuration through `studio.ui.*`.
 * Reviewed writes send the exact revision printed by the preview or previous edit.
 */
export interface UiClient {
  studio: {
    ui: {
      get(input: StudioUiSelection): Promise<unknown>;
      patch(input: StudioUiSelection & { baseRevision: number; patch: Record<string, unknown> }): Promise<unknown>;
      undo(input: StudioUiSelection & { baseRevision: number }): Promise<unknown>;
      reset(input: StudioUiSelection & { baseRevision: number }): Promise<unknown>;
    };
  };
}

type UiEditOptions = { baseRevision?: number; sidebarConfigVersion?: 2 };

function invalid(): MatrixClientError {
  return new MatrixClientError("invalid_request");
}

function surfaceOf(value: unknown): UiConfigSurface {
  if (typeof value === "string" && (UI_CONFIG_SURFACES as readonly string[]).includes(value)) return value as UiConfigSurface;
  throw invalid();
}

function selectionOf(surfaceInput: unknown, sidebarConfigVersion?: 2): StudioUiSelection {
  const surface = surfaceOf(surfaceInput);
  if (sidebarConfigVersion === undefined) return { surface };
  if (surface !== "sidebar") throw invalid();
  return { surface, sidebarConfigVersion };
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

async function readRevision(client: UiClient, selection: StudioUiSelection): Promise<number> {
  const parsed = studioUiResponseSchema(selection).safeParse(await client.studio.ui.get(selection));
  if (!parsed.success) throw new MatrixClientError("unavailable");
  return parsed.data.revision;
}

async function withRevision(
  client: UiClient, selection: StudioUiSelection, baseRevision: number | undefined, retry: boolean,
  write: (baseRevision: number) => Promise<unknown>,
): Promise<unknown> {
  if (baseRevision !== undefined) return write(baseRevision);
  const current = await readRevision(client, selection);
  try {
    return await write(current);
  } catch (err: unknown) {
    if (!retry || errorCode(err) !== "conflict") throw err;
    return write(await readRevision(client, selection));
  }
}

export async function uiGet(client: UiClient, surfaceInput: unknown, sidebarConfigVersion?: 2): Promise<unknown> {
  return client.studio.ui.get(selectionOf(surfaceInput, sidebarConfigVersion));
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

async function uiDiff(client: UiClient, surfaceInput: unknown, json: string, sidebarConfigVersion?: 2) {
  if (surfaceOf(surfaceInput) !== "sidebar") throw invalid();
  const patch = parsePatch(json);
  const schema = sidebarConfigVersion === 2 ? SidebarUiConfigV2Schema : UiConfigSchemas.sidebar;
  const parsed = schema.safeParse(await uiGet(client, "sidebar", sidebarConfigVersion));
  if (!parsed.success) throw new MatrixClientError("unavailable");
  const current = parsed.data;
  const baseRevision = current.revision;
  const edit = { baseRevision, patch };
  const applied = current.version === 2 ? applySidebarUiConfigPatch(current, edit) : applyUiConfigPatch("sidebar", current, edit);
  if (!applied.ok) throw new MatrixClientError(applied.reason === "conflict" ? "conflict" : "invalid_request");
  const before: Record<string, unknown> = current;
  const after: Record<string, unknown> = applied.config;
  const changes = Object.keys(before).sort()
    .filter((key) => key !== "version" && key !== "revision" && !isDeepStrictEqual(before[key], after[key]))
    .map((key) => ({ key, before: before[key], after: after[key] }));
  return { surface: "sidebar", baseRevision, changes };
}

function patchConfig(client: UiClient, surfaceInput: unknown, patch: Record<string, unknown>, options: UiEditOptions) {
  const selection = selectionOf(surfaceInput, options.sidebarConfigVersion);
  const retry = options.sidebarConfigVersion === undefined && !Object.values(patch).some(Array.isArray);
  return withRevision(client, selection, options.baseRevision, retry, (baseRevision) => client.studio.ui.patch({ ...selection, baseRevision, patch }));
}

export async function uiPatch(client: UiClient, surfaceInput: unknown, json: string, options: UiEditOptions = {}): Promise<unknown> {
  return patchConfig(client, surfaceInput, parsePatch(json), options);
}

export async function uiSet(client: UiClient, surfaceInput: unknown, key: string, value: string, options: UiEditOptions = {}): Promise<unknown> {
  if (!/^[A-Za-z]{1,32}$/.test(key)) throw invalid();
  return patchConfig(client, surfaceInput, { [key]: parseUiValue(value) }, options);
}

export async function uiUndo(client: UiClient, surfaceInput: unknown, options: UiEditOptions = {}): Promise<unknown> {
  const selection = selectionOf(surfaceInput, options.sidebarConfigVersion);
  return withRevision(client, selection, options.baseRevision, false, (baseRevision) => client.studio.ui.undo({ ...selection, baseRevision }));
}

export async function uiReset(client: UiClient, surfaceInput: unknown, options: UiEditOptions = {}): Promise<unknown> {
  const selection = selectionOf(surfaceInput, options.sidebarConfigVersion);
  return withRevision(client, selection, options.baseRevision, false, (baseRevision) => client.studio.ui.reset({ ...selection, baseRevision }));
}

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
} as const;
const surfaceArg = { surface: { type: "positional", required: true, description: `One of ${UI_CONFIG_SURFACES.join(", ")}` } } as const;
const patchArg = { json: { type: "positional", required: true } } as const;
const revisionArg = { "base-revision": { type: "string", description: "Require this exact revision" } } as const;

function sidebarVersionFromArgs(args: Record<string, unknown>): 2 | undefined {
  const value = args["sidebar-config-version"];
  if (value === undefined) return undefined;
  if (value !== "2") throw invalid();
  return 2;
}

function editOptions(args: Record<string, unknown>): UiEditOptions {
  const value = args["base-revision"];
  if (value !== undefined && (typeof value !== "string" || !/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value)))) {
    throw invalid();
  }
  return { baseRevision: value === undefined ? undefined : Number(value), sidebarConfigVersion: sidebarVersionFromArgs(args) };
}

const sessionClient = (args: Record<string, unknown>): Promise<UiClient> => cliApiClient(args, { session: true });

const action = (name: string, description: string, args: Record<string, unknown>, run: (client: UiClient, args: Record<string, unknown>) => Promise<unknown>) =>
  defineCommand({
    meta: { name, description },
    args: { ...profileArgs, ...surfaceArg, "sidebar-config-version": { type: "string", description: "Request sidebar config version 2" }, ...args } as never,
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
    get: action("get", "Print a surface's config", {}, (client, args) => uiGet(client, args.surface, sidebarVersionFromArgs(args))),
    diff: action("diff", "Preview a sidebar patch and print its base revision", patchArg,
      (client, args) => uiDiff(client, args.surface, String(args.json), sidebarVersionFromArgs(args))),
    set: action("set", "Set one key: matrix ui set sidebar groupBy status", {
      ...revisionArg, key: { type: "positional", required: true }, value: { type: "positional", required: true },
    }, (client, args) => uiSet(client, args.surface, String(args.key), String(args.value), editOptions(args))),
    patch: action("patch", "Apply a JSON patch to a surface", { ...patchArg, ...revisionArg },
      (client, args) => uiPatch(client, args.surface, String(args.json), editOptions(args))),
    undo: action("undo", "Undo the latest change to a surface", revisionArg,
      (client, args) => uiUndo(client, args.surface, editOptions(args))),
    reset: action("reset", "Reset a surface to the defaults", revisionArg,
      (client, args) => uiReset(client, args.surface, editOptions(args))),
  },
});
