import { z } from "zod/v4";

/**
 * Studio v2 program flags (spec 2780, interfaces "Program flags"). One umbrella
 * flag per workstream under `studio_v2`, plus the sub-flags a workstream
 * listed. A flag is on only when it and every ancestor are on, so turning off
 * `studio_v2` turns off the whole program.
 *
 * Read them only through `featureGate(flag)` on servers and
 * `client.flags.get(name)` in clients. A host env kill switch named in
 * `killEnv` turns a flag off when set to `off`, whatever the snapshot says.
 */
export interface StudioV2FlagDefinition {
  /** Null only for the program flag. */
  parent: StudioV2Flag | null;
  /** The workstream that owns the flag. 0 is the program. */
  workstream: number;
  /** Host env var that turns the flag off with the value `off`. */
  killEnv?: string;
  /** Kebab-case PostHog key, when it differs from the snake_case id. */
  posthogKey?: string;
}

const ws = (workstream: number, extra: Omit<StudioV2FlagDefinition, "parent" | "workstream"> = {}) =>
  ({ parent: "studio_v2", workstream, ...extra }) as const;
const sub = <P extends string>(parent: P, workstream: number, extra: Omit<StudioV2FlagDefinition, "parent" | "workstream"> = {}) =>
  ({ parent, workstream, ...extra }) as const;

const flags = {
  studio_v2: { parent: null, workstream: 0 },
  // WS-1 terminals
  studio_v2_terminals: ws(1),
  terminal_direct_link: sub("studio_v2_terminals", 1),
  // WS-2 public API, views, themes
  studio_v2_api: ws(2, { killEnv: "MATRIX_PUBLIC_API" }),
  studio_v2_third_party_views: sub("studio_v2_api", 2, { killEnv: "MATRIX_THIRD_PARTY_VIEWS" }),
  // WS-3 Studio shell
  studio_v2_shell: ws(3),
  studio_v2_first_run: ws(3),
  // Spec 2798: bring your own computers (WS-3 frames 87.1-87.4)
  studio_v2_compute_nodes: ws(3),
  // WS-4 agents
  studio_v2_agents: ws(4, { killEnv: "MATRIX_STUDIO_V2_AGENTS" }),
  agents_mission_control: sub("studio_v2_agents", 4),
  // WS-5 chat and memory
  studio_v2_chat: ws(5, { killEnv: "MATRIX_CHAT_BRANCHING" }),
  chat_memory_learning: sub("studio_v2_chat", 5, { killEnv: "MATRIX_MEMORY_LEARNING" }),
  chat_file_restore: sub("studio_v2_chat", 5),
  // WS-6 rabbits
  studio_v2_rabbits: ws(6, { killEnv: "MATRIX_FEATURE_RABBITS" }),
  studio_v2_rabbits_webhooks: sub("studio_v2_rabbits", 6),
  studio_v2_rabbits_triggers_poll: sub("studio_v2_rabbits", 6),
  studio_v2_rabbits_world: sub("studio_v2_rabbits", 6),
  studio_v2_rabbits_chat_hatch: sub("studio_v2_rabbits", 6),
  // WS-7 brain
  studio_v2_brain: ws(7),
  brain_company: sub("studio_v2_brain", 7),
  brain_her: sub("studio_v2_brain", 7),
  brain_personal_apps: sub("studio_v2_brain", 7),
  // WS-8 store
  studio_v2_store: ws(8),
  matrix_store: sub("studio_v2_store", 8, { posthogKey: "matrix-store" }),
  matrix_store_install: sub("studio_v2_store", 8, { posthogKey: "matrix-store-install" }),
  matrix_store_publish: sub("studio_v2_store", 8, { posthogKey: "matrix-store-publish" }),
  // WS-9 desktop, files, browser
  studio_v2_ws9: ws(9),
  ws9_routed_browser_kill: sub("studio_v2_ws9", 9),
  ws9_file_transfer_kill: sub("studio_v2_ws9", 9),
  browser_agent_runs: sub("studio_v2_ws9", 9),
  // WS-10 office
  studio_v2_office: ws(10, { killEnv: "MATRIX_OFFICE_HOME" }),
  studio_v2_research: sub("studio_v2_office", 10),
  studio_v2_research_fixture: sub("studio_v2_research", 10),
  // WS-11 team and org
  studio_v2_team_org: ws(11, { posthogKey: "studio-v2-team-org" }),
  team_invite_links: sub("studio_v2_team_org", 11, { posthogKey: "team-invite-links" }),
  org_apps: sub("studio_v2_team_org", 11, { posthogKey: "org-apps" }),
  org_app_roles: sub("studio_v2_team_org", 11, { posthogKey: "org-app-roles" }),
  org_connectors: sub("studio_v2_team_org", 11, { posthogKey: "org-connectors" }),
  task_sources: sub("studio_v2_team_org", 11, { posthogKey: "task-sources" }),
  fde_fleets: sub("studio_v2_team_org", 11, { posthogKey: "fde-fleets" }),
  // WS-5 standalone org-bound Chat shares under Team (spec 2789 §19 TS-03). Gates new creation only.
  team_chat_shares: sub("studio_v2_team_org", 5, { posthogKey: "team-chat-shares" }),
  // WS-12 discover
  studio_v2_discover: ws(12),
  discover_voice: sub("studio_v2_discover", 12),
  discover_capture: sub("studio_v2_discover", 12),
  discover_public_links: sub("studio_v2_discover", 12),
  // WS-13 messaging
  studio_v2_messaging: ws(13, { posthogKey: "studio-v2-messaging" }),
  messaging_whatsapp_rabbit: sub("studio_v2_messaging", 13, { posthogKey: "messaging-whatsapp-rabbit" }),
  messaging_telegram_rabbit: sub("studio_v2_messaging", 13, { posthogKey: "messaging-telegram-rabbit" }),
  messaging_slack_routes: sub("studio_v2_messaging", 13, { posthogKey: "messaging-slack-routes" }),
  messaging_bridge: sub("studio_v2_messaging", 13, { posthogKey: "messaging-bridge" }),
  // WS-14 voice
  studio_v2_voice: ws(14, { killEnv: "MATRIX_VOICE_LIVE_ENABLED" }),
  studio_v2_voice_local_stt: sub("studio_v2_voice", 14),
  // WS-15 lifecycle
  studio_v2_lifecycle: ws(15),
  free_upgrade_enabled: sub("studio_v2_lifecycle", 15, { posthogKey: "free-upgrade-enabled" }),
  plan_change: sub("studio_v2_lifecycle", 15, { posthogKey: "plan-change" }),
  account_pool_autoswitch: sub("studio_v2_lifecycle", 15, { posthogKey: "account-pool-autoswitch" }),
  // WS-16 growth
  studio_v2_growth: ws(16),
  gmail_public_access: sub("studio_v2_growth", 16, { posthogKey: "gmail-public-access" }),
  // Spec 2798: bring your setup (WS-16 frames 87.5-87.8)
  studio_v2_setup_import: ws(16),
  // WS-17 mobile
  studio_v2_mobile: ws(17),
  ws17_push_actions: sub("studio_v2_mobile", 17),
  ws17_live_activities: sub("studio_v2_mobile", 17),
  ws17_widgets: sub("studio_v2_mobile", 17),
  ws17_watch: sub("studio_v2_mobile", 17),
  // WS-18 Matrix Academy (spec 2796)
  studio_v2_academy: ws(18),
  studio_v2_academy_teams: sub("studio_v2_academy", 18),
  studio_v2_academy_workshops: sub("studio_v2_academy", 18),
} as const satisfies Record<string, { parent: string | null; workstream: number; killEnv?: string; posthogKey?: string }>;

export type StudioV2Flag = keyof typeof flags;
export const STUDIO_V2_FLAGS: Readonly<Record<StudioV2Flag, StudioV2FlagDefinition>> = flags as Record<StudioV2Flag, StudioV2FlagDefinition>;
export const STUDIO_V2_FLAG_NAMES = Object.keys(flags) as StudioV2Flag[];
export const StudioV2FlagSchema = z.enum(STUDIO_V2_FLAG_NAMES as [StudioV2Flag, ...StudioV2Flag[]]);

export function isStudioV2Flag(name: unknown): name is StudioV2Flag {
  return typeof name === "string" && Object.hasOwn(flags, name);
}

/** The flag, then its parent, up to `studio_v2`. */
export function studioV2FlagChain(flag: StudioV2Flag): StudioV2Flag[] {
  const chain: StudioV2Flag[] = [];
  let current: StudioV2Flag | null = flag;
  while (current !== null && chain.length <= STUDIO_V2_FLAG_NAMES.length) {
    chain.push(current);
    current = STUDIO_V2_FLAGS[current].parent;
  }
  return chain;
}

/**
 * Raw per-flag values as one source reports them (the platform snapshot, the
 * dev override). A flag missing from it is unknown there, not off.
 */
export type StudioV2FlagValues = Partial<Record<StudioV2Flag, boolean>>;

/**
 * The resolved snapshot a gateway or the platform serves in `system.describe`.
 * Every flag is present: its effective value after kill switches and parents.
 */
export const StudioV2FlagSnapshotSchema = z.object({
  flags: z.record(StudioV2FlagSchema, z.boolean()),
  /** Where the platform part came from. `none` means it was never fetched, so platform flags read as off. */
  source: z.enum(["platform", "last_known_good", "none"]),
  checkedAt: z.string().datetime().nullable(),
});
export type StudioV2FlagSnapshot = z.infer<typeof StudioV2FlagSnapshotSchema>;

/** Values the platform sends a gateway. Unknown names are dropped, never an error. */
export const StudioV2FlagValuesSchema = z.record(z.string().max(64), z.boolean())
  .transform((values): StudioV2FlagValues => {
    const known: StudioV2FlagValues = {};
    for (const [name, value] of Object.entries(values)) if (isStudioV2Flag(name)) known[name] = value;
    return known;
  });

export const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

/**
 * `MATRIX_FLAGS` for local dev: a comma list of flag names, `all` for every
 * flag except kill switches (`*_kill`, which turn on only by name), and
 * `-name` to force one off. Unknown names are ignored.
 */
export function parseMatrixFlagsEnv(value: string | undefined): StudioV2FlagValues {
  const values: StudioV2FlagValues = {};
  if (!value) return values;
  for (const raw of value.slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") {
      for (const flag of STUDIO_V2_FLAG_NAMES) if (!flag.endsWith("_kill")) values[flag] = !off;
    } else if (isStudioV2Flag(name)) values[name] = !off;
  }
  return values;
}

export interface ResolveStudioV2FlagsInput {
  /** Host env, for kill switches. */
  env: Readonly<Record<string, string | undefined>>;
  /** The platform snapshot, or null when none was ever fetched. */
  platform: StudioV2FlagValues | null;
  /** The parsed `MATRIX_FLAGS` dev override. */
  devOverride: StudioV2FlagValues;
}

/** Whether a host env var turns its flag off. */
export function isKilledByEnv(flag: StudioV2Flag, env: Readonly<Record<string, string | undefined>>): boolean {
  const name = STUDIO_V2_FLAGS[flag].killEnv;
  return name !== undefined && env[name]?.trim().toLowerCase() === "off";
}

/**
 * Effective value of every flag. Order per flag: env kill switch (off wins),
 * then the dev override, then the platform value, then off. A flag is on only
 * when its whole chain is on.
 */
export function resolveStudioV2Flags(input: ResolveStudioV2FlagsInput): Record<StudioV2Flag, boolean> {
  const own = (flag: StudioV2Flag): boolean => {
    if (isKilledByEnv(flag, input.env)) return false;
    const dev = input.devOverride[flag];
    if (dev !== undefined) return dev;
    return input.platform?.[flag] ?? false;
  };
  const resolved = {} as Record<StudioV2Flag, boolean>;
  for (const flag of STUDIO_V2_FLAG_NAMES) resolved[flag] = studioV2FlagChain(flag).every(own);
  return resolved;
}
