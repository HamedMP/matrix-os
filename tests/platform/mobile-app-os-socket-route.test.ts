import { describe, expect, it } from "vitest";
import { appOsSocketUrl } from "../../apps/mobile/lib/app-os-socket-url.js";
import { buildExplicitVmWebSocketUpstreamPath, readExplicitVmWebSocketRoute } from "../../packages/platform/src/session-routing-identity.js";
import { getWebSocketUpgradeToken, stripWebSocketUpgradeToken } from "../../packages/platform/src/ws-upgrade.js";

// Fault detected: an app's socket reaching a computer other than the one that described its installation.
describe("the App OS socket of Native Mobile in the platform's upgrade route", () => {
  const installation = "a".repeat(64);
  it.each([["/vm/alice", "primary"], ["/vm/alice?runtime=preview-1", "preview-1"]])("names the computer of %s", (gatewayPath, runtimeSlot) => {
    const url = new URL(appOsSocketUrl(`https://app.matrix-os.com${gatewayPath}`, { app: "games/chess", installation, token: "short-lived" }));
    const path = `${url.pathname}${url.search}`;
    expect(readExplicitVmWebSocketRoute(path)).toEqual({ handle: "alice", runtimeSlot, upstreamPath: "/ws/app-os" });
    const upstream = buildExplicitVmWebSocketUpstreamPath(path);
    expect(getWebSocketUpgradeToken(upstream)).toBe("short-lived");
    // What the gateway gets: no token, and nothing else that names a computer.
    expect(stripWebSocketUpgradeToken(upstream)).toBe(`/ws/app-os?app=games%2Fchess&installation=${installation}`);
  });
});
