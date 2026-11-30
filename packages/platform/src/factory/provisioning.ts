/**
 * `POST /api/auth/factory/computers` (spec 2730 "Platform pieces" 6): hire an
 * AI Employee's computer. Clerk session or Electron Desktop device bearer
 * only, never a runtime token. Owners the `software-factory` flag allows
 * only (see access.ts). A new runtime slot of class `factory` on a ≥ 16 GB
 * size class with `claude-code` and `codex`. The owner lock, the idempotency
 * record, the cap (default 3, separate from `maxRuntimeSlots`) and the
 * inserts share one transaction, behind the account-deletion admission check.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  FACTORY_LIMITS, FACTORY_RUNTIME_HEADERS, FactoryComputerRequestSchema, PLATFORM_FACTORY_PATHS, factoryErrorBody,
} from "@matrix-os/contracts/factory";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import {
  insertUserMachine, lockUserMachineProvisioning, type PlatformDB, type UserMachineProvisioningClass,
} from "../db.js";
import { AccountDeletionAdmissionError, withAccountDeletionAdmission } from "../account-deletion/admission.js";
import type { ClerkAuth } from "../clerk-auth.js";
import { createRegistrationToken } from "../customer-vps-auth.js";
import type { CustomerVpsConfig } from "../customer-vps-config.js";
import { resolveHostBundleRef } from "../customer-vps-host-bundle.js";
import { insertProvisioningJob, sealProvisioningPayload } from "../customer-vps-provisioning-jobs.js";
import { canonicalizeDeveloperTools, type DeveloperToolId } from "../developer-tools.js";
import { resolveAppDomainIdentity } from "../session-routing-identity.js";
import type { FactoryAccess } from "./access.js";
import type { FactoryProvisioningConfig } from "./config.js";
import {
  countFactoryComputers, findFactoryComputerRequest, getFactoryCoordinatorMachine, getFactoryMachineById,
  insertFactoryComputerRequest, insertFactoryComputerSettings, pruneFactoryComputerRequests, type FactoryMachineRow,
} from "./database.js";
import { FACTORY_PROVISIONING_CLASS } from "./isolation.js";

/** Resolves the signed-in person from a Clerk session or an Electron Desktop device bearer; null otherwise. */
export type FactoryOwnerAuthenticator = (c: Context) => Promise<{ clerkUserId: string } | null>;

export interface FactoryMachineEnqueueInput {
  machineId: string;
  clerkUserId: string;
  handle: string;
  runtimeSlot: string;
  serverType: string;
  developerTools: DeveloperToolId[];
  now: Date;
}

/** Inserts the machine row and its provisioning job inside `trx`; returns the job to dispatch after commit. */
export type FactoryMachineEnqueuer = (trx: PlatformDB, input: FactoryMachineEnqueueInput) => Promise<{ jobId: string }>;

/** The default enqueuer: the same machine row, registration token and sealed job the customer flow writes. */
export function createFactoryMachineEnqueuer(options: {
  config: CustomerVpsConfig;
  jobIdFactory?: () => string;
  postgresPasswordFactory?: () => string;
}): FactoryMachineEnqueuer {
  const jobIdFactory = options.jobIdFactory ?? randomUUID;
  const postgresPasswordFactory = options.postgresPasswordFactory ?? (() => randomBytes(24).toString("base64url"));
  return async (trx, input) => {
    const registration = createRegistrationToken(input.now, options.config.registrationTokenTtlMs);
    const bundleRef = await resolveHostBundleRef(trx, options.config);
    const at = input.now.toISOString();
    await insertUserMachine(trx, {
      machineId: input.machineId,
      clerkUserId: input.clerkUserId,
      handle: input.handle,
      runtimeSlot: input.runtimeSlot,
      // The provisioning-class enum gains `factory` with the integrator; the factory migration widens the CHECK.
      provisioningClass: FACTORY_PROVISIONING_CLASS as unknown as UserMachineProvisioningClass,
      accessClerkUserIds: [],
      status: "provisioning",
      imageVersion: bundleRef.imageVersion,
      serverType: input.serverType,
      location: options.config.location,
      developerTools: input.developerTools,
      registrationTokenHash: registration.hash,
      registrationTokenExpiresAt: registration.expiresAt,
      provisionedAt: at,
      attempt: 1,
      activationState: "authorized",
    });
    const jobId = jobIdFactory();
    await insertProvisioningJob(trx, {
      jobId,
      machineId: input.machineId,
      encryptedPayload: sealProvisioningPayload({ registrationToken: registration.token, postgresPassword: postgresPasswordFactory() }, options.config.platformSecret),
      availableAt: at,
      createdAt: at,
    });
    return { jobId };
  };
}

export class FactoryProvisioningError extends Error {
  constructor(readonly code: "provisioning_refused" | "factory_computer_limit", readonly status: 403 | 409) {
    super(code);
    this.name = "FactoryProvisioningError";
  }
}

/** `f-<name>-<6 hex>`, always a valid runtime slot of at most 32 characters. */
export function factoryRuntimeSlot(employeeName: string, suffix = randomBytes(3).toString("hex")): string {
  const slug = employeeName.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20).replace(/-+$/, "");
  return MatrixComputerRuntimeSlotSchema.parse(`f-${slug || "emp"}-${suffix}`);
}

export interface FactoryProvisioningDeps {
  db: PlatformDB;
  config: FactoryProvisioningConfig;
  access: FactoryAccess;
  authenticate: FactoryOwnerAuthenticator;
  enqueue: FactoryMachineEnqueuer;
  /** Starts the provisioning job after commit (the customer VPS dispatcher). Failures leave the job queued for the worker. */
  dispatch: (jobId: string) => Promise<void>;
  machineIdFactory?: () => string;
  slotSuffix?: () => string;
  now?: () => Date;
  log?: (message: string, error?: unknown) => void;
}

/** A bearer shaped like a runtime token (HMAC hex), or runtime identity headers: never accepted here. */
export function looksLikeRuntimeCredential(c: Context): boolean {
  const bearer = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
  return Boolean((bearer && /^[a-f0-9]{64}$/.test(bearer))
    || c.req.header(FACTORY_RUNTIME_HEADERS.machineId) || c.req.header(FACTORY_RUNTIME_HEADERS.runtimeSlot));
}

function answer(machine: FactoryMachineRow | undefined, fallback: { machineId: string; runtimeSlot: string }, duplicate: boolean) {
  return {
    machineId: machine?.machineId ?? fallback.machineId,
    runtimeSlot: machine?.runtimeSlot ?? fallback.runtimeSlot,
    status: machine?.status === "running" ? "running" as const : "provisioning" as const,
    duplicate,
  };
}

export function createFactoryProvisioningRoutes(deps: FactoryProvisioningDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const machineIdFactory = deps.machineIdFactory ?? randomUUID;
  const log = deps.log ?? ((message: string, error?: unknown) => console.error(`[platform-factory-provisioning] ${message}`, error instanceof Error ? error.message : ""));
  const developerTools = (tools: readonly ("claude-code" | "codex")[]) => canonicalizeDeveloperTools(tools.length ? tools : ["claude-code", "codex"]);

  app.post(
    PLATFORM_FACTORY_PATHS.computers,
    bodyLimit({ maxSize: FACTORY_LIMITS.defaultBodyLimitBytes, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      if (looksLikeRuntimeCredential(c)) return c.json(factoryErrorBody("forbidden"), 401);
      const identity = await deps.authenticate(c);
      if (!identity) return c.json(factoryErrorBody("forbidden"), 401);
      const owner = identity.clerkUserId;
      if (!(await deps.access.allowed(owner))) return c.json(factoryErrorBody("provisioning_refused"), 403);
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        return c.json(factoryErrorBody("invalid_request"), 400);
      }
      const parsed = FactoryComputerRequestSchema.safeParse(raw);
      if (!parsed.success) return c.json(factoryErrorBody("invalid_request"), 400);
      const request = parsed.data;
      if (request.accessSource === "matrix_ai") return c.json(factoryErrorBody("provisioning_refused"), 409); // Funded issuance refuses factory computers until ENG-622 wires them.

      const prior = await findFactoryComputerRequest(deps.db, owner, request.clientRequestId);
      if (prior) return c.json(answer(await getFactoryMachineById(deps.db, prior.machineId), prior, true), 200);
      const main = await getFactoryCoordinatorMachine(deps.db, owner);
      if (!main) return c.json(factoryErrorBody("provisioning_refused"), 409);

      const current = now();
      const fresh = { machineId: machineIdFactory(), runtimeSlot: factoryRuntimeSlot(request.employeeName, deps.slotSuffix?.()) };
      let outcome: { duplicate: true; record: { machineId: string; runtimeSlot: string } } | { duplicate: false; jobId: string };
      try {
        // The deletion admission owner lock and check share this transaction with the inserts.
        outcome = await withAccountDeletionAdmission(deps.db, owner, async (trx) => {
          await lockUserMachineProvisioning(trx, owner);
          const existing = await findFactoryComputerRequest(trx, owner, request.clientRequestId);
          if (existing) return { duplicate: true as const, record: existing };
          await pruneFactoryComputerRequests(trx, current);
          if (await countFactoryComputers(trx, owner) >= deps.config.computerLimit) {
            throw new FactoryProvisioningError("factory_computer_limit", 409);
          }
          const { jobId } = await deps.enqueue(trx, {
            machineId: fresh.machineId, clerkUserId: owner, handle: main.handle, runtimeSlot: fresh.runtimeSlot,
            serverType: deps.config.serverType, developerTools: developerTools(request.tools), now: current,
          });
          if (!await insertFactoryComputerRequest(trx, {
            clerkUserId: owner, clientRequestId: request.clientRequestId, machineId: fresh.machineId,
            runtimeSlot: fresh.runtimeSlot, employeeName: request.employeeName, now: current.toISOString(),
          })) {
            throw new Error("Factory computer request recorded concurrently");
          }
          await insertFactoryComputerSettings(trx, { machineId: fresh.machineId, accessSource: request.accessSource, now: current.toISOString() });
          return { duplicate: false as const, jobId };
        });
      } catch (error: unknown) {
        if (error instanceof FactoryProvisioningError) return c.json(factoryErrorBody(error.code), error.status);
        if (error instanceof AccountDeletionAdmissionError) return c.json(factoryErrorBody("provisioning_refused"), 409);
        log("hire transaction failed", error);
        return c.json(factoryErrorBody("internal_error"), 500);
      }
      if (outcome.duplicate) {
        return c.json(answer(await getFactoryMachineById(deps.db, outcome.record.machineId), outcome.record, true), 200);
      }
      try {
        await deps.dispatch(outcome.jobId);
      } catch (error: unknown) {
        // The job stays queued; the provisioning worker picks it up.
        log("dispatch after hire failed", error);
      }
      return c.json(answer(undefined, fresh, false), 201);
    },
  );
  return app;
}

/**
 * Default authenticator: a Clerk session (cookie or bearer) or the Electron
 * Desktop device bearer (a Matrix session JWT), resolved to its principal the
 * same way `/api/auth/computers` does.
 */
export function createFactoryOwnerAuthenticator(options: {
  db: PlatformDB;
  clerkAuth?: ClerkAuth;
  platformJwtSecret: string;
  legacyContainerRoutingEnabled: boolean;
  log?: (message: string, error?: unknown) => void;
}): FactoryOwnerAuthenticator {
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[platform-factory-provisioning] ${message}`, error instanceof Error ? error.name : ""));
  return async (c) => {
    try {
      const identity = await resolveAppDomainIdentity({
        authHeader: c.req.header("authorization"),
        cookieHeader: c.req.header("cookie"),
        clerkAuth: options.clerkAuth,
        db: options.db,
        platformJwtSecret: options.platformJwtSecret,
        allowUnroutedClerkIdentity: true,
        clerkPrincipalOnly: true,
        legacyContainerRoutingEnabled: options.legacyContainerRoutingEnabled,
        runtimeSlot: "primary",
      });
      return identity ? { clerkUserId: identity.userId } : null;
    } catch (error: unknown) {
      log("owner authentication failed", error);
      return null;
    }
  };
}
