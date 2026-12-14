import { httpCacheResetResponse } from "@matrix-os/contracts";

// For installs without the platform, which answers this path itself. The dot in
// the path keeps it outside the proxy's login check, like the worker script.
export function GET(): Response {
  return httpCacheResetResponse();
}
