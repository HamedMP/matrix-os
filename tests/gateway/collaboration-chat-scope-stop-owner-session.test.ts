/**
 * Spec 2789 §19 (ENG-767), frozen Stop contract: the owner signs Stop with the owner-runtime session
 * (the identity the create route uses). Fault detected: a lost Stop response that can never be
 * recovered because the authority bump ended the owner's old session, so the owner retries with a
 * fresh session and gets `unavailable` instead of the committed receipt.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COLLABORATION_DIRECT_PROTOCOL_VERSION, CollaborationScopeStopReceiptSchema } from "@matrix-os/contracts";
import { DirectReplayCache, DirectTicketVerifier } from "../../packages/gateway/src/collaboration/direct-auth.js";
import { requestSigningPayload, sha256Hex } from "../../packages/gateway/src/collaboration/direct-crypto.js";
import { OwnerRuntimeSessionService } from "../../packages/gateway/src/collaboration/owner-runtime-sessions.js";
import {
  ed25519PrivateKeyFromSeed, ed25519PublicKeyRaw, possessionPayload, proofKeyThumbprint,
  signEd25519, ticketSigningPayload,
} from "../../packages/platform/src/collaboration/ticket-crypto.js";
import {
  actors,
  createStopHarness,
  evidencePrecondition,
  now,
  organizationId,
  request,
  runtimeId,
  stopPath,
  type StopHarness,
} from "./collaboration-chat-scope-stop-support.js";

const platformKey = ed25519PrivateKeyFromSeed(Buffer.alloc(32, 23).toString("base64url"));
const clientKey = generateKeyPairSync("ed25519");
const clientPublicKey = ed25519PublicKeyRaw(clientKey.publicKey);

describe("Stop sharing through the owner-runtime session", () => {
  let harness: StopHarness;
  let ownerSessions: OwnerRuntimeSessionService;

  beforeEach(async () => {
    const verifier = new DirectTicketVerifier({
      runtimeId,
      platformKeys: () => [{ keyId: "platform-1", algorithm: "ed25519", publicKey: ed25519PublicKeyRaw(platformKey) }],
      controlFresh: () => true, allowedClientOrigins: ["https://app.matrix-os.com"],
      replay: new DirectReplayCache({ now: () => now }), now: () => now,
    });
    ownerSessions = new OwnerRuntimeSessionService({
      verifier, ownerId: actors.owner, runtimeId, organizationPrecondition: evidencePrecondition, now: () => now,
      runtimeGeneration: () => 4,
    });
    harness = await createStopHarness({ routeOptions: () => ({ ownerRuntimeSessions: ownerSessions }) });
  });

  afterEach(async () => {
    await ownerSessions.shutdown();
    await harness.close();
  });

  async function openOwnerSession(actorId: string = actors.owner): Promise<string> {
    const ticket = {
      protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION, ticketId: randomUUID(), nonce: randomUUID().replaceAll("-", ""),
      actorId, organizationId, resource: { kind: "owner_runtime" }, purpose: "owner_runtime",
      runtime: { runtimeId, authorityGeneration: 4 }, proofKeyThumbprint: proofKeyThumbprint(clientPublicKey),
      maxActions: 100, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 30_000).toISOString(),
    };
    return (await ownerSessions.create({
      clientRequestId: randomUUID(),
      signedTicket: { ticket, keyId: "platform-1", signature: signEd25519(platformKey, ticketSigningPayload(ticket)) },
      proofPublicKey: clientPublicKey,
      possession: signEd25519(clientKey.privateKey, possessionPayload({ ticketNonce: ticket.nonce, purpose: "owner_runtime" })),
      clientOrigin: "https://app.matrix-os.com",
    })).id;
  }

  function sessionStop(sessionId: string, body: unknown): Promise<Response> {
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const signature = {
      protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION, sessionId, method: "POST", path: stopPath, query: "",
      bodyDigest: sha256Hex(bytes), conditionalHeadersDigest: sha256Hex(new Uint8Array()),
      nonce: randomUUID().replaceAll("-", ""), issuedAt: now.toISOString(),
    };
    return harness.app.request(stopPath, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-matrix-collaboration-session": sessionId,
        "x-matrix-collaboration-request": Buffer.from(JSON.stringify({
          signature, proof: signEd25519(clientKey.privateKey, requestSigningPayload(signature)),
        })).toString("base64url"),
      },
      body: new TextDecoder().decode(bytes),
    });
  }

  it("returns the committed receipt to a fresh session after the original session ended", async () => {
    const body = { clientRequestId: request(40), expectedRevision: "1" };
    const firstSession = await openOwnerSession();
    const committed = await sessionStop(firstSession, body);
    expect(committed.status).toBe(200);
    const receipt = CollaborationScopeStopReceiptSchema.parse(await committed.json());
    expect(receipt.scope).toMatchObject({ lifecycle: "private", authorityGeneration: "2" });

    // The response was lost and the owner's session is gone; a fresh session replays the same request.
    ownerSessions.close(firstSession);
    expect((await sessionStop(firstSession, body)).status).toBeGreaterThanOrEqual(400);
    const freshSession = await openOwnerSession();
    const replay = await sessionStop(freshSession, body);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(receipt);
    expect(await harness.fixture.db.selectFrom("collaboration_audit").select("action")
      .where("action", "=", "scope.sharing_stopped").execute()).toHaveLength(1);

    const other = await sessionStop(freshSession, { clientRequestId: request(41), expectedRevision: "2" });
    expect(other.status).toBe(409);
    expect(await other.json()).toEqual({ error: "Collaboration state changed", code: "already_stopped" });
  });

  it("refuses a session for an organization other than the scope's", async () => {
    const ticket = {
      protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION, ticketId: randomUUID(), nonce: randomUUID().replaceAll("-", ""),
      actorId: actors.owner, organizationId: "org_other_company", resource: { kind: "owner_runtime" }, purpose: "owner_runtime",
      runtime: { runtimeId, authorityGeneration: 4 }, proofKeyThumbprint: proofKeyThumbprint(clientPublicKey),
      maxActions: 100, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 30_000).toISOString(),
    };
    const session = (await ownerSessions.create({
      clientRequestId: randomUUID(),
      signedTicket: { ticket, keyId: "platform-1", signature: signEd25519(platformKey, ticketSigningPayload(ticket)) },
      proofPublicKey: clientPublicKey,
      possession: signEd25519(clientKey.privateKey, possessionPayload({ ticketNonce: ticket.nonce, purpose: "owner_runtime" })),
      clientOrigin: "https://app.matrix-os.com",
    })).id;
    const refused = await sessionStop(session, { clientRequestId: request(42), expectedRevision: "1" });
    expect(refused.status).toBe(404);
    expect((await harness.fixture.db.selectFrom("collaboration_scopes").select("lifecycle")
      .executeTakeFirstOrThrow()).lifecycle).toBe("shared");
  });
});
