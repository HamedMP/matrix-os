/**
 * The renderer's Content-Security-Policy, injected from main (never a meta tag),
 * scoped to the gateway origin. The renderer calls its own origin for HTTP; only
 * WebSockets (which `studio://` cannot proxy) go straight to the gateway.
 * Browser tabs frame web pages, so frames may be https or local dev servers.
 */
export function studioCsp(options: { dev: boolean; gatewayOrigin: string; devOrigin?: string }): string {
  const gateway = URL.parse(options.gatewayOrigin);
  const gatewayWs = gateway ? `${gateway.protocol === "https:" ? "wss:" : "ws:"}//${gateway.host}` : "";
  const devWs = options.devOrigin ? URL.parse(options.devOrigin) : null;
  const connect = [
    "'self'",
    gateway?.origin ?? "",
    gatewayWs,
    ...(options.dev && devWs ? [`ws://${devWs.host}`] : []),
  ].filter(Boolean);
  return [
    "default-src 'self'",
    // Dev: the React refresh preamble is an inline module script.
    `script-src 'self'${options.dev ? " 'unsafe-inline'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    `connect-src ${connect.join(" ")}`,
    "frame-src 'self' blob: https: http://localhost:* http://127.0.0.1:*",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}
