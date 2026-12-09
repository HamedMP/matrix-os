import type { OwnedComputersTransport } from "@matrix-os/ui/owned-computers";
import type { ApiClient } from "../../lib/api";

export function createOwnedComputersTransport(api: ApiClient): OwnedComputersTransport {
  const account = api.forRuntime("primary");
  return {
    get: (path, init) => account.get(path, { maxBytes: 16_384, signal: init?.signal }),
    put: (path, body) => account.put(path, body, { maxBytes: 4_096 }),
    patch: (path, body) => account.patch(path, body, { maxBytes: 4_096 }),
    remove: async path => { await account.delete(path, undefined, { omitErrorBody: true }); },
  };
}
