import type { OwnedComputersTransport } from "@matrix-os/ui/owned-computers";

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Same-origin platform transport. Hosted shells add the Clerk bearer; an
 * enrolled owned computer has no Clerk provider and relies on the
 * app.matrix-os.com session cookie that routed this page.
 */
export function createOwnedComputersFetchTransport(getBearer: (() => Promise<string | null>) | null): OwnedComputersTransport {
  async function send(path: string, init: RequestInit & { signal?: AbortSignal }): Promise<Response> {
    const bearer = getBearer ? await getBearer() : null;
    if (getBearer && !bearer) {
      // A local preview door authenticates this one read upstream. All writes still require Clerk.
      const devInventoryRead = init.method === "GET" && path === "/api/auth/owned-computers"
        && typeof document !== "undefined" && document.documentElement.dataset.matrixDevOwnerInventory === "1"
        && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
      if (!devInventoryRead) throw new Error("Sign in required");
    }
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await fetch(path, {
      ...init,
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      headers: { accept: "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...init.headers },
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
    if (!response.ok) {
      if (init.method === "PUT" && response.status === 409) {
        const payload: unknown = await response.json();
        if (typeof payload === "object" && payload && "code" in payload && payload.code === "workspace_on_cloud") {
          throw Object.assign(new Error("Workspace on cloud"), { httpStatus: 409, detail: "workspace_on_cloud" });
        }
      } else {
        await response.body?.cancel();
      }
      throw new Error("Owned computers request failed");
    }
    return response;
  }
  return {
    async get(path, init) { return (await send(path, { method: "GET", signal: init?.signal })).json(); },
    ...(getBearer ? { async put(path: string, body: unknown) {
      return (await send(path, { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json" } })).json();
    } } : { hostSetupHref: "/connect?host=1" as const }),
    async patch(path, body) {
      return (await send(path, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } })).json();
    },
    async remove(path) { await (await send(path, { method: "DELETE" })).body?.cancel(); },
  };
}
