// Owner-authenticated request to the runtime gateway through Electron's net
// stack (bearer attached here, never by a renderer), with a 10 s timeout and
// a cap on how much of the response is kept in memory.
import { net } from "electron";

/** Launch-token and embed responses are small JSON; anything bigger is aborted. */
export const MAX_GATEWAY_RESPONSE_BYTES = 1024 * 1024;

export function requestGateway(
  token: string | null,
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
): Promise<{ status: number; setCookieHeaders: string[]; body: string }> {
  return new Promise((resolve, reject) => {
    const request = net.request({ method: init.method, url });
    for (const [key, value] of Object.entries(init.headers)) request.setHeader(key, value);
    if (token) request.setHeader("Authorization", `Bearer ${token}`);
    const timeout = setTimeout(() => {
      request.abort();
      reject(new Error("gateway request timed out"));
    }, 10_000);
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      let received = 0;
      let tooLarge = false;
      response.on("data", (chunk) => {
        if (tooLarge) return;
        received += chunk.length;
        if (received > MAX_GATEWAY_RESPONSE_BYTES) {
          tooLarge = true;
          chunks.length = 0;
          clearTimeout(timeout);
          request.abort();
          reject(new Error("gateway response too large"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
      response.on("end", () => {
        clearTimeout(timeout);
        if (tooLarge) return;
        const rawSetCookie = response.headers["set-cookie"];
        const setCookieHeaders = Array.isArray(rawSetCookie)
          ? rawSetCookie
          : typeof rawSetCookie === "string"
            ? [rawSetCookie]
            : [];
        resolve({
          status: response.statusCode,
          setCookieHeaders,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    request.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    request.end(init.body);
  });
}