"use client";

/**
 * The owner's own blocks, as the renderer draws them (spec 2797 → Owner-made
 * blocks). Refetched when the gateway says a block was built or its grants
 * changed (`blocks.changed`). A failed load leaves owner-made blocks out; the
 * rest of the view still draws.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { OwnerBlockManifestSchema, type OwnerBlockInfo } from "@matrix-os/contracts/blackboard";
import { logFailure } from "../compose/messages";
import { gatewayHref } from "./gateway-href";

const TIMEOUT_MS = 10_000;
const MAX_ASKED = 200;

export const ownerBlocksKey = (gatewayUrl: string) => ["blackboard", "owner-blocks", gatewayUrl] as const;

function readBlocks(body: unknown): OwnerBlockInfo[] {
  const list = (body as { blocks?: unknown } | null)?.blocks;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 100).flatMap((entry: OwnerBlockInfo) => {
    const manifest = OwnerBlockManifestSchema.safeParse(entry?.manifest);
    if (!manifest.success || entry.type !== manifest.data.type || typeof entry.appSlug !== "string" || typeof entry.revision !== "number") return [];
    const asked = new Set(manifest.data.capabilities);
    const grants = Array.isArray(entry.grants) ? entry.grants.filter((grant) => asked.has(grant)) : [];
    return [{ type: entry.type, appSlug: entry.appSlug, revision: entry.revision, manifest: manifest.data, origin: entry.origin === "gallery" ? "gallery" : "owner", grants }];
  });
}

async function loadOwnerBlocks(gatewayUrl: string): Promise<OwnerBlockInfo[]> {
  const response = await fetch(gatewayHref(gatewayUrl, "/api/blackboard/owner-blocks"), { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Owner blocks request failed (${response.status})`);
  return readBlocks(await response.json());
}

export function useOwnerBlocks(gatewayUrl: string): ReadonlyMap<string, OwnerBlockInfo> {
  const query = useQuery({
    queryKey: ownerBlocksKey(gatewayUrl),
    queryFn: () => loadOwnerBlocks(gatewayUrl).catch((error: unknown) => {
      logFailure("owner blocks load", error);
      throw error;
    }),
  });
  return useMemo(() => new Map((query.data ?? []).map((block) => [block.type, block])), [query.data]);
}

/** Blocks already asked about in this session, so a denied prompt is not asked again on every draw. */
const asked = new Set<string>();

/**
 * Asks the gateway for a grant prompt when a block wants powers the owner has
 * not approved. The prompt is host-drawn and answered on the owner's socket.
 */
export function requestBlockGrants(gatewayUrl: string, block: OwnerBlockInfo): void {
  const granted = new Set(block.grants);
  const missing = block.manifest.capabilities.filter((capability) => !granted.has(capability));
  const key = `${block.type}@${block.revision}`;
  if (missing.length === 0 || asked.has(key)) return;
  if (asked.size >= MAX_ASKED) asked.delete(asked.values().next().value!);
  asked.add(key);
  const slug = block.type.slice("owner.".length);
  fetch(gatewayHref(gatewayUrl, `/api/blackboard/owner-blocks/${encodeURIComponent(slug)}/grants`), {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision: block.revision }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).then(
    (response) => {
      if (!response.ok) console.warn("[blackboard] grant prompt refused:", response.status);
    },
    (error: unknown) => logFailure("grant prompt", error),
  );
}

/** Marks a block as drawn, so the unused sweep keeps it. */
export function markBlockDrawn(gatewayUrl: string, type: string): void {
  const slug = type.slice("owner.".length);
  fetch(gatewayHref(gatewayUrl, `/api/blackboard/owner-blocks/${encodeURIComponent(slug)}/drawn`), {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS),
  }).then(
    (response) => {
      if (!response.ok) console.warn("[blackboard] block use not recorded:", response.status);
    },
    (error: unknown) => logFailure("block use", error),
  );
}
