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

describe("account labels in provider Settings", () => {
  function openAiAccount(accountLabel: string | null = null) {
    const canonical = providerSettingsCanonicalFixture();
    canonical.accounts = canonical.accounts.map(account => ({ ...account, vendor: "openai", accountLabel }));
    canonical.accessSources = canonical.accessSources.map(source => ({ ...source, vendor: "openai" }));
    canonical.instances = canonical.instances.map(instance => ({ ...instance, vendor: "openai" }));
    canonical.models = canonical.models.map(model => ({ ...model, vendor: "openai" }));
    return canonical;
  }

  it("brands the default label when building saved accounts", () => {
    const config = initialProviderSettingsConfiguration(openAiAccount());
    expect(config.accountProfiles).toMatchObject([{ displayName: "OpenAI account" }]);
  });

  it("brands the fallback for a discovered account without a saved profile", async () => {
    const canonical = openAiAccount();
    const config = { ...initialProviderSettingsConfiguration(canonical), accountProfiles: [] };
    const snapshot = await projectProviderSettings({ canonical, config, now, supportedActions: [] });
    expect(snapshot.accounts).toMatchObject([{ displayName: "OpenAI account" }]);
  });

  it("preserves a supplied label and a previously saved custom label", async () => {
    const canonical = openAiAccount("my OpenAI work seat");
    const config = initialProviderSettingsConfiguration(canonical);
    expect(config.accountProfiles).toMatchObject([{ displayName: "my OpenAI work seat" }]);
    config.accountProfiles[0]!.displayName = "openai account";
    const named = await projectProviderSettings({ canonical, config, now, supportedActions: [] });
    expect(named.accounts).toMatchObject([{ displayName: "my OpenAI work seat" }]);
    const unnamed = await projectProviderSettings({ canonical: openAiAccount(), config, now, supportedActions: [] });
    expect(unnamed.accounts).toMatchObject([{ displayName: "openai account" }]);
  });
});
