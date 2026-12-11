import { z } from "zod/v4";
import { isHomeRelativeFolderPath, StudioComputerIdSchema } from "@matrix-os/contracts/studio";
import { openFolderPage } from "@matrix-os/ui/studio";
import { resolveHostedSettingsComputer } from "@/components/settings/sections/hosted-settings-gateway";
import { getGatewayUrl } from "@/lib/gateway";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";

const STORAGE_KEY = "matrix:studio:created-folder";
const HANDOFF_PARAM = "openCreatedFolder";
const HANDOFF_TTL_MS = 60_000;

const Handoff = z.object({
  id: z.uuid(),
  expiresAt: z.int().nonnegative(),
  ownerId: z.string().min(1).max(256),
  machineId: z.string().min(1).max(160),
  gatewayUrl: z.string().min(1).max(2048),
  computerId: StudioComputerIdSchema,
  path: z.string().min(1).max(4096).refine(isHomeRelativeFolderPath),
});

function documentStillBound(binding: HostedWebTerminalBinding): boolean {
  return !binding.signal.aborted && getGatewayUrl() === binding.documentGatewayUrl;
}

/** An implicit document may change computers without changing URL. Open the full folder surface on the explicit one. */
export async function openWebCreatedFolder({ binding, computerId, path, signal, isScopeCurrent, navigate = (url) => window.location.assign(url) }: {
  binding: HostedWebTerminalBinding;
  computerId: string;
  path: string;
  signal: AbortSignal;
  isScopeCurrent(): boolean;
  navigate?: (url: string) => void;
}): Promise<void> {
  const current = () => !signal.aborted && documentStillBound(binding) && isScopeCurrent();
  if (!current()) return;
  if (binding.documentGatewayUrl === binding.gatewayUrl) {
    openFolderPage({ computerId, path });
    return;
  }
  try {
    const lifetime = AbortSignal.any([signal, binding.signal]);
    const selected = await resolveHostedSettingsComputer(binding.documentGatewayUrl, lifetime);
    if (!current() || !selected || selected.gatewayUrl !== binding.gatewayUrl || selected.machineId !== binding.target.machineId) return;

    const gateway = new URL(binding.gatewayUrl);
    const route = gateway.pathname.match(/^\/vm\/([a-z0-9-]+)\/~runtime\/([a-z0-9-]+)$/);
    const slot = binding.target.runtimeSlot;
    if (gateway.origin !== window.location.origin || !route || route[2] !== slot) return;
    const id = crypto.randomUUID();
    const destination = new URL(`/vm/${route[1]}`, gateway.origin);
    destination.searchParams.set("runtime", slot);
    destination.searchParams.set(HANDOFF_PARAM, id);
    const handoff = Handoff.parse({ id, computerId, path, gatewayUrl: binding.gatewayUrl,
      expiresAt: Date.now() + HANDOFF_TTL_MS, ownerId: binding.target.ownerId, machineId: binding.target.machineId });
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(handoff));
    navigate(destination.pathname + destination.search);
  } catch (error: unknown) {
    if (current()) console.warn("[studio] created folder navigation unavailable:", error instanceof Error ? error.name : "UnknownError");
  }
}

/** Run after Studio restores its layout and binds its registered surfaces on the destination document. */
export function consumeWebCreatedFolder(binding: HostedWebTerminalBinding | null): void {
  if (!binding || !documentStillBound(binding) || binding.documentGatewayUrl !== binding.gatewayUrl) return;
  const url = new URL(window.location.href);
  const ids = url.searchParams.getAll(HANDOFF_PARAM);
  if (ids.length === 0) return;
  url.searchParams.delete(HANDOFF_PARAM);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    window.sessionStorage.removeItem(STORAGE_KEY);
    const handoff = Handoff.safeParse(JSON.parse(raw));
    if (!handoff.success) return;
    const { id, expiresAt, gatewayUrl, ownerId, machineId, computerId, path } = handoff.data;
    if (ids.length !== 1 || ids[0] !== id || expiresAt <= Date.now() || gatewayUrl !== binding.gatewayUrl
      || ownerId !== binding.target.ownerId || machineId !== binding.target.machineId) return;
    openFolderPage({ computerId, path });
  } catch (error: unknown) {
    console.warn("[studio] created folder handoff unavailable:", error instanceof Error ? error.name : "UnknownError");
  }
}
