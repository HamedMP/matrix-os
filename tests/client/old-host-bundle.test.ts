import { describe, expect, it } from "vitest";
import { createMatrixClient, clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import { STUDIO_V2_FLAG_NAMES } from "@matrix-os/contracts/public-api";
import { exitCodeFor, API_EXIT_CODES } from "../../packages/sync-client/src/cli/commands/api";

it("decodes system.describe from a release before Team Chat sharing and defaults the flag off", async () => {
  const flags = Object.fromEntries(STUDIO_V2_FLAG_NAMES
    .filter((name) => name !== "team_chat_shares")
    .map((name) => [name, name === "studio_v2"]));
  const result = { apiVersion: 1, server: "gateway", version: "old", flagSource: "platform", flags, operations: [] };
  const client = createMatrixClient({
    platformUrl: "", gatewayUrl: "http://old", auth: { kind: "session" },
    fetch: async () => Response.json({ ok: true, result }),
  });
  await expect(client.describe()).resolves.toEqual({ ...result, flags: { ...flags, team_chat_shares: false } });
});

/** Spec 2773 E15: a computer on an older release has no /api/v1. */
describe("a computer without the public API", () => {
  it("answers update_required, not a generic failure", async () => {
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://old", auth: { kind: "session" },
      fetch: (async () => new Response("<html>Not found</html>", { status: 404, headers: { "content-type": "text/html" } })) as typeof fetch });
    const error = await client.system.describe({}).catch((e: unknown) => e);
    expect(isMatrixClientError(error) && error.code).toBe("update_required");
    expect(clientErrorMessage("update_required")).toBe("Update this computer to use this");
    expect(exitCodeFor("update_required")).toBe(API_EXIT_CODES.unavailable);
  });

  // Fault: a real not_found from a current computer reads as "update".
  it("keeps an API not_found as not_found", async () => {
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://new", auth: { kind: "session" },
      fetch: (async () => Response.json({ ok: false, error: { code: "not_found", message: "Not found" } }, { status: 404 })) as typeof fetch });
    const error = await client.system.describe({}).catch((e: unknown) => e);
    expect(isMatrixClientError(error) && error.code).toBe("not_found");
  });

  it("never takes update_required from a server", async () => {
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://x", auth: { kind: "session" },
      fetch: (async () => Response.json({ ok: false, error: { code: "update_required" } }, { status: 503 })) as typeof fetch });
    const error = await client.system.describe({}).catch((e: unknown) => e);
    expect(isMatrixClientError(error) && error.code).toBe("unavailable");
  });
});
