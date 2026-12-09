import { useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";

/** Program flag names (spec 2780 interfaces). swarm-stub: STUDIO_V2_FLAGS from WS-2 (`contracts/public-api/flags.ts`). */
export const STUDIO_V2_FLAG = "studio_v2";
export const STUDIO_V2_CHAT_FLAG = "studio_v2_chat";

const MAX_FLAGS_CHARS = 4096;
const FLAG_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Local `MATRIX_FLAGS` list (dev build): comma-separated names, `all` for every flag, `-name` to force one off.
 * swarm-stub: client.flags.get from WS-2 replaces this list and PostHog.
 */
export function parseStudioFlagList(raw: string | null | undefined): ReadonlyMap<string, boolean> {
  const flags = new Map<string, boolean>();
  for (const part of (raw ?? "").slice(0, MAX_FLAGS_CHARS).split(",")) {
    const item = part.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all" || FLAG_NAME.test(name)) flags.set(name, !off);
  }
  return flags;
}

const NO_OVERRIDES: ReadonlyMap<string, boolean> = new Map();

/**
 * WS-5 UI is visible only when `studio_v2` && `studio_v2_chat`. Per flag: an explicit `MATRIX_FLAGS` entry wins,
 * then `all`, then PostHog. With neither a list entry nor a PostHog source the flag is off (fail closed). `null`
 * while PostHog loads: callers keep the feature hidden.
 */
export function useStudioV2Chat(source: FeatureFlagSource | undefined, overrides: ReadonlyMap<string, boolean> = NO_OVERRIDES): boolean | null {
  const program = useFeatureFlag(source, STUDIO_V2_FLAG);
  const chat = useFeatureFlag(source, STUDIO_V2_CHAT_FLAG);
  const pick = (name: string, value: boolean | null): boolean | null => {
    const explicit = overrides.get(name) ?? overrides.get("all");
    if (explicit !== undefined) return explicit;
    return source ? value : false;
  };
  const on = [pick(STUDIO_V2_FLAG, program), pick(STUDIO_V2_CHAT_FLAG, chat)];
  if (on.includes(false)) return false;
  return on.includes(null) ? null : true;
}
