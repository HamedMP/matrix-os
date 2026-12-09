/**
 * Memory SDK (spec 2783 `memory.*`). swarm-stub: @matrix-os/client/memory from WS-2; moves to
 * `packages/client/src/memory/**` when the package lands. The host transport keeps auth and timeouts.
 */
import {
  MemoryForgetSchema, MemoryIdSchema, MemoryItemResponseSchema, MemoryListQuerySchema, MemoryListResponseSchema,
  MemoryPatchSchema, MemorySettingsSchema, MemoryUsagesResponseSchema,
  type MemoryForget, type MemoryItem, type MemoryListQuery, type MemoryListResponse, type MemoryPatch, type MemorySettings, type MemoryUsage,
} from "@matrix-os/contracts";
import type { Ws5ChatRequest } from "../chat/ws5-chat-client.js";

export interface MemoryClient {
  list(query?: MemoryListQuery): Promise<MemoryListResponse>;
  get(id: string): Promise<MemoryItem>;
  update(id: string, patch: MemoryPatch): Promise<MemoryItem>;
  forget(id: string, input: MemoryForget): Promise<{ id: string; revision: number; suppressed: boolean }>;
  restore(id: string, baseRevision: number): Promise<MemoryItem>;
  confirm(id: string, baseRevision: number): Promise<MemoryItem>;
  usages(id: string): Promise<MemoryUsage[]>;
  settings: { get(): Promise<MemorySettings>; set(input: { baseRevision: number; paused: boolean }): Promise<MemorySettings> };
}

const itemPath = (id: string) => `/api/memory/${encodeURIComponent(MemoryIdSchema.parse(id))}`;

export function createMemoryClient(request: Ws5ChatRequest): MemoryClient {
  return {
    async list(queryInput = {}) {
      const query = MemoryListQuerySchema.parse(queryInput);
      const params = new URLSearchParams({ tab: query.tab, limit: String(query.limit), state: query.state });
      if (query.q) params.set("q", query.q);
      if (query.cursor) params.set("cursor", query.cursor);
      if (query.sourceRef) params.set("sourceRef", query.sourceRef);
      if (query.includeSuggested) params.set("includeSuggested", "true");
      return MemoryListResponseSchema.parse(await request(`/api/memory?${params.toString()}`, "GET"));
    },
    get: async (id) => MemoryItemResponseSchema.parse(await request(itemPath(id), "GET")).item,
    update: async (id, patch) => MemoryItemResponseSchema.parse(await request(itemPath(id), "PATCH", MemoryPatchSchema.parse(patch))).item,
    async forget(id, input) {
      const value = await request(`${itemPath(id)}/forget`, "POST", MemoryForgetSchema.parse(input)) as { id: string; revision: number; suppressed: boolean };
      return { id: MemoryIdSchema.parse(value.id), revision: Number(value.revision), suppressed: value.suppressed === true };
    },
    restore: async (id, baseRevision) => MemoryItemResponseSchema.parse(await request(`${itemPath(id)}/restore`, "POST", { baseRevision })).item,
    confirm: async (id, baseRevision) => MemoryItemResponseSchema.parse(await request(`${itemPath(id)}/confirm`, "POST", { baseRevision })).item,
    usages: async (id) => MemoryUsagesResponseSchema.parse(await request(`${itemPath(id)}/usages`, "GET")).usages,
    settings: {
      get: async () => MemorySettingsSchema.parse(await request("/api/memory/settings", "GET")),
      set: async (input) => MemorySettingsSchema.parse(await request("/api/memory/settings", "PUT", input)),
    },
  };
}
