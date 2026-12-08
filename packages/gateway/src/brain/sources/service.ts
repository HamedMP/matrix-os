import { sql, type Kysely, type Selectable } from "kysely";
import {
  BrainSourceErrorSchema, BrainSourceKindSchema, BrainSourceScopesSchema, BrainSourceStatusSchema,
  type BrainSource, type BrainSourceKind, type BrainSourceRef, type BrainSourceScopes, type BrainSourcesProgress,
} from "@matrix-os/contracts/brain";
import type { BrainDatabase, BrainSourcesTable } from "../database.js";
import { BrainError } from "../errors.js";
import type { BrainEventBus } from "../events.js";
import type { BrainFeatureGate } from "../flags.js";
import type { VaultService } from "../vault-service.js";
import type { BrainSettingsService } from "../settings-service.js";
import { createGoogleProvenanceStore } from "../../google-data/provenance/index.js";
import type { GoogleLocalPurgeCommand } from "../../google-data/purge-delivery/poller.js";
import { googleContextOriginId } from "../../google-data/runtime/contexts.js";
import { BRAIN_GOOGLE_PURPOSE, googleCall, type BrainGoogleSourcesPort } from "./google.js";
import { claimSourceJob, releaseSourceJob, SOURCE_PHASE_MS } from "./job-leases.js";
import { runSource } from "./worker.js";
import { BrainForgetWorker, forgetCounts } from "./forget.js";
import { assertBrainPurgeSettled, googleBinding, sourceGoogleOrigin, sourceHasRetainedData, sourcesForPurge } from "./provenance.js";

const POLL_MS = 500;
const JOB_STATES = ["queued", "running"];
type SourceRow = Selectable<BrainSourcesTable> & { discovered?: number | null };

export interface BrainSourcesOptions {
  db: Kysely<BrainDatabase>;
  ownerId: string;
  google?: BrainGoogleSourcesPort;
  revokeGoogle?: BrainGoogleSourcesPort["revoke"];
  flags: BrainFeatureGate;
  settings: BrainSettingsService;
  ingestKilled(): boolean;
  events: BrainEventBus;
  vault: VaultService;
  recoverFileMoves(sourceId: string): Promise<{ pending: number }>;
  now?: () => Date;
}

export class BrainSourcesService {
  private timer?: ReturnType<typeof setInterval>;
  private check?: Promise<void>;
  private reschedule = false;
  private closed = false;
  private readonly now: () => Date;
  private readonly forget: BrainForgetWorker;
  private readonly lifetime = new AbortController();
  // One bounded slot per supported source kind. Cleared when the worker settles or on shutdown.
  private readonly workers = new Map<BrainSourceKind, { abort: AbortController; work: Promise<void> }>();
  private readonly unsubscribe: () => void;

  constructor(readonly options: BrainSourcesOptions) {
    this.now = options.now ?? (() => new Date());
    this.forget = new BrainForgetWorker({ ...options, now: this.now, publish: (kind, removedRevision) =>
      this.publish(options.ownerId, BrainSourceKindSchema.parse(kind), removedRevision) });
    this.unsubscribe = options.settings.onChange(async ({ paused }) => {
      if (paused) {
        this.interrupt();
        await this.idle();
      } else {
        this.wake();
      }
    });
  }

  private assertOwner(ownerId: string): void {
    if (ownerId !== this.options.ownerId) throw new BrainError("forbidden");
  }

  private interrupt(): void {
    for (const worker of this.workers.values()) worker.abort.abort();
  }

  start(): void {
    if (this.closed) return;
    this.forget.start();
    if (this.timer || !this.options.google) return;
    this.timer = setInterval(() => this.wake(), POLL_MS);
    this.timer.unref();
    this.wake();
  }

  wake(): void {
    if (this.closed || !this.options.google) return;
    if (this.check) { this.reschedule = true; return; }
    this.check = this.schedule().catch((error: unknown) => {
      console.warn("[brain] source scheduling failed:", error instanceof Error ? error.name : typeof error);
      this.interrupt();
    }).finally(() => {
      this.check = undefined;
      if (this.reschedule) {
        this.reschedule = false;
        this.wake();
      }
    });
  }

  async idle(): Promise<void> {
    while (this.check) await this.check;
    await Promise.all([...this.workers.values()].map(({ work }) => work));
  }

  async close(): Promise<void> {
    this.closed = true;
    this.lifetime.abort();
    clearInterval(this.timer);
    this.unsubscribe();
    this.interrupt();
    await Promise.all([this.idle(), this.forget.close()]);
  }

  private async schedule(): Promise<void> {
    const { db, ownerId, flags, settings, ingestKilled, google } = this.options;
    if (this.closed || !google) return;
    const enabled = await flags.isEnabled("studio_v2_brain") && await flags.isEnabled("brain_personal_apps");
    if (this.closed || !enabled || ingestKilled() || (await settings.get()).paused) {
      this.interrupt();
      return;
    }
    const jobs = await db.selectFrom("brain_sources as s").innerJoin("brain_source_jobs as j", "j.source_id", "s.id")
      .selectAll("s").select("j.revision as jobRevision")
      .where("s.scope_kind", "=", "personal").where("s.scope_id", "=", ownerId)
      .where("s.kind", "in", BrainSourceKindSchema.options).where("s.status", "in", JOB_STATES).limit(2).execute();
    for (const source of jobs) {
      if (this.closed || settings.isPausedCached() || ingestKilled()) return;
      const kind = BrainSourceKindSchema.parse(source.kind);
      if (this.workers.has(kind)) continue;
      const job = await claimSourceJob(db, source.id, source.jobRevision, this.now());
      if (!job) continue;
      if (this.closed || settings.isPausedCached() || ingestKilled()) {
        await releaseSourceJob(db, job);
        return;
      }
      const abort = new AbortController();
      const work = runSource({ db, google, source, now: this.now, signal: abort.signal, publish: () => this.publish(ownerId, kind) }, job)
        .catch((error: unknown) => console.warn("[brain] source job failed:", error instanceof Error ? error.name : typeof error))
        .finally(() => this.workers.delete(kind));
      this.workers.set(kind, { abort, work });
    }
  }

  async row(ownerId: string, ref: BrainSourceRef): Promise<SourceRow | undefined> {
    this.assertOwner(ownerId);
    return this.options.db.selectFrom("brain_sources as s").leftJoin("brain_source_jobs as j", "j.source_id", "s.id")
      .selectAll("s").select("j.discovered")
      .where("s.scope_kind", "=", "personal").where("s.scope_id", "=", ownerId)
      .where("s.kind", "in", BrainSourceKindSchema.options)
      .where(BrainSourceKindSchema.safeParse(ref).success ? "s.kind" : "s.id", "=", ref).executeTakeFirst();
  }

  private state(kind: BrainSourceKind, row?: SourceRow): BrainSource {
    const stored = BrainSourceStatusSchema.safeParse(row?.status).data ?? "not_connected";
    const status = !this.options.google && !stored.startsWith("forget") ? "not_connected" : stored;
    const paused = this.options.settings.isPausedCached() || this.options.ingestKilled();
    return {
      id: row?.id ?? null, kind, status: paused && JOB_STATES.includes(status) ? "paused" : status,
      revision: row?.revision ?? null, scopes: BrainSourceScopesSchema.safeParse(row?.consent).data ?? null,
      items: row?.item_count ?? 0, discovered: row?.discovered ?? 0,
      lastSyncAt: row?.last_sync_at?.toISOString() ?? null, error: BrainSourceErrorSchema.safeParse(row?.error_code).data ?? null,
    };
  }

  async status(ownerId: string, ref: BrainSourceRef): Promise<BrainSource> {
    const row = await this.row(ownerId, ref);
    const kind = BrainSourceKindSchema.safeParse(row?.kind ?? ref).data;
    if (!kind) throw new BrainError("not_found");
    return this.state(kind, row);
  }

  async progress(ownerId: string): Promise<BrainSourcesProgress> {
    const sources = await Promise.all(BrainSourceKindSchema.options.map((kind) => this.status(ownerId, kind)));
    const chosen = sources.filter(({ scopes, status }) => scopes && status !== "not_connected");
    return {
      sources, total: chosen.length, complete: chosen.filter(({ status }) => status === "complete").length,
      partial: chosen.some(({ status }) => ["partial", "slow", "failed"].includes(status)),
    };
  }

  async publish(ownerId: string, kind: BrainSourceKind, removedRevision?: number): Promise<void> {
    try {
      const { status, items, discovered, revision } = await this.status(ownerId, kind);
      const eventRevision = revision ?? removedRevision;
      if (eventRevision !== undefined) await this.options.events.append(ownerId, {
        type: "brain.source.status", payload: { kind, status, items, discovered, revision: eventRevision },
      });
    } catch (error: unknown) {
      console.warn("[brain] source status event failed:", error instanceof Error ? error.name : typeof error);
    }
  }

  async connect(ownerId: string, kind: BrainSourceKind, signal: AbortSignal): Promise<BrainSource> {
    this.assertOwner(ownerId);
    const { google, db } = this.options;
    const connection = google ? await googleCall(AbortSignal.any([signal, this.lifetime.signal]), (bounded) =>
      google.resolve({ ownerId, kind, purpose: BRAIN_GOOGLE_PURPOSE }, bounded)) : null;
    if (!connection) return this.state(kind);
    const previous = await this.row(ownerId, kind);
    if (previous?.connection_id && previous.connection_id !== connection.connectionId) throw new BrainError("conflict");
    await db.insertInto("brain_sources").values({
      scope_kind: "personal", scope_id: ownerId, kind, connection_id: connection.connectionId, status: "consent_required",
    }).onConflict((conflict) => conflict.columns(["scope_kind", "scope_id", "kind"]).doNothing()).execute();
    if (previous?.status === "not_connected") {
      await db.updateTable("brain_sources").set({ status: "consent_required", connection_id: connection.connectionId, revision: sql`revision + 1` })
        .where("id", "=", previous.id).where("revision", "=", previous.revision).execute();
    }
    await this.publish(ownerId, kind);
    return this.status(ownerId, kind);
  }

  private async requireSource(ownerId: string, ref: BrainSourceRef): Promise<SourceRow> {
    const row = await this.row(ownerId, ref);
    if (!row) throw new BrainError("not_found");
    return row;
  }

  async forgetPreview(ownerId: string, ref: BrainSourceRef) {
    const row = await this.requireSource(ownerId, ref);
    const counts = await forgetCounts(this.options.db, row);
    const nothingLearned = counts.items + counts.people + counts.subscriptions + counts.dates + counts.appRows + counts.reminders === 0;
    return { revision: row.revision, counts, nothingLearned };
  }

  async beginForget(ownerId: string, ref: BrainSourceRef, revision: number) {
    const row = await this.requireSource(ownerId, ref);
    const pending = await this.forget.begin(row, revision);
    this.workers.get(BrainSourceKindSchema.parse(row.kind))?.abort.abort();
    this.forget.wake();
    return pending;
  }

  async purgeDelivery(command: GoogleLocalPurgeCommand, signal: AbortSignal): Promise<string[]> {
    const { ownerId, googleAccountId, consentId, originId } = command;
    this.assertOwner(ownerId);
    if (originId !== googleContextOriginId(ownerId, googleAccountId, consentId)) throw new BrainError("invalid");
    signal.throwIfAborted();
    // Close admission for this exact consent before looking for affected sources.
    await createGoogleProvenanceStore(this.options.db).requestPurge(ownerId, originId, `brain-origin-${originId}`);
    const connected = await sourcesForPurge(this.options.db, command).select("kind")
      .where("kind", "in", BrainSourceKindSchema.options).limit(2).execute();
    for (const { kind } of connected) this.workers.get(BrainSourceKindSchema.parse(kind))?.abort.abort();
    const requestIds = await this.forget.purgeForOrigin(command, signal);
    await assertBrainPurgeSettled(this.options.db, command);
    return requestIds;
  }

  async undoForget(ownerId: string, ref: BrainSourceRef, revision: number): Promise<BrainSource> {
    const row = await this.requireSource(ownerId, ref);
    await this.forget.undo(row, revision);
    this.wake();
    return this.status(ownerId, ref);
  }

  async updateConsent(ownerId: string, ref: BrainSourceRef, revision: number, scopes: BrainSourceScopes, signal: AbortSignal): Promise<BrainSource> {
    const row = await this.row(ownerId, ref);
    if (row && row.kind !== scopes.kind) throw new BrainError("invalid");
    const { db, google } = this.options;
    if (!row?.connection_id || !google) return this.state(scopes.kind);
    if (row.revision !== revision || row.status.startsWith("forget")) throw new BrainError("conflict");
    const access = scopes.kind === "gmail" ? scopes.headers || scopes.receiptBodies || scopes.frequentContactBodies : scopes.events;
    let consent: { google_origin_id: string; google_consent_id: string } | undefined;
    if (access) {
      const subject = { ownerId, kind: scopes.kind, purpose: BRAIN_GOOGLE_PURPOSE } as const;
      const lifetime = AbortSignal.any([signal, this.lifetime.signal]);
      const connection = await googleCall(lifetime, (bounded) => google.resolve(subject, bounded));
      if (!connection || connection.connectionId !== row.connection_id) return this.state(scopes.kind);
      if (!(await googleCall(lifetime, (bounded) => google.grant({ ...subject, connectionId: connection.connectionId, scopes }, bounded)))) {
        return this.state(scopes.kind, { ...row, status: "consent_required" });
      }
      const granted = await googleCall(lifetime, (bounded) => google.resolve(subject, bounded));
      const binding = granted && googleBinding(ownerId, granted);
      if (!granted?.accessGranted || granted.connectionId !== row.connection_id || !granted.consentId || !binding) throw new BrainError("unavailable");
      consent = { google_origin_id: binding.origin.connectionId, google_consent_id: granted.consentId };
    }
    await db.transaction().execute(async (trx) => {
      const at = this.now();
      // Serialize phase selection for the owner, then take the source and job locks in that order.
      await trx.selectFrom("brain_settings").select("revision").where("owner_id", "=", ownerId).forUpdate().executeTakeFirst();
      const shared = await trx.selectFrom("brain_sources as s").innerJoin("brain_source_jobs as j", "j.source_id", "s.id")
        .select("j.started_at")
        .where("s.scope_kind", "=", "personal").where("s.scope_id", "=", ownerId).where("s.kind", "in", BrainSourceKindSchema.options)
        .where("s.status", "in", JOB_STATES).where("j.started_at", ">", new Date(at.getTime() - SOURCE_PHASE_MS))
        .orderBy("j.started_at").limit(1).executeTakeFirst();
      const sameScopes = JSON.stringify(BrainSourceScopesSchema.safeParse(row.consent).data) === JSON.stringify(scopes);
      const previousOrigin = sourceGoogleOrigin(row);
      const unattributed = consent && !previousOrigin && (await trx.selectFrom("brain_sources as s")
        .select(sourceHasRetainedData().as("retained")).where("s.id", "=", row.id).forUpdate().executeTakeFirstOrThrow()).retained;
      const changedOrigin = consent && (unattributed || (previousOrigin && consent.google_origin_id !== previousOrigin));
      const nextState = { consent: JSON.stringify(scopes), status: access ? "queued" : "consent_required", error_code: null, ...consent };
      // Retire the old source identity with its copies and allocate a fresh job for a new consent.
      const updated = await trx.updateTable("brain_sources").set(changedOrigin ? {
        kind: `retired:${row.id}`, retired_kind: scopes.kind, status: unattributed ? "partial" : "forgetting",
        forget_after: unattributed ? null : at, forget_revoke: !unattributed, revision: sql`revision + 1`,
      } : {
        ...nextState, revision: sql`revision + 1`, ...(sameScopes ? {} : { cursor: null }),
      }).where("id", "=", row.id).where("revision", "=", revision).returning("id").executeTakeFirst();
      if (!updated) throw new BrainError("conflict");
      const sourceId = changedOrigin ? (await trx.insertInto("brain_sources").values({
        ...nextState, scope_kind: "personal", scope_id: ownerId, kind: scopes.kind,
        connection_id: row.connection_id, revision: revision + 1,
      }).returning("id").executeTakeFirstOrThrow()).id : updated.id;
      if (access) {
        const job = { started_at: shared?.started_at ?? at, progressed_at: at, checkpoint: "{}", lease_until: null, retry_at: null, timeout_attempts: 0 };
        await trx.insertInto("brain_source_jobs").values({ source_id: sourceId, ...job })
          .onConflict((conflict) => conflict.column("source_id").doUpdateSet({ ...job, revision: sql`brain_source_jobs.revision + 1` })).execute();
      } else {
        await trx.deleteFrom("brain_source_jobs").where("source_id", "=", row.id).execute();
      }
    });
    this.workers.get(scopes.kind)?.abort.abort();
    await this.workers.get(scopes.kind)?.work;
    this.wake();
    await this.publish(ownerId, scopes.kind);
    return this.status(ownerId, scopes.kind);
  }
}
