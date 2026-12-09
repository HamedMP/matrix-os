import { createHash, createPublicKey, verify } from "node:crypto";
import { COMPUTE_NODE_CLOCK_SKEW_MS, COMPUTE_NODE_HEADERS, ComputeNodeSignedHeadersSchema, computeNodeSigningMessage } from "@matrix-os/contracts/compute-nodes";

type SigningNode = { owner: string; nodeId: string; publicKey: string; revision: number };

export function signedNetworkProof(node: SigningNode, request: Request, body: Uint8Array, now: number) {
  const url = new URL(request.url);
  const method = request.method;
  if ((method !== "POST" && method !== "DELETE") || url.search) return null;
  const get = (name: keyof typeof COMPUTE_NODE_HEADERS) => request.headers.get(COMPUTE_NODE_HEADERS[name]);
  const parsed = ComputeNodeSignedHeadersSchema.safeParse({
    nodeId: get("nodeId"), nonce: get("nonce"), signature: get("signature"), timestampMs: Number(get("timestamp")),
  });
  if (!parsed.success) return null;
  const { nodeId, signature, nonce, timestampMs } = parsed.data;
  if (nodeId !== node.nodeId) return null;
  const key = Buffer.from(node.publicKey, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== node.publicKey) return null;
  const message = computeNodeSigningMessage({ ownerId: node.owner, nodeId, revision: node.revision,
    nonce, timestampMs, method, path: url.pathname, bodySha256: createHash("sha256").update(body).digest("hex") });
  const publicKey = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: node.publicKey } });
  if (!verify(null, Buffer.from(message), publicKey, Buffer.from(signature, "base64url"))) return null;
  if (Math.abs(timestampMs - now) > COMPUTE_NODE_CLOCK_SKEW_MS) return { error: "clock_skew", serverTimeMs: now } as const;
  return { nonce, timestampMs, validUntil: new Date(timestampMs + COMPUTE_NODE_CLOCK_SKEW_MS) };
}
