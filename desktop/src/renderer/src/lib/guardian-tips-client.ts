import { createGuardianTipsClient, type GuardianTipsClient } from "@matrix-os/ui/guardian-tips";
import type { ApiClient } from "./api";

/** Guardian tips client over a runtime-bound desktop gateway client; its AppError carries `httpStatus`. */
export function createDesktopGuardianTipsClient(api: ApiClient): GuardianTipsClient {
  return createGuardianTipsClient({
    get: (path, signal) => api.get(path, { signal, cache: "no-store" }),
    post: (path, body, signal) => api.post(path, body, { signal }),
  });
}
