import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcademyError } from "../../../packages/gateway/src/academy/errors.js";
import { registerAcademyOperations, type AcademyServices } from "../../../packages/gateway/src/academy/operations.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";

const OWNER = "user_owner";

// Fault detected: SDK, CLI or MCP callers reach Academy without the flag or owner gate, or a typed
// Academy failure leaks as something other than an App OS code.
describe("academy.* App OS operations", () => {
  let enabled = true;
  let services: AcademyServices | null;
  const call = (operation: string, input: unknown, userId = OWNER) =>
    createOperationHandlerLookup({ isEnabled: async (flag) => enabled && flag === "studio_v2_academy" })(operation as never)!({ userId, source: "jwt" } as never, input);

  beforeEach(() => {
    enabled = true;
    services = {
      core: { listTracks: vi.fn(async () => []), getSettings: vi.fn(async () => ({ tutorEnabled: true, contributeToTeam: true, revision: 0 })) },
      runs: {
        start: vi.fn(async () => { throw new AcademyError("worktree_failed"); }),
        check: vi.fn(async () => { throw new AcademyError("conflict"); }),
        discard: vi.fn(async () => { throw new Error("disk exploded at /home/matrix/secret"); }),
      },
      certificates: { publish: vi.fn(async () => { throw new AcademyError("publish_failed"); }) },
    } as unknown as AcademyServices;
    clearOperationHandlers();
    registerAcademyOperations({ services: async () => services, ownerIds: [OWNER] });
  });
  afterEach(() => clearOperationHandlers());

  it("serves the owner, refuses everyone else and is unavailable with the flag off or no database", async () => {
    expect(await call("academy.tracks.list", {})).toEqual({ ok: true, result: { tracks: [] } });
    expect(await call("academy.settings.get", {}, "someone_else")).toMatchObject({ ok: false, error: { code: "not_found" } });
    enabled = false;
    expect(await call("academy.settings.get", {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
    enabled = true;
    services = null;
    expect(await call("academy.settings.get", {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("maps Academy failures to App OS codes and never leaks raw errors", async () => {
    expect(await call("academy.lessons.start", { lessonId: "a-l1", computerId: "local", project: null })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await call("academy.runs.check", { runId: "r" })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await call("academy.certificates.publish", { id: "c" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const failed = await call("academy.runs.discard", { runId: "r" });
    expect(failed).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(JSON.stringify(failed)).not.toContain("/home/matrix");
  });
});
