import { MatrixComputerSchema } from "@matrix-os/contracts";
import { AGENTS_STREAM_PATH, AgentsStreamCursorSchema } from "@matrix-os/contracts/agents-orchestration";
import type { Computer } from "./computers.js";
import { MatrixClientError } from "./errors.js";

type Authorize = (gateway: string, after: string | undefined, signal: AbortSignal) => Promise<string>;

/** Binds the Agents store's socketUrl(path) to one authorized inventory row for its lifetime. */
export function computerAgentsSocketFor(origin: string, computer: Computer, signal: AbortSignal, authorize?: Authorize) {
  const row = MatrixComputerSchema.safeParse(computer);
  if (!row.success) throw new MatrixClientError("invalid_request");
  const gateway = new URL(row.data.gatewayPath, origin);
  if (gateway.protocol !== "http:" && gateway.protocol !== "https:") throw new MatrixClientError("invalid_request");
  // The platform routes this path to the same runtime for the credential request and the upgrade.
  // Keeping the selector in the path also leaves the query available for the resume cursor.
  if (row.data.runtimeSlot !== "primary") gateway.pathname += "/~runtime/" + row.data.runtimeSlot;
  gateway.search = "";

  return async (path: string): Promise<string> => {
    signal.throwIfAborted();
    let after: string | undefined;
    if (path !== AGENTS_STREAM_PATH) {
      const prefix = AGENTS_STREAM_PATH + "?after=";
      if (!path.startsWith(prefix)) throw new MatrixClientError("invalid_request");
      after = path.slice(prefix.length);
      if (!/^\d{1,16}$/.test(after) || !AgentsStreamCursorSchema.safeParse(after).success) {
        throw new MatrixClientError("invalid_request");
      }
    }
    if (authorize) {
      const signed = await authorize(gateway.href, after, signal);
      signal.throwIfAborted();
      return signed;
    }
    const url = new URL(gateway.href + AGENTS_STREAM_PATH);
    url.protocol = gateway.protocol === "https:" ? "wss:" : "ws:";
    if (after !== undefined) url.searchParams.set("after", after);
    return url.href;
  };
}
