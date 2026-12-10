import { z } from "zod/v4";

const Revision = z.number().int().nonnegative().max(2_147_483_647);
const cli = z.strictObject({ openLinks: z.boolean(), shellIntegration: z.boolean() });
const mcp = z.strictObject({ askWrites: z.boolean(), autoReadOnly: z.boolean(), coordinators: z.boolean() });
const command = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/)
  .refine(key => !Object.hasOwn(Object.prototype, key) && key !== "prototype");
const chord = z.string().max(80).regex(/^[^\p{Cc}]*$/u);
export const MAX_SHORTCUT_OVERRIDES = 256;
const bounded = (map: object) => Object.keys(map).length <= MAX_SHORTCUT_OVERRIDES;
const nonempty = (map: object) => Object.keys(map).length > 0;
const overrides = z.record(command, chord).refine(bounded);

export const CliPreferencesSchema = cli.extend({ revision: Revision });
export const McpApprovalsPreferencesSchema = mcp.extend({ revision: Revision });
export const KeybindingsPreferencesSchema = z.strictObject({ overrides, revision: Revision });
export const StudioPreferenceChanges = {
  cli: z.strictObject({ baseRevision: Revision, changes: cli.partial().refine(nonempty) }),
  "mcp-approvals": z.strictObject({ baseRevision: Revision, changes: mcp.partial().refine(nonempty) }),
  keybindings: z.strictObject({ baseRevision: Revision, changes: z.record(command, chord.nullable()).refine(bounded).refine(nonempty) }),
};
export const DEFAULT_CLI_PREFERENCES = { openLinks: true, shellIntegration: true };
export const DEFAULT_MCP_APPROVALS = { askWrites: true, autoReadOnly: true, coordinators: false };
