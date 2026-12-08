import type { Selectable } from "kysely";
import {
  BrainSourceErrorSchema, BrainSourceKindSchema, BrainSourceScopesSchema, BrainSourceStatusSchema,
  type BrainSource, type BrainSourceRef,
} from "@matrix-os/contracts/brain";
import { createGoogleProvenanceStore } from "../../google-data/provenance/index.js";
import type { GoogleLocalPurgeCommand } from "../../google-data/purge-delivery/poller.js";
import { googleContextOriginId } from "../../google-data/runtime/contexts.js";
import type { BrainSourcesTable } from "../database.js";
import { BrainError } from "../errors.js";
import { BrainForgetWorker, type BrainForgetOptions } from "./forget.js";
import { assertBrainPurgeSettled } from "./provenance.js";

type Options = Pick<BrainForgetOptions, "db" | "ownerId" | "vault" | "recoverFileMoves" | "revokeGoogle">
  & Partial<Pick<BrainForgetOptions, "now" | "publish">>;

/** Owner-local cleanup for existing receipts and scheduled Forget work. */
export class BrainSourcePurgeService {
  private readonly forget: BrainForgetWorker;
  private readonly lifetime = new AbortController();
  private started = false;
  private delivery?: Promise<string[]>;

  constructor(private readonly options: Options) {
    this.forget = new BrainForgetWorker({
      ...options, now: options.now ?? (() => new Date()), publish: options.publish ?? (async () => undefined),
    });
  }

  start(): void {
    if (this.started || this.lifetime.signal.aborted) return;
    this.started = true;
    this.forget.start();
  }

  async close(): Promise<void> {
    this.lifetime.abort();
    await Promise.allSettled([this.forget.close(), this.delivery]);
  }

  private assertOwner(ownerId: string): void {
    if (ownerId !== this.options.ownerId) throw new BrainError("forbidden");
    if (this.lifetime.signal.aborted) throw new BrainError("unavailable");
  }

  async status(ownerId: string, ref: BrainSourceRef): Promise<BrainSource> {
    this.assertOwner(ownerId);
    const kindRef = BrainSourceKindSchema.safeParse(ref);
    const row: Selectable<BrainSourcesTable> | undefined = await this.options.db.selectFrom("brain_sources").selectAll()
      .where("scope_kind", "=", "personal").where("scope_id", "=", ownerId)
      .where("kind", "in", BrainSourceKindSchema.options).where(kindRef.success ? "kind" : "id", "=", ref).executeTakeFirst();
    const kind = BrainSourceKindSchema.safeParse(row?.kind ?? ref).data;
    if (!kind) throw new BrainError("not_found");
    return {
      id: row?.id ?? null, kind, status: BrainSourceStatusSchema.safeParse(row?.status).data ?? "not_connected",
      revision: row?.revision ?? null, scopes: BrainSourceScopesSchema.safeParse(row?.consent).data ?? null,
      items: row?.item_count ?? 0, discovered: 0, lastSyncAt: row?.last_sync_at?.toISOString() ?? null,
      error: BrainSourceErrorSchema.safeParse(row?.error_code).data ?? null,
    };
  }

  async purgeDelivery(command: GoogleLocalPurgeCommand, signal: AbortSignal): Promise<string[]> {
    const { ownerId, googleAccountId, consentId, originId } = command;
    this.assertOwner(ownerId);
    if (originId !== googleContextOriginId(ownerId, googleAccountId, consentId)) throw new BrainError("invalid");
    if (this.delivery) throw new BrainError("unavailable");
    const lifetime = AbortSignal.any([signal, this.lifetime.signal]);
    lifetime.throwIfAborted();
    this.delivery = this.deliver(command, lifetime);
    try {
      return await this.delivery;
    } finally {
      this.delivery = undefined;
    }
  }

  private async deliver(command: GoogleLocalPurgeCommand, signal: AbortSignal): Promise<string[]> {
    const { db } = this.options;
    await createGoogleProvenanceStore(db).requestPurge(command.ownerId, command.originId, `brain-origin-${command.originId}`);
    const ids = await this.forget.purgeForOrigin(command, signal);
    await assertBrainPurgeSettled(db, command);
    return ids;
  }
}
