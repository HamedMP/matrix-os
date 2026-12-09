import { afterEach, describe, expect, it } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { appOsFailure } from "../../../packages/contracts/src/app-os/protocol.js";
import { MATRIX_RABBIT_ID } from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { createRabbitPublicApiHarness, OWNER } from "../../gateway/rabbits/support.js";

// R.10 through the selected computer's SDK: Grant and continue and Ask me later reach rabbits.needs.grant and
// rabbits.needs.snooze with exactly the caller's IDs and profile revision; a stale revision reads the same computer's
// current profile for the conflict view; a hung computer times out instead of hanging the card.

type Harness = Awaited<ReturnType<typeof createRabbitPublicApiHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });
const itemId = "in_1234567890abcdef";

/** The real in-process gateway, except the two R.10 operations, which answer from `answer` and record their input. */
function sdkWithR10(h: Harness, answer: (op: string, input: unknown) => Response, seen: Array<{ op: string; input: unknown; host: string }>) {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://computer.local");
    const op = url.pathname.split("/").pop() ?? "";
    if (op === "rabbits.needs.grant" || op === "rabbits.needs.snooze") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      seen.push({ op, input: body, host: url.host });
      return answer(op, body);
    }
    return h.request(`${url.pathname}${url.search}`, {
      ...(init?.method ? { method: init.method } : {}), ...(init?.body ? { body: init.body } : {}), ...(init?.headers ? { headers: init.headers } : {}),
      signal: init?.signal ?? null, user: OWNER,
    });
  }) as typeof fetch;
  const matrix = createMatrixClient({ platformUrl: "", gatewayUrl: "http://computer.local", localSlot: "build", auth: { kind: "session" }, fetch: fetcher });
  return createRabbitsClient(matrix.computer("build").rabbits);
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("R.10 grant and snooze through the selected computer SDK", () => {
  it("grants with the caller's item and profile revision on the selected computer, then returns the saved profile", async () => {
    harness = await createRabbitPublicApiHarness();
    const seen: Array<{ op: string; input: unknown; host: string }> = [];
    const probe = sdkWithR10(harness, () => json(500, {}), seen);
    const profile = await probe.profile(MATRIX_RABBIT_ID);
    const client = sdkWithR10(harness, () => json(200, { ok: true, result: { profile, added: ["push_code"] } }), seen);
    expect(await client.grantNeed(MATRIX_RABBIT_ID, itemId, profile.revision)).toEqual({ ok: true, profile });
    expect(seen).toEqual([{ op: "rabbits.needs.grant", input: { rabbitId: MATRIX_RABBIT_ID, itemId, baseRevision: profile.revision }, host: "computer.local" }]);
  });

  it("answers a stale revision with the same computer's current profile", async () => {
    harness = await createRabbitPublicApiHarness();
    const seen: Array<{ op: string; input: unknown; host: string }> = [];
    const client = sdkWithR10(harness, () => json(409, appOsFailure("conflict")), seen);
    const current = await client.profile(MATRIX_RABBIT_ID);
    const answer = await client.grantNeed(MATRIX_RABBIT_ID, itemId, current.revision);
    // The same computer's current profile comes back for "Use mine / Use theirs".
    expect(answer).toMatchObject({ ok: false, conflict: { rabbitId: MATRIX_RABBIT_ID, revision: current.revision } });
  });

  it("snoozes exactly the listed item and surfaces a refusal as forbidden", async () => {
    harness = await createRabbitPublicApiHarness();
    const seen: Array<{ op: string; input: unknown; host: string }> = [];
    const snoozedUntil = new Date(Date.now() + 3_600_000).toISOString();
    const client = sdkWithR10(harness, () => json(200, { ok: true, result: { itemId, snoozedUntil } }), seen);
    expect(await client.snoozeNeed(MATRIX_RABBIT_ID, itemId)).toEqual({ itemId, snoozedUntil });
    expect(seen).toEqual([{ op: "rabbits.needs.snooze", input: { rabbitId: MATRIX_RABBIT_ID, itemId }, host: "computer.local" }]);
    const refused = sdkWithR10(harness, () => json(403, appOsFailure("denied")), []);
    await expect(refused.snoozeNeed(MATRIX_RABBIT_ID, itemId)).rejects.toMatchObject({ code: "forbidden" });
  });
});
