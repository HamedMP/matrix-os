import * as SecureStore from "expo-secure-store";
import { z } from "zod/v4";

import { mobileHostedStorageKey } from "@/lib/hosted-origin";
import { HOSTED_GATEWAY_URL, parseHostedGatewayUrl } from "@/lib/storage";

const KEY = mobileHostedStorageKey("matrix_os_notification_delivery_targets");
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const MAX_TARGETS = 20;
// Keep this ASCII-only value below the legacy SecureStore 2 KiB limit.
const MAX_LENGTH = 1_800;
const OwnerIdSchema = z.string().regex(/^[A-Za-z0-9._-]{1,256}$/);
const TargetSchema = z.tuple([OwnerIdSchema, z.string().min(1).max(112)]).refine(([, path]) =>
  hostedPath(HOSTED_GATEWAY_URL + path) === path);
const LedgerSchema = z.array(TargetSchema).max(MAX_TARGETS);
type Target = z.infer<typeof TargetSchema>;

function hostedPath(gatewayUrl: string): string | null {
  const route = parseHostedGatewayUrl(gatewayUrl);
  return route?.handle && route.url === gatewayUrl ? route.url.slice(HOSTED_GATEWAY_URL.length) : null;
}

async function readLedger(): Promise<Target[]> {
  const encoded = await SecureStore.getItemAsync(KEY, OPTIONS);
  if (encoded === null) return [];
  if (encoded.length > MAX_LENGTH) throw new Error("Push delivery targets are unavailable.");
  return LedgerSchema.parse(JSON.parse(encoded));
}

async function storeLedger(targets: Target[]): Promise<boolean> {
  const encoded = JSON.stringify(targets);
  if (targets.length > MAX_TARGETS || encoded.length > MAX_LENGTH) return false;
  if (targets.length === 0) await SecureStore.deleteItemAsync(KEY, OPTIONS);
  else await SecureStore.setItemAsync(KEY, encoded, OPTIONS);
  return true;
}

/** All writes run on the native notification queue. */
export async function recordDeliveryTargets(ownerId: string, gatewayUrls: readonly string[]): Promise<boolean> {
  if (!OwnerIdSchema.safeParse(ownerId).success) return false;
  const targets = await readLedger();
  const previousCount = targets.length;
  for (const gatewayUrl of gatewayUrls) {
    const path = hostedPath(gatewayUrl);
    if (path && !targets.some(([owner, current]) => owner === ownerId && current === path)) targets.push([ownerId, path]);
  }
  return targets.length === previousCount || storeLedger(targets);
}

export async function ownerDeliveryTargets(ownerId: string): Promise<string[]> {
  const targets = await readLedger();
  return targets.flatMap(([owner, path]) => owner === ownerId ? [HOSTED_GATEWAY_URL + path] : []);
}

export async function retireDeliveryTarget(ownerId: string, gatewayUrl: string): Promise<void> {
  const path = hostedPath(gatewayUrl);
  if (!path) return;
  const targets = await readLedger();
  const remaining = targets.filter(([owner, current]) => owner !== ownerId || current !== path);
  if (remaining.length !== targets.length) await storeLedger(remaining);
}
