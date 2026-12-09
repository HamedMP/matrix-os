import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { expect, it } from "vitest";
import { computeNodeSigningMessage } from "@matrix-os/contracts/compute-nodes";
import { signedNetworkProof } from "../../../packages/platform/src/compute-nodes/network-signature.js";

it("binds the signed request to the enrolled public key, raw body, purpose, revision and time", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const binding = { owner: "owner_A", nodeId: randomUUID(), revision: 3,
    publicKey: publicKey.export({ format: "jwk" }).x! };
  const now = Date.now();
  const body = Buffer.from("{}");
  const nonce = randomBytes(16).toString("base64url");
  const path = "/api/compute-nodes/network/key";
  const bytes = computeNodeSigningMessage({ ownerId: binding.owner, nodeId: binding.nodeId, revision: 3,
    method: "POST", path, nonce, timestampMs: now, bodySha256: createHash("sha256").update(body).digest("hex") });
  const request = new Request("https://platform.example" + path, { method: "POST", headers: {
    "x-matrix-node-timestamp": String(now), "x-matrix-node-id": binding.nodeId, "x-matrix-node-nonce": nonce,
    "x-matrix-node-signature": sign(null, Buffer.from(bytes), privateKey).toString("base64url"),
  } });
  expect(signedNetworkProof(binding, request, body, now)).toEqual({ nonce, timestampMs: now, validUntil: new Date(now + 300_000) });
  for (const altered of [{ ...binding, owner: "owner_B" }, { ...binding, nodeId: randomUUID() }, { ...binding, revision: 4 }]) {
    expect(signedNetworkProof(altered, request, body, now)).toBeNull();
  }
  expect(signedNetworkProof(binding, request, Buffer.from("{ }"), now)).toBeNull();
  expect(signedNetworkProof(binding, request, body, now + 300_001)).toEqual({ error: "clock_skew", serverTimeMs: now + 300_001 });
  const wrongPath = new Request("https://platform.example/api/compute-nodes/heartbeat", request);
  expect(signedNetworkProof(binding, wrongPath, body, now)).toBeNull();
});
