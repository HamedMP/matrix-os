import type { RequestPrincipal } from "../request-principal.js";
import { createGatewayAllowedOriginController } from "../server/browser-setup-origin.js";
import { resolveWebSocketOriginPolicy } from "../server/websocket-origin-gate.js";

export type ShellOriginContext = { req: { header(name: string): string | undefined } };

/**
 * Whether no page but Matrix's own shell can have started the request. The
 * owner's credentials do not say that: an ingress or a cookie can add them to
 * any page's request.
 *
 * The shell's origins are the configured ones: `SHELL_ORIGIN` or the managed
 * app's URL, and the tailnet name in a private access mode. On a managed
 * computer also the host the platform names. It replaces that header on
 * everything it verified. A self-hosted ingress passes a caller's own value on,
 * so it counts nowhere else.
 *
 * Native clients send no Origin, or the gateway's own. Plain HTTP has no
 * Sec-Fetch headers, so there Origin alone decides. A sandboxed document's is "null".
 */
export function createShellOriginCheck(env: NodeJS.ProcessEnv): (context: ShellOriginContext, principal: RequestPrincipal) => boolean {
  const policy = resolveWebSocketOriginPolicy(env, createGatewayAllowedOriginController(env));
  return (context, principal) => {
    const origin = context.req.header("origin");
    if (origin === undefined) return ["same-origin", "none"].includes(context.req.header("sec-fetch-site") ?? "none");
    return policy.isAllowed(origin)
      || (principal.source === "platform-verified" && origin === `https://${context.req.header("x-forwarded-host")}`);
  };
}
