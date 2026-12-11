import { createMatrixClient, type ClientAuth } from "@matrix-os/client";
import type { StudioSpace } from "@matrix-os/contracts/studio";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createStudioSpacePageInlineActions } from "../../packages/ui/src/studio/shell/studio-space-inline-create.js";
import { createStudioSpacesController } from "../../packages/ui/src/studio/shell/studio-spaces.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { appOrigin } from "../../packages/platform/src/origins.js";
import { clearPlatformOperationHandlers } from "../../packages/platform/src/public-api/operation-handlers.js";
import { startStudioSpaces } from "../../packages/platform/src/studio-spaces/startup.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const owner = "user_space_editor";
const env = { ...process.env, MATRIX_FLAGS: "studio_v2,studio_v2_api" };
const origin = appOrigin(env);
const linkedProject = {
  folder: { computer: { kind: "native", deviceId: "c25c1b02-8e4a-474b-8652-9908a340c220", sshHost: null }, path: "/home/fixture/linked" },
} as const;
let db: PlatformDB;

beforeEach(async () => { db = await setupProxyRoutingTest(); });
afterEach(async () => {
  clearPlatformOperationHandlers();
  await cleanupProxyRoutingTest(db);
});

it("both host sessions create from the exact stored Space and read back the same owner record", async () => {
  startStudioSpaces(db);
  const app = createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: "platform-secret-123", env,
    clerkAuth: createClerkAuth({ verifyToken: async () => ({ sub: owner }) }),
  } as never);
  const clientFor = (auth: ClientAuth) => createMatrixClient({
    platformUrl: origin,
    auth,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      if (auth.kind === "session") {
        headers.set("cookie", "__session=space-web-fixture");
        headers.set("origin", origin);
        headers.set("sec-fetch-site", "same-origin");
      }
      return app.request(String(input), { ...init, headers });
    },
  }).studio.spaces;
  const web = clientFor({ kind: "session" });
  const electron = clientFor({ kind: "bearer", token: "space-electron-fixture" });
  const linked = await web.create({ requestId: "b6f1350d-5135-428b-a769-1cc6e3fcddde", name: "Linked", linkedProject });
  for (const [label, writer, reader] of [["Web", web, electron], ["Electron", electron, web]] as const) {
    const controller = createStudioSpacesController();
    controller.bind(owner, writer);
    try {
      await controller.refresh();
      const onCreated = vi.fn<(space: StudioSpace) => void>((space) => {
        expect(controller.getSnapshot().spaces).toContainEqual(space);
      });
      const resolve = createStudioSpacePageInlineActions({
        controller, authorityKey: label, folderAction: () => undefined, onCreated,
      });
      const action = resolve(`user:${linked.id}`).space;
      if (!action) throw new Error("Missing inline create for the persisted Space");
      const cancelled = new AbortController();
      cancelled.abort();
      await expect(action.mode.submit("Cancelled", action.place, cancelled.signal)).resolves.toMatchObject({ ok: false });
      await expect(action.mode.submit(`Created from ${label}`, action.place, new AbortController().signal)).resolves.toEqual({ ok: true });
      expect(onCreated).toHaveBeenCalledOnce();
      const record = onCreated.mock.calls[0]![0];
      expect(record.linkedProject).toEqual(linkedProject);
      expect(record.name).toBe(`Created from ${label}`);
      const { spaces } = await reader.list({});
      expect(spaces).toContainEqual(record);
      expect(spaces.some(({ name }) => name === "Cancelled")).toBe(false);
    } finally {
      controller.bind(null, null);
    }
  }
});
