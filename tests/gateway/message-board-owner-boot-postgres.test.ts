import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMessageBoardRoutes } from "../../packages/gateway/src/message-board/routes.js";
import {
  initializeOwnerDatabaseServices,
  type InitializeOwnerDatabaseOptions,
  type OwnerDatabaseServices,
} from "../../packages/gateway/src/startup/owner-database.js";
import { teardownOwnerDatabaseServices } from "../../packages/gateway/src/startup/owner-database-fallback.js";

const realDescribe = process.env.MATRIX_TEST_POSTGRES_URL ? describe : describe.skip;
const OWNER = "owner_board_boot_test";

// Fault detected (preview pr-3511): no test drove the real owner-database startup through to the
// board, so a board that failed to start on a fresh computer went unnoticed until a live check.
realDescribe("owner database startup brings up the message board (PostgreSQL)", () => {
  let admin: Pool;
  let databaseName: string;
  let databaseUrl: string;
  let homePath: string;
  let services: OwnerDatabaseServices | null = null;

  beforeEach(async () => {
    const url = new URL(process.env.MATRIX_TEST_POSTGRES_URL!);
    if (!url.pathname.toLowerCase().includes("test")) throw new Error("MATRIX_TEST_POSTGRES_URL must name a dedicated test database");
    admin = new Pool({ connectionString: url.href, max: 1 });
    databaseName = `test_owner_board_${randomUUID().replaceAll("-", "")}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    databaseUrl = url.href;
    homePath = await mkdtemp(join(tmpdir(), "owner-board-boot-test-"));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected external request in owner startup test"); }));
  });

  afterEach(async () => {
    if (services) await teardownOwnerDatabaseServices(services);
    services = null;
    if (admin) {
      if (databaseName) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
    if (homePath) await rm(homePath, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function initialize() {
    const unused = {} as never;
    const options: InitializeOwnerDatabaseOptions = {
      databaseUrl, homePath, collaborationConfig: null, initialFailureReason: null,
      providerSnapshotReader: unused, codingAgentProjectManager: unused, codingAgentWorktreeManager: unused,
      terminalWorkspaceRuntime: { listWorkspaces: async () => [] } as never,
      terminalRuntimeOwnerIds: [OWNER], projectOwnerToolOutput: unused, capture: () => undefined, runningVersion: "test",
      getCanonicalChatOrchestrator: () => null, rememberProvisionedAppSlug: () => undefined,
      logBestEffortFailure: (context, error) => { throw new Error(context, { cause: error }); },
    };
    const result = await initializeOwnerDatabaseServices(options);
    services = result.services;
    return result;
  }

  it("serves the board on a fresh owner database", async () => {
    await initialize();
    expect(services?.messageBoard).toBeTruthy();
    const board = services!.messageBoard!;
    const app = createMessageBoardRoutes({ service: board.service, tasks: board.tasks, hub: board.hub, resolveCaller: () => ({ ownerId: OWNER, actor: { id: `user:${OWNER}`, kind: "user", name: "Owner" } }) });
    const response = await app.request("/boards");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ boards: [expect.objectContaining({ name: "General", scope: "personal" })] });
  });

  it("keeps the rest of the owner database running and logs why when the board cannot start", async () => {
    const setup = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      // A real PostgreSQL event trigger rejects the board's migration table only.
      await setup.query(`CREATE FUNCTION reject_test_board_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT FROM pg_event_trigger_ddl_commands() WHERE object_identity = 'public.board_schema_migrations') THEN
            RAISE EXCEPTION 'Synthetic board migration failure';
          END IF;
        END $$;
        CREATE EVENT TRIGGER reject_test_board_ddl ON ddl_command_end
        WHEN TAG IN ('CREATE TABLE') EXECUTE FUNCTION reject_test_board_ddl()`);
    } finally {
      await setup.end();
    }
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await initialize();
    expect(services?.chatRepository).toBeTruthy();
    expect(services?.messageBoard).toBeNull();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[message-board] startup failed"), expect.stringContaining("Synthetic board migration failure"));
  });
});
