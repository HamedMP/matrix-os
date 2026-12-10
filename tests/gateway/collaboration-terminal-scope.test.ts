import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import {
  CollaborationTerminalAdapter,
  CollaborationTerminalAdapterError,
} from "../../packages/gateway/src/collaboration/terminal-adapter.js";
import { CollaborationRepository } from "../../packages/gateway/src/collaboration/repository.js";
import {
  collaborationActors,
  collaborationIds,
  createCollaborationTestDatabase,
  createRealCollaborationTestDatabase,
  type CollaborationTestDatabase,
} from "./collaboration-test-support.js";

const now = "2026-09-11T12:00:00.000Z";
const terminalId = "terminal_release";
const incarnation = `terminal-${"a".repeat(32)}`;
const confirmationSecret = "0123456789abcdef0123456789abcdef";

describe("CollaborationTerminalAdapter scope binding", () => {
  let fixture: CollaborationTestDatabase;
  let session: Record<string, unknown>;
  let registry: ReturnType<typeof registryFixture>;
  let runtime: ReturnType<typeof runtimeFixture>;
  let adapter: CollaborationTerminalAdapter;

  beforeEach(async () => {
    fixture = process.env.MATRIX_TEST_POSTGRES_URL
      ? await createRealCollaborationTestDatabase()
      : await createCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    session = eligibleSession();
    registry = registryFixture(() => session);
    runtime = runtimeFixture();
    adapter = new CollaborationTerminalAdapter({
      repository: new CollaborationRepository(fixture.db, { now: () => new Date(now) }),
      registry,
      runtime,
      runtimeId: collaborationIds.runtime,
      executionEligibility: {
        profileId: "scope-runtime-terminal-v1",
        profileVersion: 1,
        profileDigest: "c".repeat(64),
        adapterId: "terminal",
        harnessVersion: "1.0.0",
      },
      preflightSecret: confirmationSecret,
      now: () => new Date(now),
      createScopeId: () => collaborationIds.scope,
    });
  });

  afterEach(async () => {
    await fixture.destroy();
  });

  it("leaves an unrestricted existing terminal intact and ineligible", async () => {
    delete session.creatorActorId;
    delete session.sessionIncarnation;
    delete session.executionGeneration;
    delete session.sharedControlMode;

    await expect(adapter.preflight({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
    })).resolves.toEqual({ eligible: false, reason: "unsupported", resourceRevision: 0 });
    expect(registry.bindCollaboration).not.toHaveBeenCalled();
    expect(registry.create).not.toHaveBeenCalled();
    expect(registry.delete).not.toHaveBeenCalled();
  });

  it("does not issue a share confirmation for the replacement of the pane selected in Studio", async () => {
    const expectedTerminalIncarnation = `ti_${"a".repeat(32)}`;
    session.canonicalTabIncarnation = `ti_${"b".repeat(32)}`;
    const target = { ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId, expectedTerminalIncarnation };
    await expect(adapter.preflight(target)).rejects.toMatchObject({ code: "conflict" });
    expect(registry.bindCollaboration).not.toHaveBeenCalled();
    await expect(adapter.preflight({ ...target, expectedTerminalIncarnation: String(session.canonicalTabIncarnation) }))
      .resolves.toMatchObject({ eligible: true, confirmationToken: expect.any(String) });
  });

  it("activates one standalone scope for the exact running incarnation", async () => {
    // No recorded owner decision: the bind withholds Contributor control.
    delete session.contributorControl;
    const preflight = await adapter.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId });
    expect(preflight).toMatchObject({ eligible: true, resourceRevision: 4 });

    const scope = await adapter.shareTerminal({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
      clientRequestId: "50000000-0000-4000-8000-000000000020",
      payloadHash: "a".repeat(64),
      expectedResourceRevision: 4,
      confirmationToken: preflight.confirmationToken!,
    });
    expect(scope).toMatchObject({
      id: collaborationIds.scope,
      kind: "terminal",
      resourceId: terminalId,
      lifecycle: "shared",
      revision: 1,
      authEpoch: 1,
    });
    expect(registry.bindCollaboration).toHaveBeenCalledWith(terminalId, {
      scopeId: collaborationIds.scope,
      sessionIncarnation: incarnation,
      executionGeneration: 4,
      contributorControl: false,
    });
    const persisted = await fixture.db.selectFrom("collaboration_scopes")
      .select(["execution_generation", "execution_eligibility"])
      .where("id", "=", collaborationIds.scope).executeTakeFirstOrThrow();
    expect({ ...persisted, execution_generation: Number(persisted.execution_generation) }).toMatchObject({
      execution_generation: 4,
      execution_eligibility: { profileId: "scope-runtime-terminal-v1" },
    });
    await expect(adapter.preflight({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
    })).resolves.toMatchObject({
      existingScopeId: collaborationIds.scope,
      existingLifecycle: "shared",
    });
  });

  it("records the owner's Contributor-control decision on the exact bound incarnation", async () => {
    const preflight = await adapter.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId });
    await adapter.shareTerminal({
      ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId,
      clientRequestId: "50000000-0000-4000-8000-000000000030", payloadHash: "a".repeat(64),
      expectedResourceRevision: 4, confirmationToken: preflight.confirmationToken!,
    });
    await expect(adapter.get(collaborationIds.scope, terminalId)).resolves.toMatchObject({ taskProfile: "host_shell", contributorControl: false });
    await adapter.setContributorControl({
      scopeId: collaborationIds.scope, terminalId, incarnation, ownerId: collaborationActors.owner, contributorControl: true,
    });
    expect(registry.setContributorControl).toHaveBeenCalledWith(terminalId, {
      scopeId: collaborationIds.scope, sessionIncarnation: incarnation, ownerId: collaborationActors.owner, contributorControl: true,
    });
    await expect(adapter.get(collaborationIds.scope, terminalId)).resolves.toMatchObject({ contributorControl: true });
    // A stale incarnation never flips the setting.
    await expect(adapter.setContributorControl({
      scopeId: collaborationIds.scope, terminalId, incarnation: `terminal-${"b".repeat(32)}`, ownerId: collaborationActors.owner, contributorControl: false,
    })).rejects.toMatchObject({ code: "conflict" });
    await expect(adapter.get(collaborationIds.scope, terminalId)).resolves.toMatchObject({ contributorControl: true });
  });

  it("reopens the same shared terminal scope with a new actor-scoped request", async () => {
    const firstPreflight = await adapter.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId });
    const first = await adapter.shareTerminal({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
      clientRequestId: "50000000-0000-4000-8000-000000000020",
      payloadHash: "a".repeat(64),
      expectedResourceRevision: 4,
      confirmationToken: firstPreflight.confirmationToken!,
    });
    const nextPreflight = await adapter.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId });
    expect(nextPreflight).toMatchObject({
      eligible: true,
      resourceRevision: 4,
      existingScopeId: first.id,
      existingLifecycle: "shared",
    });
    const reopened = await adapter.shareTerminal({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
      clientRequestId: "50000000-0000-4000-8000-000000000021",
      payloadHash: "b".repeat(64),
      expectedResourceRevision: 4,
      confirmationToken: nextPreflight.confirmationToken!,
    });
    expect(reopened.id).toBe(first.id);
    expect(registry.bindCollaboration).toHaveBeenCalledTimes(1);
    expect(await fixture.db.selectFrom("collaboration_operations")
      .select("client_request_id").where("scope_id", "=", first.id).execute()).toHaveLength(2);
  });

  it("rejects an incarnation change after confirmation without replacing the process", async () => {
    const preflight = await adapter.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId });
    session = { ...session, sessionIncarnation: `terminal-${"b".repeat(32)}` };

    await expect(adapter.shareTerminal({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
      clientRequestId: "50000000-0000-4000-8000-000000000020",
      payloadHash: "a".repeat(64),
      expectedResourceRevision: 4,
      confirmationToken: preflight.confirmationToken!,
    })).rejects.toMatchObject({ code: "conflict" });
    expect(registry.bindCollaboration).not.toHaveBeenCalled();
    expect(registry.create).not.toHaveBeenCalled();
    expect(registry.delete).not.toHaveBeenCalled();
  });

  it("does not expose a private database orphan when registry binding fails", async () => {
    const preflight = await adapter.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId });
    registry.bindCollaboration.mockRejectedValueOnce(new Error("registry unavailable"));

    await expect(adapter.shareTerminal({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
      clientRequestId: "50000000-0000-4000-8000-000000000020",
      payloadHash: "a".repeat(64),
      expectedResourceRevision: 4,
      confirmationToken: preflight.confirmationToken!,
    })).rejects.toBeInstanceOf(CollaborationTerminalAdapterError);
    const scope = await fixture.db.selectFrom("collaboration_scopes").select("lifecycle")
      .where("id", "=", collaborationIds.scope).executeTakeFirstOrThrow();
    expect(scope.lifecycle).toBe("private");
  });

  it("rejects a terminal already bound to another collaboration scope", async () => {
    session = {
      ...session,
      collaborationScopeId: "10000000-0000-4000-8000-000000000099",
      sharedControlMode: "shared",
    };
    await expect(adapter.preflight({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
    })).resolves.toEqual({ eligible: false, reason: "unsupported", resourceRevision: 4 });
  });

  it("revalidates control after the asynchronous binding lookup before runtime input", async () => {
    sessionBinding(session, collaborationIds.scope);
    let releaseLookup: (() => void) | undefined;
    const lookupBlocked = new Promise<void>((resolve) => { releaseLookup = resolve; });
    let lookupStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { lookupStarted = resolve; });
    registry.get.mockImplementationOnce(async () => {
      lookupStarted?.();
      await lookupBlocked;
      return session;
    });
    const revalidate = vi.fn(async () => {
      throw new Error("stale lease");
    });

    const pending = adapter.input({
      scopeId: collaborationIds.scope,
      terminalId,
      incarnation,
      actorId: collaborationActors.editor,
      connectionId: "connection_editor",
      leaseEpoch: 1,
      data: "blocked\n",
      revalidate,
    });
    await started;
    releaseLookup?.();

    await expect(pending).rejects.toThrow("stale lease");
    expect(revalidate).toHaveBeenCalledOnce();
    expect(runtime.input).not.toHaveBeenCalled();
  });

  it("repairs a private database scope whose failed rollback left the registry bound", async () => {
    const preflight = await adapter.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId });
    registry.bindCollaboration.mockImplementationOnce(async (_name: string, input: { scopeId: string }) => {
      sessionBinding(session, input.scopeId);
      vi.spyOn(fixture.db, "transaction").mockReturnValueOnce({
        execute: async () => {
          throw new Error("activation failed");
        },
      } as ReturnType<typeof fixture.db.transaction>);
      return session;
    });
    registry.unbindCollaboration.mockRejectedValueOnce(new Error("rollback unavailable"));

    await expect(adapter.shareTerminal({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      terminalId,
      clientRequestId: "50000000-0000-4000-8000-000000000020",
      payloadHash: "a".repeat(64),
      expectedResourceRevision: 4,
      confirmationToken: preflight.confirmationToken!,
    })).rejects.toThrow("activation failed");
    expect(session.sharedControlMode).toBe("shared");

    await expect(adapter.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", terminalId }))
      .resolves.toMatchObject({ eligible: true, resourceRevision: 4 });
    expect(registry.unbindCollaboration).toHaveBeenCalledTimes(2);
    expect(session.sharedControlMode).toBe("eligible");
    expect(session.collaborationScopeId).toBeUndefined();
  });
});

function eligibleSession() {
  return {
    name: terminalId,
    status: "active",
    createdAt: now,
    incarnationVerified: true,
    creatorActorId: collaborationActors.owner,
    sessionIncarnation: incarnation,
    executionGeneration: 4,
    sharedControlMode: "eligible",
  };
}

function registryFixture(readSession: () => Record<string, unknown>) {
  return {
    get: vi.fn(async () => readSession()),
    create: vi.fn(async () => readSession()),
    delete: vi.fn(async () => undefined),
    bindCollaboration: vi.fn(async (_name: string, input: { scopeId: string }) => {
      sessionBinding(readSession(), input.scopeId);
      return readSession();
    }),
    unbindCollaboration: vi.fn(async () => {
      delete readSession().collaborationScopeId;
      readSession().sharedControlMode = "eligible";
    }),
    setContributorControl: vi.fn(async (_name: string, input: { contributorControl: boolean }) => {
      readSession().contributorControl = input.contributorControl;
      return readSession();
    }),
  };
}

function sessionBinding(value: Record<string, unknown>, scopeId: string) {
  value.collaborationScopeId = scopeId;
  value.sharedControlMode = "shared";
}

function runtimeFixture() {
  return {
    input: vi.fn(async () => undefined),
    paste: vi.fn(async () => undefined),
    resize: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
  };
}
