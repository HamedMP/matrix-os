import { MatrixComputerHandleSchema, OwnedMachineRuntimeSlotSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

const discovery = z.object({
  host: z.object({
    runtimeSlot: OwnedMachineRuntimeSlotSchema,
    status: z.enum(["online", "offline"]),
    path: z.string().max(256),
  }).nullable(),
  setupUrl: z.literal("/connect?host=1").optional(),
});

interface WorkspaceHostGuidance {
  status: "setup" | "online" | "offline";
  url: string;
  runtimeSlot?: string;
  message: string;
}

type HostDiscovery =
  | { guidance: WorkspaceHostGuidance }
  | { error: "auth_expired" | "workspace_host_disabled" | "workspace_host_unavailable" };

/** Discovery is read-only. The owner chooses a machine on the platform setup page. */
export async function fetchWorkspaceHostGuidance(platformUrl: string, token: string): Promise<HostDiscovery> {
  try {
    const response = await fetch(new URL("/api/auth/workspace-host", platformUrl).href, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) return { error: "auth_expired" };
    if (response.status === 404) return { error: "workspace_host_disabled" };
    if (!response.ok) return { error: "workspace_host_unavailable" };
    const parsed = discovery.safeParse(await response.json());
    if (!parsed.success) return { error: "workspace_host_unavailable" };
    const { host, setupUrl } = parsed.data;
    if (!host) {
      if (!setupUrl) return { error: "workspace_host_unavailable" };
      const url = new URL(setupUrl, platformUrl).href;
      return { guidance: { status: "setup", url, message: `Host your workspace on your own computer. Open ${url}` } };
    }
    const match = /^\/vm\/([^/]+)\/~runtime\/([^/]+)\/$/.exec(host.path);
    if (!match || match[2] !== host.runtimeSlot || !MatrixComputerHandleSchema.safeParse(match[1]).success) {
      return { error: "workspace_host_unavailable" };
    }
    const url = new URL(host.path, platformUrl).href;
    const message = host.status === "online"
      ? `Open your workspace on ${host.runtimeSlot}: ${url}`
      : `Your workspace host ${host.runtimeSlot} is offline. Wake it, then open ${url}`;
    return { guidance: { status: host.status, url, runtimeSlot: host.runtimeSlot, message } };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError || error instanceof DOMException) return { error: "workspace_host_unavailable" };
    throw error;
  }
}
