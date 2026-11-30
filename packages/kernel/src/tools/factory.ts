import { randomBytes } from "node:crypto";
import { z } from "zod/v4";
import {
  EmployeeIdSchema, FACTORY_FILE_LIMITS, FACTORY_LIMITS, FactoryClientKeySchema, FactorySlugSchema, RoleIdSchema, RunIdSchema,
  factoryErrorCopy, isFactoryErrorCode, type FactoryIssue, type FileVersionSummary,
} from "@matrix-os/contracts/factory";
import { wrapExternalContent } from "../security/external-content.js";

/**
 * The factory designer tools (spec 2730 "Factory designer"). They run on the main
 * gateway and call an in-process `FactoryKernelApi` the gateway binds at registration.
 * Owners get all eight; project members only `factory_describe` and `factory_message`.
 * Nothing is saved without a proposal: `factory_propose` validates a draft and returns
 * a confirmation token, and `factory_apply`/`factory_restore` accept that token only in a
 * later user turn of the same chat, that is after the owner answered the proposal. The turn is
 * the server's user-turn identity, so a retried or resumed run of the same turn is not an answer.
 */
export const FACTORY_TOOL_NAMES = [
  "factory_describe", "factory_propose", "factory_apply", "factory_history",
  "factory_diff", "factory_restore", "factory_employee_pin", "factory_message",
] as const;
export const FACTORY_MEMBER_TOOL_NAMES = ["factory_describe", "factory_message"] as const;
type FactoryToolName = (typeof FACTORY_TOOL_NAMES)[number];

export type FactoryFileKindArg = "factory" | "role";
export type FactoryPrincipal = { kind: "owner" | "member"; userId: string };
export type FactoryVersionAuthor = `chat:${string}`;
export type FactoryMessageTarget = { runId: string } | { employeeId: string } | { card: string };
export type FactorySaveOutcome = { ok: true; version: number } | { ok: false; code?: string; issues: FactoryIssue[] };
export interface FactoryDraftCheck { ok: boolean; issues: FactoryIssue[]; baseVersion: number | null; diff: string }
export interface FactoryFileChange { kind: FactoryFileKindArg; id: string; content: string }

/** What the gateway provides; every method is required and verified at registration. */
export interface FactoryKernelApi {
  overview(): Promise<unknown>;
  describe(target: { kind: FactoryFileKindArg | "employee"; id: string; version?: number }): Promise<unknown | null>;
  /**
   * Validate a draft against the current files and diff it with the newest version. Saves nothing.
   * `roleDrafts` are the other role files of the same proposal: a factory draft may use them.
   */
  propose(change: FactoryFileChange, options?: { roleDrafts?: FactoryFileChange[] }): Promise<FactoryDraftCheck>;
  save(change: FactoryFileChange, options: { message: string; author: FactoryVersionAuthor; baseVersion: number | null }): Promise<FactorySaveOutcome>;
  history(kind: FactoryFileKindArg, id: string): Promise<FileVersionSummary[]>;
  diff(kind: FactoryFileKindArg, id: string, a: number, b: number): Promise<string | null>;
  /** The diff a restore would make; null when the version does not exist. */
  previewRestore(kind: FactoryFileKindArg, id: string, version: number): Promise<FactoryDraftCheck | null>;
  restore(kind: FactoryFileKindArg, id: string, version: number, options: { author: FactoryVersionAuthor; baseVersion: number | null; message?: string }): Promise<FactorySaveOutcome>;
  pinEmployee(input: { employeeId: string; roleId: string; roleVersion: number }): Promise<{ ok: true; employee: unknown } | { ok: false; code: string }>;
  message(input: { target: FactoryMessageTarget; body: string; clientMessageId: string; principal: FactoryPrincipal; chatId: string }):
    Promise<{ ok: true; messageId: string; duplicate: boolean } | { ok: false; code: string }>;
}

/** What the gateway injects into a kernel run on the main computer. */
export interface FactoryKernelBinding {
  api: FactoryKernelApi;
  /** From the server-side request principal, never from tool input. */
  principal: FactoryPrincipal;
  /** The chat this run belongs to: proposals are confirmed in the same chat. */
  chatId: string;
  /**
   * The server's id of the user turn this run executes. A retry or continuation of that turn
   * keeps it, so only a new message from the person can confirm a proposal.
   */
  turnId: string;
}

// ---------------------------------------------------------------------------
// Proposals: bounded, expiring, single use, bound to the chat and turn that drafted them.

const PROPOSAL_CAP = 256;
const PROPOSAL_TTL_MS = 30 * 60 * 1000;

export type FactoryProposal =
  | { type: "save"; changes: Array<FactoryFileChange & { baseVersion: number | null }> }
  | { type: "restore"; kind: FactoryFileKindArg; id: string; version: number; baseVersion: number | null };
type StoredProposal = { proposal: FactoryProposal; chatId: string; turnId: string; at: number };
export type FactoryProposalTake = { ok: true; proposal: FactoryProposal } | { ok: false; reason: "missing" | "same_turn" | "wrong_type" };

export interface FactoryProposalStore {
  put(entry: { proposal: FactoryProposal; chatId: string; turnId: string }): string;
  take(token: string, scope: { chatId: string; turnId: string; type: FactoryProposal["type"] }): FactoryProposalTake;
}

export function createFactoryProposalStore(options: { now?: () => number; cap?: number; ttlMs?: number } = {}): FactoryProposalStore {
  const now = options.now ?? Date.now;
  const cap = options.cap ?? PROPOSAL_CAP;
  const ttl = options.ttlMs ?? PROPOSAL_TTL_MS;
  const entries = new Map<string, StoredProposal>();
  const sweep = () => {
    const cutoff = now() - ttl;
    for (const [token, entry] of entries) if (entry.at < cutoff) entries.delete(token);
  };
  return {
    put(entry) {
      sweep();
      while (entries.size >= cap) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      const token = `fcp_${randomBytes(18).toString("base64url")}`;
      entries.set(token, { ...entry, at: now() });
      return token;
    },
    take(token, scope) {
      sweep();
      const entry = entries.get(token);
      // A token from another chat is treated as unknown and left for its own chat.
      if (!entry || entry.chatId !== scope.chatId) return { ok: false, reason: "missing" };
      if (entry.turnId === scope.turnId) return { ok: false, reason: "same_turn" };
      if (entry.proposal.type !== scope.type) return { ok: false, reason: "wrong_type" };
      entries.delete(token);
      return { ok: true, proposal: entry.proposal };
    },
  };
}

/** One store per process: proposals must outlive the turn that drafted them. */
const sharedProposals = createFactoryProposalStore();

// ---------------------------------------------------------------------------
// Context and registration.

export interface FactoryToolContext {
  api: FactoryKernelApi;
  principal: FactoryPrincipal;
  chatId: string;
  /** The server's user turn; a proposal cannot be confirmed in the turn that made it, even by a retried run. */
  turnId: string;
  proposals: FactoryProposalStore;
}

const API_METHODS = [
  "overview", "describe", "propose", "save", "history", "diff", "previewRestore", "restore", "pinEmployee", "message",
] as const satisfies readonly (keyof FactoryKernelApi)[];
const CHAT_ID = /^[A-Za-z0-9_.:-]{1,160}$/;
const USER_ID = /^[A-Za-z0-9_.:@-]{1,200}$/;
const TURN_ID = /^[A-Za-z0-9_.:-]{1,160}$/;

/** Verifies the binding now, so broken wiring fails the run's setup, not a later tool call. */
export function factoryKernelContext(binding: FactoryKernelBinding, options: { proposals?: FactoryProposalStore } = {}): FactoryToolContext {
  if (!binding || typeof binding !== "object" || !binding.api) throw new Error("FactoryBindingMissing");
  for (const method of API_METHODS) {
    if (typeof binding.api[method] !== "function") throw new Error("FactoryBindingIncomplete");
  }
  const principal = binding.principal;
  if (!principal || (principal.kind !== "owner" && principal.kind !== "member") || typeof principal.userId !== "string"
    || !USER_ID.test(principal.userId) || typeof binding.chatId !== "string" || !CHAT_ID.test(binding.chatId)
    || typeof binding.turnId !== "string" || !TURN_ID.test(binding.turnId)) {
    throw new Error("FactoryBindingInvalid");
  }
  return {
    api: binding.api,
    principal: { kind: principal.kind, userId: principal.userId },
    chatId: binding.chatId,
    turnId: binding.turnId,
    proposals: options.proposals ?? sharedProposals,
  };
}

function toolNamesFor(principal: FactoryPrincipal): readonly FactoryToolName[] {
  return principal.kind === "owner" ? FACTORY_TOOL_NAMES : FACTORY_MEMBER_TOOL_NAMES;
}

/** The allowlist entries for a run's binding (empty when the run has none). */
export function factoryIpcToolNames(binding: FactoryKernelBinding | undefined): string[] {
  if (!binding?.principal) return [];
  return toolNamesFor(binding.principal).map((name) => `mcp__matrix-os-ipc__${name}`);
}

// ---------------------------------------------------------------------------
// Schemas.

const KindArg = z.enum(["factory", "role"]);
const FileIdArg = FactorySlugSchema.describe("Factory id (file ~/agents/factories/<id>.yaml) or role id (~/agents/roles/<id>.md).");
const VersionArg = z.number().int().min(1);
const TokenArg = z.string().regex(/^fcp_[A-Za-z0-9_-]{8,64}$/)
  .describe("The confirmationToken factory_propose returned. Use it only after the owner said yes to that proposal.");
const MessageArg = z.string().trim().min(1).max(FACTORY_FILE_LIMITS.versionMessage)
  .describe("A short version message, such as \"Reviewer insists on tests\".");
const CardArg = z.string().regex(/^(?:[A-Z][A-Z0-9]{0,9}-[0-9]{1,7}|task_[A-Za-z0-9_-]{1,128})$/);
const ChangeArg = z.strictObject({
  kind: KindArg,
  id: FileIdArg,
  content: z.string().min(1).max(FACTORY_FILE_LIMITS.factoryBytes).describe("The complete new file content."),
}).refine((change) => change.kind === "factory" || Buffer.byteLength(change.content, "utf8") <= FACTORY_FILE_LIMITS.roleBytes,
  "Role files are at most 40 KiB");

const DescribeSchema = z.strictObject({
  kind: z.enum(["factory", "role", "employee"]).optional().describe("Leave out with id to list every factory, role and employee."),
  id: z.string().min(1).max(64).optional(),
  version: VersionArg.optional(),
}).refine((input) => (input.kind === undefined) === (input.id === undefined), "Give kind and id together, or neither");
const ProposeSchema = z.strictObject({
  changes: z.array(ChangeArg).min(1).max(8).optional().describe("New content for each changed file."),
  restore: z.strictObject({ kind: KindArg, id: FileIdArg, version: VersionArg }).optional()
    .describe("Propose saving an old version as the newest instead."),
}).refine((input) => (input.changes === undefined) !== (input.restore === undefined), "Give changes or restore, not both");
const ApplySchema = z.strictObject({ confirmationToken: TokenArg, message: MessageArg });
const HistorySchema = z.strictObject({ kind: KindArg, id: FileIdArg });
const DiffSchema = z.strictObject({ kind: KindArg, id: FileIdArg, a: VersionArg, b: VersionArg });
const RestoreSchema = z.strictObject({ confirmationToken: TokenArg, message: MessageArg.optional() });
const PinSchema = z.strictObject({ employeeId: EmployeeIdSchema, roleId: RoleIdSchema, roleVersion: VersionArg });
const FactoryMessageSchema = z.strictObject({
  runId: RunIdSchema.optional(),
  employeeId: EmployeeIdSchema.optional(),
  card: CardArg.optional().describe("A card key such as MOS-41 or a task_… id; the message goes to its active run."),
  body: z.string().trim().min(1).max(FACTORY_LIMITS.messageBytes)
    .refine((body) => Buffer.byteLength(body, "utf8") <= FACTORY_LIMITS.messageBytes, "Messages are at most 8 KiB"),
  clientMessageId: FactoryClientKeySchema.describe("A key you choose, such as req_<uuid>. Reuse it when retrying."),
}).refine((input) => [input.runId, input.employeeId, input.card].filter(Boolean).length === 1, "Name exactly one of runId, employeeId or card");

// ---------------------------------------------------------------------------
// Results.

type Text = { content: Array<{ type: "text"; text: string }>; isError?: true };
class ToolRefusal extends Error {
  constructor(readonly text: string) { super("ToolRefusal"); }
}

function text(value: string): Text {
  return { content: [{ type: "text", text: value }] };
}
function refuse(value: string): Text {
  return { ...text(value), isError: true };
}
/** File content, diffs and statuses can be written by people and agents, so they are returned as data. */
function data(value: unknown): Text {
  return text(wrapExternalContent(JSON.stringify(value, null, 2), { source: "api", from: "Matrix software factory" }));
}

const SAVE_COPY: Record<string, string> = {
  revision_conflict: "The file changed since it was proposed. Describe it again, draft the change on the new version and propose again.",
  version_not_found: "That version does not exist. Check factory_history.",
  not_found: "Nothing with that id exists, or this chat cannot reach it.",
  role_not_held: "That employee does not hold this role. Check factory_describe for its roles.",
  run_not_active: "That card has no active factory run. Name the run or the employee instead.",
};
function codeCopy(code: string | undefined): string {
  if (code && SAVE_COPY[code]) return SAVE_COPY[code]!;
  if (code && isFactoryErrorCode(code)) return factoryErrorCopy(code);
  return factoryErrorCopy(undefined);
}

async function safely(operation: () => Promise<Text>): Promise<Text> {
  try {
    return await operation();
  } catch (error: unknown) {
    if (error instanceof ToolRefusal) return refuse(error.text);
    console.warn("[kernel] factory tool failed", error instanceof Error ? error.name : "unknown_error");
    return refuse(factoryErrorCopy(undefined));
  }
}

const TAKE_COPY: Record<Exclude<FactoryProposalTake, { ok: true }>["reason"], string> = {
  missing: "There is no open proposal with that token in this chat. Draft the change with factory_propose, show it to the owner and wait for their answer.",
  same_turn: "The owner has not answered this proposal yet. Show the diff, ask them to confirm, and apply it after they say yes.",
  wrong_type: "That token belongs to a different kind of proposal. Use factory_apply for saved changes and factory_restore for restores.",
};

// ---------------------------------------------------------------------------
// Definitions.

export function factoryToolDefinitions(context: FactoryToolContext, options: { includeOwnerTools?: boolean } = {}) {
  const { api, principal, chatId, turnId, proposals } = context;
  const author: FactoryVersionAuthor = `chat:${chatId}`;
  const ownerOnly = () => {
    if (principal.kind !== "owner") throw new ToolRefusal("Only the owner can change factories, roles and pins. Project members can describe them and send messages.");
  };
  const take = (token: string, type: FactoryProposal["type"]) => {
    const taken = proposals.take(token, { chatId, turnId, type });
    if (!taken.ok) throw new ToolRefusal(TAKE_COPY[taken.reason]);
    return taken.proposal;
  };

  const definitions = [
    {
      name: "factory_describe" as const,
      description: "Show a factory, role or employee with its current version (or a given version). Leave kind and id out to list every factory, role and employee.",
      schema: DescribeSchema,
      annotations: { readOnlyHint: true },
      handler: (input: unknown) => safely(async () => {
        const { kind, id, version } = DescribeSchema.parse(input);
        if (!kind || !id) return data(await api.overview());
        const found = await api.describe({ kind, id, ...(version ? { version } : {}) });
        return found === null ? refuse(codeCopy("not_found")) : data(found);
      }),
    },
    {
      name: "factory_propose" as const,
      description: "Draft a change to factory or role files (or a restore of an old version), validate it and return the diff and issues. Saves nothing. Show the diff to the owner; when they say yes, call factory_apply (or factory_restore) with the confirmationToken.",
      schema: ProposeSchema,
      annotations: { readOnlyHint: true },
      handler: (input: unknown) => safely(async () => {
        ownerOnly();
        const parsed = ProposeSchema.parse(input);
        if (parsed.restore) {
          const { kind, id, version } = parsed.restore;
          const preview = await api.previewRestore(kind, id, version);
          if (!preview) return refuse(codeCopy("version_not_found"));
          if (!preview.ok) return data({ ok: false, issues: preview.issues, diff: preview.diff });
          const confirmationToken = proposals.put({
            proposal: { type: "restore", kind, id, version, baseVersion: preview.baseVersion }, chatId, turnId,
          });
          return data({ ok: true, restore: { kind, id, version, newestVersion: preview.baseVersion }, diff: preview.diff, confirmationToken });
        }
        const changes = parsed.changes!;
        const keys = new Set(changes.map((change) => `${change.kind}:${change.id}`));
        if (keys.size !== changes.length) return refuse("Each file can appear only once in a proposal.");
        const checked = [];
        // A factory may use a role drafted in the same proposal; factory_apply saves roles first.
        const roleDrafts = changes.filter((change) => change.kind === "role");
        for (const change of changes) {
          const others = change.kind === "factory" ? roleDrafts : [];
          checked.push({ change, check: await (others.length > 0 ? api.propose(change, { roleDrafts: others }) : api.propose(change)) });
        }
        const files = checked.map(({ change, check }) => ({
          kind: change.kind, id: change.id, baseVersion: check.baseVersion, ok: check.ok, issues: check.issues, diff: check.diff,
        }));
        if (checked.some(({ check }) => !check.ok)) {
          return data({ ok: false, files, note: "Fix the issues and propose again. Nothing was saved." });
        }
        const confirmationToken = proposals.put({
          proposal: { type: "save", changes: checked.map(({ change, check }) => ({ ...change, baseVersion: check.baseVersion })) },
          chatId, turnId,
        });
        return data({ ok: true, files, confirmationToken, note: "Nothing is saved yet. Ask the owner to confirm." });
      }),
    },
    {
      name: "factory_apply" as const,
      description: "Save a proposal the owner confirmed in this chat as the next version of each file, with a message. Refused without a matching proposal or before the owner answered it.",
      schema: ApplySchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
      handler: (input: unknown) => safely(async () => {
        ownerOnly();
        const { confirmationToken, message } = ApplySchema.parse(input);
        const proposal = take(confirmationToken, "save");
        if (proposal.type !== "save") throw new ToolRefusal(TAKE_COPY.wrong_type);
        // Roles first, so a factory that names a new role validates against it.
        const ordered = [...proposal.changes].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "role" ? -1 : 1));
        const saved: Array<{ kind: FactoryFileKindArg; id: string; version: number }> = [];
        for (const { baseVersion, ...change } of ordered) {
          const outcome = await api.save(change, { message, author, baseVersion });
          if (!outcome.ok) {
            const failed = { kind: change.kind, id: change.id, issues: outcome.issues };
            const detail = data({ saved, failed, note: "The remaining files were not saved. Propose them again." });
            return { content: [{ type: "text" as const, text: codeCopy(outcome.code) }, ...detail.content], isError: true as const };
          }
          saved.push({ kind: change.kind, id: change.id, version: outcome.version });
        }
        return data({ saved, note: "Running runs keep the version they started with; employees keep their pinned role versions until moved." });
      }),
    },
    {
      name: "factory_history" as const,
      description: "List the saved versions of a factory or role file, with message and author.",
      schema: HistorySchema,
      annotations: { readOnlyHint: true },
      handler: (input: unknown) => safely(async () => {
        ownerOnly();
        const { kind, id } = HistorySchema.parse(input);
        return data({ kind, id, versions: await api.history(kind, id) });
      }),
    },
    {
      name: "factory_diff" as const,
      description: "Show the line diff between two saved versions of a factory or role file.",
      schema: DiffSchema,
      annotations: { readOnlyHint: true },
      handler: (input: unknown) => safely(async () => {
        ownerOnly();
        const { kind, id, a, b } = DiffSchema.parse(input);
        const diff = await api.diff(kind, id, a, b);
        return diff === null ? refuse(codeCopy("version_not_found")) : data({ kind, id, a, b, diff });
      }),
    },
    {
      name: "factory_restore" as const,
      description: "Save an old version as the newest version, after the owner confirmed a restore proposal from factory_propose. History is never rewritten.",
      schema: RestoreSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
      handler: (input: unknown) => safely(async () => {
        ownerOnly();
        const { confirmationToken, message } = RestoreSchema.parse(input);
        const proposal = take(confirmationToken, "restore");
        if (proposal.type !== "restore") throw new ToolRefusal(TAKE_COPY.wrong_type);
        const outcome = await api.restore(proposal.kind, proposal.id, proposal.version, {
          author, baseVersion: proposal.baseVersion, ...(message ? { message } : {}),
        });
        if (!outcome.ok) return refuse(codeCopy(outcome.code));
        return data({ restored: { kind: proposal.kind, id: proposal.id, from: proposal.version, version: outcome.version } });
      }),
    },
    {
      name: "factory_employee_pin" as const,
      description: "Move an employee's pin for one of its roles to a saved version (\"move Rex to reviewer v2\"). New stages use the new version; running stages keep theirs.",
      schema: PinSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
      handler: (input: unknown) => safely(async () => {
        ownerOnly();
        const parsed = PinSchema.parse(input);
        const result = await api.pinEmployee(parsed);
        return result.ok ? data({ employee: result.employee }) : refuse(codeCopy(result.code));
      }),
    },
    {
      name: "factory_message" as const,
      description: "Send a message to a factory run (by runId or card key such as MOS-41) or directly to an employee. It reaches the working agent, or a short respond step when nothing is running.",
      schema: FactoryMessageSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      handler: (input: unknown) => safely(async () => {
        const { runId, employeeId, card, body, clientMessageId } = FactoryMessageSchema.parse(input);
        const target: FactoryMessageTarget = runId ? { runId } : employeeId ? { employeeId } : { card: card! };
        const result = await api.message({ target, body, clientMessageId, principal, chatId });
        return result.ok ? data({ messageId: result.messageId, duplicate: result.duplicate }) : refuse(codeCopy(result.code));
      }),
    },
  ];
  const allowed = new Set<string>(options.includeOwnerTools ? FACTORY_TOOL_NAMES : toolNamesFor(principal));
  return definitions.filter((definition) => allowed.has(definition.name));
}
