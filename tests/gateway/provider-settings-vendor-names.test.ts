import { describe, expect, it } from "vitest";
import { initialProviderSettingsConfiguration } from "../../packages/gateway/src/ai-providers/provider-settings-persistence.js";
import { projectProviderSettings } from "../../packages/gateway/src/ai-providers/provider-settings-projector.js";
import { providerSettingsCanonicalFixture, PROVIDER_SETTINGS_NOW as now } from "./provider-settings-test-support.js";

// Fault: model providers were named by capitalising the vendor id, so Settings showed "Openai" and "Moonshotai".
describe("model provider names in the Settings snapshot", () => {
  it("uses each vendor's brand spelling", async () => {
    const canonical = providerSettingsCanonicalFixture();
    const template = canonical.models[0]!;
    canonical.models.push(
      { ...template, id: "fixture-openai", vendor: "openai" },
      { ...template, id: "fixture-moonshot", vendor: "moonshotai" },
      { ...template, id: "fixture-openrouter", vendor: "openrouter" },
      { ...template, id: "fixture-cloudflare", vendor: "cloudflare" },
    );
    const snapshot = await projectProviderSettings({ canonical, config: initialProviderSettingsConfiguration(canonical), now, supportedActions: [] });
    const names = Object.fromEntries(snapshot.modelProviders.map(provider => [provider.id, provider.displayName]));
    expect(names).toMatchObject({
      openai: "OpenAI",
      moonshotai: "Moonshot AI",
      openrouter: "OpenRouter",
      cloudflare: "Cloudflare Workers AI",
    });
  });
});
