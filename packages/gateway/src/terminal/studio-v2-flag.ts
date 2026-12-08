// Studio v2 terminals flag check (spec 2772, program decision D25).
// The real gate is WS-2's `featureGate` (2773 F1: PostHog snapshot, kill
// switches, then `MATRIX_FLAGS`), which WS-2's module provides as the composer
// port `public-api.featureGate`. WS-1's module (`studio-module.ts`) keeps the
// composer's port registry here, and every check reads the port at request
// time. Only while no module provides the port (WS-2 not on main yet) does the
// check fall back to the `MATRIX_FLAGS` dev stub, which fails closed.
import { defineStudioV2Port, type StudioV2Ports } from "../server/studio-v2-startup.js";

export const STUDIO_V2_TERMINALS_FLAGS = ["studio_v2", "studio_v2_terminals"] as const;

/** Same id and shape as WS-2's `PUBLIC_API_FEATURE_GATE_PORT`. */
export const FEATURE_GATE_PORT = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");

type PortReader = Pick<StudioV2Ports, "get">;

const MAX_FLAGS_LENGTH = 4_096;
/** WS-2's gate answers from a cache and bounds its own platform fetch at 5 s. */
const GATE_TIMEOUT_MS = 6_000;

let studioPorts: PortReader | null = null;

/** Called by the ws1-terminals module on start. */
export function setStudioV2TerminalsPorts(ports: PortReader): void {
  studioPorts = ports;
}

/** Called on module close; a later gateway's registry is left in place. */
export function clearStudioV2TerminalsPorts(ports: PortReader): void {
  if (studioPorts === ports) studioPorts = null;
}

function matrixFlagsStub(env: Partial<Record<string, string | undefined>>): boolean {
  const raw = env.MATRIX_FLAGS?.slice(0, MAX_FLAGS_LENGTH) ?? "";
  const flags = new Set(raw.split(/[\s,]+/).map((flag) => flag.trim().toLowerCase()).filter(Boolean));
  // `all` turns on these feature flags only; it never turns on a `*_kill` switch (D19).
  if (flags.has("all")) return true;
  return STUDIO_V2_TERMINALS_FLAGS.every((flag) => flags.has(flag));
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("feature gate timed out")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export interface StudioV2TerminalsFlagOptions {
  env?: Partial<Record<string, string | undefined>>;
  /** Defaults to the registry the ws1-terminals module stored; null means no port. */
  ports?: PortReader | null;
  timeoutMs?: number;
}

export async function studioV2TerminalsEnabled(options: StudioV2TerminalsFlagOptions = {}): Promise<boolean> {
  const ports = options.ports === undefined ? studioPorts : options.ports;
  const gate = ports?.get(FEATURE_GATE_PORT) ?? null;
  if (!gate) return matrixFlagsStub(options.env ?? process.env);
  try {
    const answers = await withTimeout(
      Promise.all(STUDIO_V2_TERMINALS_FLAGS.map((flag) => gate.isEnabled(flag))),
      options.timeoutMs ?? GATE_TIMEOUT_MS,
    );
    return answers.every((answer) => answer === true);
  } catch (error: unknown) {
    console.warn("[terminal] feature gate failed; terminals stay off:", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}
