import { describe, expect, it } from "vitest";
import { STUDIO_V2_MODULES } from "../../packages/gateway/src/server/studio-v2-startup";
import { PUBLIC_API_FEATURE_GATE_PORT, publicApiStudioModule } from "../../packages/gateway/src/public-api/studio-module";

function ports() {
  const values = new Map<string, unknown>();
  return {
    provide: (port: { id: string }, value: unknown) => { values.set(port.id, value); },
    get: <T,>(port: { id: string }) => (values.get(port.id) ?? null) as T | null,
    clear: () => values.clear(),
  };
}

describe("ws2-public-api module (D25)", () => {
  it("starts first and provides the real feature gate to other modules", async () => {
    expect(STUDIO_V2_MODULES[0]?.id).toBe("ws2-public-api");
    const p = ports();
    await publicApiStudioModule.start({ env: { MATRIX_FLAGS: "studio_v2,studio_v2_agents", MATRIX_STUDIO_V2_AGENTS: "on" }, handle: undefined, ports: p } as never);
    const gate = p.get<{ isEnabled(flag: string): Promise<boolean> }>(PUBLIC_API_FEATURE_GATE_PORT)!;
    expect(await gate.isEnabled("studio_v2_agents")).toBe(true);
    expect(await gate.isEnabled("studio_v2_rabbits")).toBe(false);
    expect(await gate.isEnabled("not_a_flag")).toBe(false);
  });

  it("honours a host kill switch", async () => {
    const p = ports();
    await publicApiStudioModule.start({ env: { MATRIX_FLAGS: "all", MATRIX_STUDIO_V2_AGENTS: "off" }, handle: undefined, ports: p } as never);
    expect(await p.get<{ isEnabled(flag: string): Promise<boolean> }>(PUBLIC_API_FEATURE_GATE_PORT)!.isEnabled("studio_v2_agents")).toBe(false);
  });
});
