// The composer names its AI route. Fault caught (Private Preview, 2026-12-15):
// with Matrix AI available but no default route, the bridge refused an
// unnamed request, so every prompt answered "could not reach your AI model".
import { describe, expect, it } from "vitest";
import type { AppAiRoute, AppAiRoutes } from "@matrix-os/contracts";
import { chooseComposeRoute } from "../../../packages/gateway/src/blackboard/compose-route.js";

const route = (modelId: string, over: Partial<AppAiRoute> = {}): AppAiRoute => ({
  harnessId: "matrix_ai", accountId: null, accessSourceId: "matrix_cloudflare", modelId,
  displayName: "Matrix AI", availability: "available", readiness: "ready", reason: null, ...over,
});
const selection = ({ harnessId, accountId, accessSourceId, modelId }: AppAiRoute) => ({ harnessId, accountId, accessSourceId, modelId });

describe("chooseComposeRoute", () => {
  it("uses the owner's default route when there is one", () => {
    const chosen = route("@cf/openai/gpt-oss-120b");
    const routes: AppAiRoutes = { routes: [route("@cf/deepseek-ai/deepseek-v4.1-flash-1017"), chosen], defaultRoute: selection(chosen) };
    expect(chooseComposeRoute(routes)).toEqual(selection(chosen));
  });

  it("falls back to Matrix AI's managed default model when no default is set", () => {
    const managed = route("@cf/deepseek-ai/deepseek-v4.1-flash-1017");
    const routes: AppAiRoutes = { routes: [route("@cf/zai-org/glm-5.3"), managed], defaultRoute: null };
    expect(chooseComposeRoute(routes)).toEqual(selection(managed));
  });

  it("otherwise takes the first available route and skips unavailable ones", () => {
    const own = route("claude-sonnet-5", { harnessId: "harness_claude_code", accessSourceId: "owner_claude_profile" });
    const routes: AppAiRoutes = { routes: [route("x", { availability: "unavailable", reason: "disabled" }), own], defaultRoute: null };
    expect(chooseComposeRoute(routes)).toEqual(selection(own));
  });

  it("returns null when nothing is available", () => {
    expect(chooseComposeRoute({ routes: [route("x", { availability: "unavailable", reason: "not_ready" })], defaultRoute: null })).toBeNull();
  });
});
