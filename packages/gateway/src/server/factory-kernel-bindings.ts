/**
 * The factory designer's in-process binding (spec 2730 "Factory designer"): the kernel's
 * factory tools call this API inside the main gateway, the same way kernel board tools
 * reach the project board. The principal comes from server-side auth; members only get
 * describe and message (the kernel filters the tools, this file refuses owner calls too).
 * Confirmation of proposals is enforced in the kernel tools.
 */
import {
  EmployeeIdSchema, FactoryError, FactorySlugSchema, RoleIdSchema, RunIdSchema,
  type FactoryFileKind, type FactoryIssue, type FactoryLiveEvent, type FileVersionSummary, type RoleTemplate,
} from "@matrix-os/contracts/factory";
import { diffLines } from "../factory/files/diff.js";
import { parseFactoryFile, parseRoleFile } from "../factory/files/parse.js";
import type { FactoryRegistry, FactorySaveResult } from "../factory/files/registry.js";
import type { EmployeeRoleRow, EmployeeRow, FactoryRepository } from "../factory/store/repository.js";
import type { ReceiveMessageInput, ReceiveMessageResult } from "../factory/threads/types.js";

// Structural copies of the kernel's `FactoryKernelBinding` (packages/kernel/src/tools/factory.ts),
// kept here until the kernel index exports the type.
export type FactoryPrincipal = { kind: "owner" | "member"; userId: string };
type Author = `chat:${string}`;
type FileChange = { kind: FactoryFileKind; id: string; content: string };
type DraftCheck = { ok: boolean; issues: FactoryIssue[]; baseVersion: number | null; diff: string };
type SaveOutcome = { ok: true; version: number } | { ok: false; code?: string; issues: FactoryIssue[] };
type MessageTarget = { runId: string } | { employeeId: string } | { card: string };

export interface FactoryKernelApi {
  overview(): Promise<unknown>;
  describe(target: { kind: FactoryFileKind | "employee"; id: string; version?: number }): Promise<unknown | null>;
  propose(change: FileChange, options?: { roleDrafts?: FileChange[] }): Promise<DraftCheck>;
  save(change: FileChange, options: { message: string; author: Author; baseVersion: number | null }): Promise<SaveOutcome>;
  history(kind: FactoryFileKind, id: string): Promise<FileVersionSummary[]>;
  diff(kind: FactoryFileKind, id: string, a: number, b: number): Promise<string | null>;
  previewRestore(kind: FactoryFileKind, id: string, version: number): Promise<DraftCheck | null>;
  restore(kind: FactoryFileKind, id: string, version: number, options: { author: Author; baseVersion: number | null; message?: string }): Promise<SaveOutcome>;
  pinEmployee(input: { employeeId: string; roleId: string; roleVersion: number }): Promise<{ ok: true; employee: unknown } | { ok: false; code: string }>;
  message(input: { target: MessageTarget; body: string; clientMessageId: string; principal: FactoryPrincipal; chatId: string }):
    Promise<{ ok: true; messageId: string; duplicate: boolean } | { ok: false; code: string }>;
}

export interface FactoryKernelBinding {
  api: FactoryKernelApi;
  principal: FactoryPrincipal;
  chatId: string;
  /** The canonical user turn the run executes; a retry of that turn keeps it. */
  turnId: string;
}

export interface FactoryKernelBindingDeps {
  registry: FactoryRegistry;
  repository: Pick<FactoryRepository, "getEmployee" | "listEmployees" | "listEmployeeRoles" | "pinEmployeeRole">;
  /** The thread service (owner C); null until conversation is wired, then messages are refused. */
  threads: { receiveMessage(input: ReceiveMessageInput): Promise<ReceiveMessageResult> } | null;
  /** The active run of a card (key such as MOS-41 or task id), or null. */
  resolveCardRun(card: string): Promise<string | null>;
  /** Project access for a member (spec 2689); owners skip it. */
  memberCanReach(userId: string, target: { runId: string } | { employeeId: string }): Promise<boolean>;
  /** Live events for Control Tower after a save or pin. */
  publish?: (event: FactoryLiveEvent) => void;
  now?: () => Date;
}

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);

function employeeView(row: EmployeeRow, roles: EmployeeRoleRow[]) {
  return {
    id: row.id, name: row.name, status: row.status, statusDetail: row.status_detail, local: row.local,
    accessSource: row.access_source, lastSeenAt: iso(row.last_seen_at), revision: row.revision,
    roles: roles.filter((role) => role.employee_id === row.id).map((role) => ({ roleId: role.role_id, roleVersion: role.role_version })),
  };
}

function outcome(result: FactorySaveResult): SaveOutcome {
  return result.ok ? { ok: true, version: result.version } : { ok: false, issues: result.issues, ...(result.code ? { code: result.code } : {}) };
}

function factoryCode(error: unknown): string {
  if (error instanceof FactoryError) return error.code;
  throw error;
}

export function createFactoryKernelApi(deps: FactoryKernelBindingDeps): FactoryKernelApi {
  const { registry, repository } = deps;
  const now = deps.now ?? (() => new Date());
  const filesUpdated = (kind: FactoryFileKind, id: string, version: number) =>
    deps.publish?.({ type: "files.updated", kind, id, version, at: now().toISOString() });

  async function current(kind: FactoryFileKind, id: string) {
    const detail = await registry.detail(kind, id);
    return { version: detail?.summary.version ?? null, content: detail?.summary.version ? detail.content : "" };
  }

  /** Check a factory draft against the saved roles overlaid with the role drafts of the same proposal. */
  async function checkWithRoleDrafts(change: FileChange, roleDrafts: FileChange[]): Promise<{ ok: boolean; issues: FactoryIssue[] }> {
    if (change.kind !== "factory" || roleDrafts.length === 0) return registry.check(change.kind, change.id, change.content);
    const roles = new Map<string, RoleTemplate>();
    const saved = await Promise.all((await registry.listRoles()).map((summary) => registry.getRole(summary.id)));
    for (const role of saved) if (role) roles.set(role.id, role.role);
    for (const draft of roleDrafts) {
      if (draft.kind !== "role") continue;
      // An invalid role draft is reported on its own file; the factory is checked without it.
      const parsed = parseRoleFile(draft.content, { expectedId: draft.id });
      if (parsed.ok) roles.set(draft.id, parsed.value);
    }
    const result = parseFactoryFile(change.content, { expectedId: change.id, roles });
    return result.ok ? { ok: true, issues: [] } : { ok: false, issues: result.issues };
  }

  return {
    async overview() {
      const [factories, roles, employees] = await Promise.all([registry.listFactories(), registry.listRoles(), repository.listEmployees()]);
      const pins = await repository.listEmployeeRoles(employees.map((row) => row.id));
      return { factories, roles, employees: employees.map((row) => employeeView(row, pins)) };
    },
    async describe({ kind, id, version }) {
      if (kind === "employee") {
        if (!EmployeeIdSchema.safeParse(id).success) return null;
        const row = await repository.getEmployee(id);
        return row ? { kind, employee: employeeView(row, await repository.listEmployeeRoles([id])) } : null;
      }
      if (!FactorySlugSchema.safeParse(id).success) return null;
      if (version !== undefined) {
        const served = kind === "factory" ? await registry.getFactory(id, version) : await registry.getRole(id, version);
        return served ? { kind, id, version: served.version, content: served.content } : null;
      }
      const detail = await registry.detail(kind, id);
      return detail ? { kind, ...detail } : null;
    },
    async propose(change, options) {
      const [checked, base] = await Promise.all([checkWithRoleDrafts(change, options?.roleDrafts ?? []), current(change.kind, change.id)]);
      const diff = diffLines(base.content, change.content, {
        a: base.version ? `${change.id} v${base.version}` : `${change.id} (new)`, b: `${change.id} draft`,
      });
      return { ok: checked.ok, issues: checked.issues, baseVersion: base.version, diff };
    },
    async save(change, options) {
      const save = change.kind === "factory" ? registry.saveFactory : registry.saveRole;
      const result = outcome(await save(change.id, change.content, options));
      if (result.ok) filesUpdated(change.kind, change.id, result.version);
      return result;
    },
    history: (kind, id) => registry.history(kind, id),
    diff: (kind, id, a, b) => registry.diff(kind, id, a, b),
    async previewRestore(kind, id, version) {
      const old = kind === "factory" ? await registry.getFactory(id, version) : await registry.getRole(id, version);
      if (!old) return null;
      const base = await current(kind, id);
      const checked = await registry.check(kind, id, old.content);
      const diff = diffLines(base.content, old.content, { a: `${id} v${base.version ?? 0}`, b: `${id} v${version}` });
      return { ok: checked.ok, issues: checked.issues, baseVersion: base.version, diff };
    },
    async restore(kind, id, version, options) {
      // The base check runs inside the registry's file lock, so a save between proposal and restore is refused.
      const result = outcome(await registry.restore(kind, id, version, options.author, options.message, { baseVersion: options.baseVersion }));
      if (result.ok) filesUpdated(kind, id, result.version);
      return result;
    },
    async pinEmployee({ employeeId, roleId, roleVersion }) {
      if (!EmployeeIdSchema.safeParse(employeeId).success || !RoleIdSchema.safeParse(roleId).success) return { ok: false, code: "not_found" };
      const row = await repository.getEmployee(employeeId);
      if (!row || row.retired_at) return { ok: false, code: "not_found" };
      const pins = await repository.listEmployeeRoles([employeeId]);
      if (!pins.some((pin) => pin.role_id === roleId)) return { ok: false, code: "role_not_held" };
      if (!(await registry.getRole(roleId, roleVersion))) return { ok: false, code: "version_not_found" };
      let updated: EmployeeRow;
      try {
        updated = await repository.pinEmployeeRole(employeeId, row.revision, roleId, roleVersion);
      } catch (error: unknown) {
        return { ok: false, code: factoryCode(error) };
      }
      deps.publish?.({ type: "employee.updated", employeeId, revision: updated.revision, at: now().toISOString() });
      return { ok: true, employee: employeeView(updated, await repository.listEmployeeRoles([employeeId])) };
    },
    async message({ target, body, clientMessageId, principal, chatId }) {
      if (!deps.threads) return { ok: false, code: "factory_unavailable" };
      let resolved: { runId: string } | { employeeId: string };
      if ("card" in target) {
        const runId = await deps.resolveCardRun(target.card);
        if (!runId) return { ok: false, code: "run_not_active" };
        resolved = { runId };
      } else resolved = target;
      if ("runId" in resolved && !RunIdSchema.safeParse(resolved.runId).success) return { ok: false, code: "not_found" };
      if ("employeeId" in resolved && !EmployeeIdSchema.safeParse(resolved.employeeId).success) return { ok: false, code: "not_found" };
      // A member outside the run's project sees the same answer as a missing run.
      if (principal.kind !== "owner" && !(await deps.memberCanReach(principal.userId, resolved))) return { ok: false, code: "not_found" };
      const received = await deps.threads.receiveMessage({
        ...resolved, channel: "chat", sourceId: `${chatId}:${clientMessageId}`,
        author: `user:${principal.userId}`, member: true, body,
      });
      return received.ok ? { ok: true, messageId: received.message.id, duplicate: received.duplicate } : { ok: false, code: received.code };
    },
  };
}

export type FactoryKernelBindings = (input: {
  owner: { type: string; ownerId: string };
  chatId: string;
  /**
   * The server's id of the user turn the run executes (the Chat turn, which a retry keeps).
   * Proposals are confirmed only in a later turn, so this must never be minted per run.
   */
  turnId: string;
  /** Set by the caller for a member's run; an owner's personal run defaults to the owner principal. */
  principal?: FactoryPrincipal;
}) => Promise<FactoryKernelBinding | null>;

/** Bindings for kernel chat runs on the main computer. */
export function createFactoryKernelBindings(deps: FactoryKernelBindingDeps): FactoryKernelBindings {
  const api = createFactoryKernelApi(deps);
  return async (input) => {
    const principal = input.principal ?? (input.owner.type === "personal" ? { kind: "owner" as const, userId: input.owner.ownerId } : null);
    if (!principal || !input.chatId || !input.turnId) return null;
    return { api, principal, chatId: input.chatId, turnId: input.turnId };
  };
}

/**
 * Chat adapters are composed before factory services start, so they get this stable
 * function and the factory binds it once. Until then, and on computers that are not the
 * main computer, no run has factory tools.
 */
export function createFactoryKernelAccess() {
  let bound: FactoryKernelBindings | null = null;
  return {
    bind(bindings: FactoryKernelBindings): void {
      if (bound) throw new Error("FactoryKernelAccessAlreadyBound");
      bound = bindings;
    },
    kernelBinding: (async (input) => (bound ? bound(input) : null)) satisfies FactoryKernelBindings,
  };
}
