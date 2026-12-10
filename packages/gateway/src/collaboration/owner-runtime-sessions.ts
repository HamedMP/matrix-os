/** Scope-free direct identity for initial Share and exact private-project setup routes. */
import { randomUUID } from "node:crypto";
import {
  COLLABORATION_DIRECT_LIMITS, COLLABORATION_DIRECT_PROTOCOL_VERSION,
  CollaborationDirectRequestSignatureSchema, CollaborationOwnerRuntimeSessionRequestSchema,
  CollaborationOwnerRuntimeSessionSchema, type CollaborationOwnerRuntimeSession,
} from "@matrix-os/contracts";
import { CollaborationAuthorizationError } from "./authority-error.js";
import { DirectAuthError, type DirectTicketVerifier } from "./direct-auth.js";
import { requestSigningPayload, sha256Hex, verifyEd25519 } from "./direct-crypto.js";
import type { OrganizationPrecondition } from "./organization-precondition.js";

const SESSION_TTL_MS = COLLABORATION_DIRECT_LIMITS.identitySessionTtlSeconds * 1_000;
const EVIDENCE_TTL_MS = COLLABORATION_DIRECT_LIMITS.organizationEvidenceTtlSeconds * 1_000;
const REQUEST_WINDOW_MS = COLLABORATION_DIRECT_LIMITS.ticketTtlSeconds * 1_000;
const SKEW_MS = COLLABORATION_DIRECT_LIMITS.clockSkewSeconds * 1_000;
const MAX_SESSIONS = 256;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const RUNTIME_PATH = new RegExp(`^/api/collaboration/runtimes/((?:[A-Za-z0-9:_-]|%3[Aa]){1,128})/(catalog/(?:lookup|resolve|${UUID}/reauthorization/(?:inspect|confirm))|scopes/preflight|scopes)$`);
const OWNER_PROJECT_PATH = new RegExp(`^/api/collaboration/scopes/(${UUID})(?:/(members|project/inventory|project/confirm|grants|grants/${UUID}|stop))?$`);

/** The verbs each private-project setup route accepts; anything else is refused before the signature is read. */
function ownerProjectMethodAllowed(route: string | undefined, method: OwnerRuntimeRequest["method"]): boolean {
  if (route === "project/confirm") return method === "POST";
  // Spec 2789 §19: the owner's Stop sharing for a standalone Chat takes this runtime-bound session.
  if (route === "stop") return method === "POST";
  // Choosing who gets access before sharing: list and create grants, then change or revoke one.
  if (route === "grants") return method === "GET" || method === "POST";
  if (route?.startsWith("grants/")) return method === "PATCH" || method === "DELETE";
  return method === "GET";
}

interface SessionRecord {
  session: CollaborationOwnerRuntimeSession;
  proofPublicKey: string;
  actionsRemaining: number;
}

export interface OwnerRuntimeRequest {
  sessionId: string;
  signature: unknown;
  proof: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  query: string;
  body: Uint8Array;
  /** Digest of a revoke's expected-revision headers; absent means the request carries none. */
  conditionalHeadersDigest?: string;
}

export class OwnerRuntimeSessionService {
  private readonly now: () => Date;
  private readonly sessions = new Map<string, SessionRecord>();
  private closed = false;

  constructor(private readonly options: {
    verifier: DirectTicketVerifier;
    ownerId: string;
    runtimeId: string;
    /** Current registration generation while control is fresh; null fails closed. Distinct from each scope's authority generation. */
    runtimeGeneration(): number | null;
    organizationPrecondition: OrganizationPrecondition;
    now?: () => Date;
  }) {
    this.now = options.now ?? (() => new Date());
  }

  async create(request: unknown): Promise<CollaborationOwnerRuntimeSession> {
    if (this.closed) throw unavailable();
    const parsed = CollaborationOwnerRuntimeSessionRequestSchema.safeParse(request);
    if (!parsed.success) throw new DirectAuthError("invalid_ticket", "Owner runtime session request is invalid");
    const ticket = this.options.verifier.verifyOwnerRuntimeTicket(parsed.data.signedTicket);
    this.options.verifier.requireClientOrigin(parsed.data.clientOrigin);
    this.options.verifier.verifyPossession({ ticket, proofPublicKey: parsed.data.proofPublicKey, possession: parsed.data.possession });
    if (ticket.actorId !== this.options.ownerId || ticket.runtime.runtimeId !== this.options.verifier.runtimeId()) throw denied();
    this.requireRuntimeGeneration(ticket.runtime.authorityGeneration);
    const evidenceExpiresAt = await this.requireMembership(ticket.organizationId, ticket.actorId);
    this.requireRuntimeGeneration(ticket.runtime.authorityGeneration);
    this.options.verifier.consume(ticket);
    this.sweep();
    if (this.sessions.size >= MAX_SESSIONS) throw new DirectAuthError("limit", "Too many owner runtime sessions");
    const issuedAt = this.now();
    const session = CollaborationOwnerRuntimeSessionSchema.parse({
      protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION,
      id: randomUUID(), actorId: ticket.actorId, organizationId: ticket.organizationId,
      runtimeId: ticket.runtime.runtimeId, authorityGeneration: ticket.runtime.authorityGeneration,
      purpose: "owner_runtime", proofKeyThumbprint: ticket.proofKeyThumbprint,
      issuedAt: issuedAt.toISOString(), expiresAt: new Date(issuedAt.getTime() + SESSION_TTL_MS).toISOString(),
      evidenceExpiresAt: new Date(Math.min(evidenceExpiresAt, issuedAt.getTime() + EVIDENCE_TTL_MS)).toISOString(),
      renewAfter: new Date(issuedAt.getTime() + SESSION_TTL_MS - 60_000).toISOString(),
    });
    this.sessions.set(session.id, { session, proofPublicKey: parsed.data.proofPublicKey, actionsRemaining: ticket.maxActions });
    return session;
  }

  async authenticate(input: OwnerRuntimeRequest): Promise<CollaborationOwnerRuntimeSession> {
    if (this.closed) throw unavailable();
    const record = this.sessions.get(input.sessionId);
    if (!record || Date.parse(record.session.expiresAt) <= this.now().getTime()) {
      if (record) this.sessions.delete(input.sessionId);
      throw new DirectAuthError("expired", "Session is not active");
    }
    const runtimeRoute = RUNTIME_PATH.exec(input.path);
    const projectRoute = OWNER_PROJECT_PATH.exec(input.path);
    const runtimeAllowed = runtimeRoute && runtimeRoute[1]!.replace(/%3[aA]/g, ":") === this.options.runtimeId && input.method === "POST";
    const projectAllowed = projectRoute && ownerProjectMethodAllowed(projectRoute[2], input.method);
    if ((!runtimeAllowed && !projectAllowed) || input.query) throw denied();
    const parsed = CollaborationDirectRequestSignatureSchema.safeParse(input.signature);
    if (!parsed.success || parsed.data.sessionId !== input.sessionId) throw invalidSignature();
    const signature = parsed.data;
    const current = this.now().getTime();
    const issuedAt = Date.parse(signature.issuedAt);
    if (issuedAt > current + SKEW_MS || current - issuedAt > REQUEST_WINDOW_MS
      || signature.method !== input.method || signature.path !== input.path || signature.query !== input.query
      || signature.bodyDigest !== sha256Hex(input.body)
      || signature.conditionalHeadersDigest !== (input.conditionalHeadersDigest ?? sha256Hex(new Uint8Array()))
      || !verifyEd25519(record.proofPublicKey, requestSigningPayload(signature), input.proof)) throw invalidSignature();
    this.options.verifier.admitRequestNonce(record.session.id, signature.nonce, issuedAt + REQUEST_WINDOW_MS + SKEW_MS);
    try {
      this.requireRuntimeGeneration(record.session.authorityGeneration);
      const evidenceExpiresAt = await this.requireMembership(record.session.organizationId, record.session.actorId);
      this.requireRuntimeGeneration(record.session.authorityGeneration);
      record.session = { ...record.session, evidenceExpiresAt: new Date(Math.min(evidenceExpiresAt, Date.parse(record.session.expiresAt))).toISOString() };
    } catch (error: unknown) {
      this.sessions.delete(record.session.id);
      throw error;
    }
    // Exhausting the ticket budget ends the session rather than throttling the caller. The record
    // is already gone, so the refusal has to be the same one a later request meets: the renewable
    // code the client answers with one fresh ticket, not a capacity refusal it reports as
    // unavailable in the middle of a setup step.
    if (record.actionsRemaining <= 0) {
      this.sessions.delete(record.session.id);
      throw new DirectAuthError("expired", "Session is not active");
    }
    record.actionsRemaining -= 1;
    return { ...record.session };
  }

  close(sessionId: string): void { this.sessions.delete(sessionId); }

  sweep(): void {
    const current = this.now().getTime();
    for (const [id, record] of this.sessions) if (Date.parse(record.session.expiresAt) <= current) this.sessions.delete(id);
  }

  async shutdown(): Promise<void> { this.closed = true; this.sessions.clear(); }

  private requireRuntimeGeneration(expected: number): void {
    const current = this.options.runtimeGeneration();
    if (typeof current !== "number" || !Number.isSafeInteger(current) || current < 1) throw unavailable();
    if (current !== expected) throw new DirectAuthError("expired", "Session is not active");
  }

  private async requireMembership(organizationId: string, actorId: string): Promise<number> {
    try {
      const evidence = await this.options.organizationPrecondition.require({ organizationId, actorId });
      const expiresAt = Date.parse(evidence.expiresAt);
      return Number.isFinite(expiresAt) ? expiresAt : this.now().getTime() + EVIDENCE_TTL_MS;
    } catch (error: unknown) {
      if (error instanceof CollaborationAuthorizationError) {
        throw new DirectAuthError(error.code === "unavailable" ? "unavailable" : "denied", "Owner runtime membership is required");
      }
      throw error;
    }
  }
}

function denied(): DirectAuthError { return new DirectAuthError("denied", "Owner runtime access is required"); }
function unavailable(): DirectAuthError { return new DirectAuthError("unavailable", "Owner runtime sessions are unavailable"); }
function invalidSignature(): DirectAuthError { return new DirectAuthError("invalid_signature", "Request proof is invalid"); }
