import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentProviderSummary } from "@matrix-os/contracts";
import {
  createGenericHarnessModelCatalogReader,
  MAX_DISCOVERED_PROVIDERS,
  parseOpenCodeModelCatalog,
  parsePiModelCatalog,
} from "../../packages/gateway/src/ai-providers/generic-harness-model-catalog.js";
import { createNativeCodingModelCatalogSource } from "../../packages/gateway/src/chat/native-coding-model-catalog.js";

describe("generic harness model catalog", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("does not offer OpenCode models from a PATH install when Chat's runtime binary is missing", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "opencode-catalog-runtime-"));
    try {
      const ownerBin = join(homePath, ".local", "bin");
      const nodePrefix = join(homePath, "runtime");
      const runtimeBin = join(nodePrefix, "bin");
      await mkdir(ownerBin, { recursive: true });
      await mkdir(runtimeBin, { recursive: true });
      await writeFile(join(ownerBin, "opencode"), "#!/bin/sh\nprintf 'opencode/path-model\\n'\n", { mode: 0o700 });
      vi.stubEnv("MATRIX_NODE_PREFIX", nodePrefix);
      const reader = createGenericHarnessModelCatalogReader({ homePath, enabledHarnesses: ["opencode"] });
      const chatCatalog = createNativeCodingModelCatalogSource({ homePath });
      const provider: AgentProviderSummary = {
        id: "opencode", displayName: "OpenCode", kind: "opencode", availability: "available",
        installStatus: "installed", authStatus: "unknown", supportedModes: ["default"], defaultMode: "default", setupActions: [],
      };

      await expect(chatCatalog(provider)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await reader.getCatalog()).toMatchObject({ accessSources: [], failures: ["opencode"] });

      await writeFile(join(runtimeBin, "opencode"), "#!/bin/sh\nprintf 'opencode/runtime-model\\n'\n", { mode: 0o700 });
      await expect(chatCatalog(provider)).resolves.toMatchObject({ models: [{ id: "opencode:runtime-model" }] });
      expect(await reader.getCatalog({ refresh: true })).toMatchObject({
        accessSources: [{ eligibleModelIds: ["opencode:runtime-model"] }],
        failures: [],
      });
    } finally {
      await rm(homePath, { recursive: true, force: true });
    }
  });

  it("keeps passive OpenCode discovery off even after an explicit listing populated the cache", async () => {
    let disabled = true;
    const run = vi.fn(async (command: string) => ({
      stdout: basename(command) === "opencode" ? "opencode/big-pickle\n" : "provider model\nlocal example\n", stderr: "",
    }));
    const reader = createGenericHarnessModelCatalogReader({ homePath: "/missing-test-home",
      enabledHarnesses: ["pi", "opencode"], run, openCodeDisabled: async () => disabled });
    const readOpenCode = () => run.mock.calls.filter(([command]) => basename(command) === "opencode");

    const passive = await reader.getCatalog({ refresh: true });
    expect(passive.accessSources.map(source => source.harness)).toEqual(["pi"]);
    expect(readOpenCode()).toHaveLength(0);

    const explicit = await reader.getCatalog({ includeDisabledOpenCodeDiscovery: true });
    expect(explicit.accessSources.some(source => source.harness === "opencode")).toBe(true);
    expect(readOpenCode()).toHaveLength(1);

    expect((await reader.getCatalog()).accessSources.map(source => source.harness)).toEqual(["pi"]);
    expect(readOpenCode()).toHaveLength(1);
    disabled = false;
    expect((await reader.getCatalog()).accessSources.some(source => source.harness === "opencode")).toBe(true);
  });

  it("serves the last listing after idle while ordinary and forced reads share one refresh", async () => {
    let time = Date.UTC(2026, 11, 9);
    const listed = Promise.withResolvers<void>();
    let updating = false;
    const run = vi.fn(async (command: string) => {
      if (updating) await listed.promise;
      const model = updating ? "new" : "old";
      return { stdout: basename(command) === "opencode" ? `opencode/${model}\n` : `provider model\nlocal ${model}\n`, stderr: "" };
    });
    const reader = createGenericHarnessModelCatalogReader({ homePath: "/missing-test-home",
      enabledHarnesses: ["pi", "opencode"], run, now: () => new Date(time), openCodeDisabled: async () => false });
    await reader.getCatalog();
    time += 60_001;
    updating = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const stale = await Promise.race([
        Promise.all([reader.getCatalog(), reader.getCatalog()]),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("idle Chat waited for CLI")), 500); }),
      ]);
      for (const result of stale) expect(result.providers.flatMap(provider => provider.models.map(model => model.id)).sort())
        .toEqual(["local:old", "opencode:old"]);
      const forced = reader.getCatalog({ refresh: true });
      await Promise.resolve(); // Let the forced read cross the saved-policy check before the CLI finishes.
      listed.resolve();
      expect((await forced).accessSources.flatMap(source => source.eligibleModelIds).sort()).toEqual(["local:new", "opencode:new"]);
      expect((await reader.getCatalog()).providers).toEqual((await forced).providers);
      expect(run).toHaveBeenCalledTimes(4);
    } finally { listed.resolve(); clearTimeout(timer); }
  });

  it("keeps OpenCode selectable beyond the foreground deadline and publishes the completed replacement", async () => {
    vi.useFakeTimers();
    const listed = Promise.withResolvers<{ stdout: string; stderr: string }>();
    try {
      const run = vi.fn().mockResolvedValueOnce({ stdout: "opencode/old", stderr: "" }).mockReturnValue(listed.promise);
      const reader = createGenericHarnessModelCatalogReader({ homePath: "/missing-test-home", enabledHarnesses: ["opencode"], run });
      await reader.getCatalog();
      await vi.advanceTimersByTimeAsync(60_001);
      expect((await reader.getCatalog()).providers[0]?.models[0]?.id).toBe("opencode:old");
      await vi.advanceTimersByTimeAsync(6_001);
      expect((await reader.getCatalog()).accessSources[0]?.eligibleModelIds).toEqual(["opencode:old"]);
      listed.resolve({ stdout: "opencode/new", stderr: "" });
      await vi.advanceTimersByTimeAsync(0);
      expect((await reader.getCatalog()).accessSources[0]?.eligibleModelIds).toEqual(["opencode:new"]);
      expect(run).toHaveBeenCalledTimes(2);
    } finally { listed.resolve({ stdout: "", stderr: "" }); vi.useRealTimers(); }
  });

  it("keeps a single cold OpenCode discovery running while Settings can return Pi and retry", async () => {
    vi.useFakeTimers();
    try {
      let finish!: (value: { stdout: string; stderr: string }) => void;
      const cold = new Promise<{ stdout: string; stderr: string }>(resolve => { finish = resolve; });
      const run = vi.fn(async (command: string) => basename(command) === "opencode" ? cold
        : { stdout: "provider model\nlocal example\n", stderr: "" });
      const reader = createGenericHarnessModelCatalogReader({ homePath: "/missing-test-home",
        enabledHarnesses: ["pi", "opencode"], run, openCodeDisabled: async () => false });
      const first = reader.getCatalog();
      await vi.waitFor(() => expect(run).toHaveBeenCalledWith(expect.stringMatching(/[/\\]opencode$/), ["models"], expect.objectContaining({ timeoutMs: 90_000 })));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await first).toMatchObject({ failures: ["opencode"], providers: [{ id: "local" }] });

      const retry = reader.getCatalog({ refresh: true });
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await retry).failures).toEqual(["opencode"]);
      await vi.advanceTimersByTimeAsync(55_000);
      finish({ stdout: "opencode/big-pickle\n", stderr: "" });
      const ready = await reader.getCatalog();
      expect(ready.failures).toEqual([]);
      expect(ready.accessSources.find(source => source.harness === "opencode")?.eligibleModelIds).toEqual(["opencode:big-pickle"]);
      expect(run.mock.calls.filter(([command]) => basename(command) === "opencode")).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("does not turn Pi diagnostic prose into ready providers", () => {
    expect(parsePiModelCatalog("No models available.\nRun pi to configure a provider.\nWarning: credentials unavailable\n")).toEqual([]);
  });

  it("parses Pi's authenticated provider table into executable provider/model references", () => {
    expect(parsePiModelCatalog(`
provider      model                context  max-out  thinking  images
openai-codex  gpt-5.6-sol          272K     128K     yes       yes
openai-codex  gpt-5.6-terra        272K     128K     yes       yes
`)).toEqual([
      {
        providerId: "openai-codex",
        providerDisplayName: "OpenAI Codex",
        modelId: "openai-codex:gpt-5.6-sol",
        modelDisplayName: "GPT-5.6 Sol",
      },
      {
        providerId: "openai-codex",
        providerDisplayName: "OpenAI Codex",
        modelId: "openai-codex:gpt-5.6-terra",
        modelDisplayName: "GPT-5.6 Terra",
      },
    ]);
  });

  it("parses Pi tables by their provider and model headers across valid format variations", () => {
    expect(parsePiModelCatalog(`
status  provider      model          context   max-output  tools      images
ready   openai-codex  gpt-5.6-sol    272,000   unlimited   supported  ✓
ready   baseten       zai/glm-5.3    n/a       64k         disabled   -
`)).toEqual([
      {
        providerId: "openai-codex",
        providerDisplayName: "OpenAI Codex",
        modelId: "openai-codex:gpt-5.6-sol",
        modelDisplayName: "GPT-5.6 Sol",
      },
      {
        providerId: "baseten",
        providerDisplayName: "Baseten",
        modelId: "baseten:zai/glm-5.3",
        modelDisplayName: "GLM-5.3",
      },
    ]);
  });

  it("requires a Pi table header and rejects diagnostic prose that resembles columns", () => {
    expect(parsePiModelCatalog(`
warning credentials unavailable retry later now please
openai-codex gpt-5.6-sol 272K 128K yes yes
`)).toEqual([]);
  });

  it("parses OpenCode's provider/model lines without losing nested model slugs", () => {
    expect(parseOpenCodeModelCatalog(`
opencode/big-pickle
baseten/deepseek-ai/DeepSeek-V4-Pro
zai-coding-plan/glm-5.3
not a model
`)).toEqual([
      {
        providerId: "opencode",
        providerDisplayName: "OpenCode",
        modelId: "opencode:big-pickle",
        modelDisplayName: "Big Pickle",
      },
      {
        providerId: "baseten",
        providerDisplayName: "Baseten",
        modelId: "baseten:deepseek-ai/DeepSeek-V4-Pro",
        modelDisplayName: "DeepSeek V4 Pro",
      },
      {
        providerId: "zai-coding-plan",
        providerDisplayName: "Z.AI Coding Plan",
        modelId: "zai-coding-plan:glm-5.3",
        modelDisplayName: "GLM-5.3",
      },
    ]);
  });

  it("projects each live catalog as a harness-owned access route and degrades independently", async () => {
    vi.stubEnv("NO_COLOR", "");
    const run = vi.fn(async (command: string) => {
      if (basename(command) === "pi") throw new Error("private command failure");
      return { stdout: "openai/gpt-5.6-sol\nbaseten/zai-org/GLM-5.3\n", stderr: "" };
    });
    const reader = createGenericHarnessModelCatalogReader({
      homePath: "/home/matrix/home",
      enabledHarnesses: ["pi", "opencode"],
      openCodeDisabled: async () => false,
      run,
      now: () => new Date("2026-08-31T12:00:00.000Z"),
    });

    const catalog = await reader.getCatalog({ refresh: true });

    expect(run).toHaveBeenCalledWith(expect.stringMatching(/(?:^|\/)pi$/), [
      "--list-models", "--offline", "--no-extensions", "--no-skills",
      "--no-prompt-templates", "--no-context-files", "--no-approve",
    ], expect.objectContaining({
      cwd: "/home/matrix/home",
      timeoutMs: 5_000,
      maxOutputBytes: 256 * 1024,
    }));
    expect(run).toHaveBeenCalledWith(expect.stringMatching(/[/\\]opencode$/), ["models"], expect.objectContaining({
      env: expect.objectContaining({
        HOME: "/home/matrix/home", NO_COLOR: "1",
        OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1",
      }),
    }));
    expect(catalog.providers.map((provider) => provider.displayName)).toEqual(["Baseten", "OpenAI"]);
    expect(catalog.accessSources).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: "harness_profile",
        harness: "opencode",
        providerId: "openai",
        displayName: "OpenCode account",
        eligibleModelIds: ["openai:gpt-5.6-sol"],
      }),
      expect.objectContaining({
        kind: "harness_profile",
        harness: "opencode",
        providerId: "baseten",
        displayName: "OpenCode account",
        eligibleModelIds: ["baseten:zai-org/GLM-5.3"],
      }),
    ]));
    expect(catalog.failures).toEqual(["pi"]);
    expect(JSON.stringify(catalog)).not.toContain("private command failure");
  });

  it("caps the merged provider catalog when Pi and OpenCode expose disjoint model sets", async () => {
    const piModels = ["provider model context max-out thinking images",
      ...Array.from({ length: 256 }, (_, index) => `openai model-${index} 128K 16K yes no`)].join("\n");
    const openCodeModels = Array.from({ length: 256 }, (_, index) => `openai/model-${index + 256}`).join("\n");
    const reader = createGenericHarnessModelCatalogReader({
      homePath: "/home/matrix/home",
      enabledHarnesses: ["pi", "opencode"],
      openCodeDisabled: async () => false,
      run: vi.fn(async (command: string) => ({
        stdout: basename(command) === "opencode" ? openCodeModels : piModels,
        stderr: "",
      })),
    });

    const catalog = await reader.getCatalog({ refresh: true });

    expect(catalog.providers).toHaveLength(1);
    expect(catalog.providers[0]!.models).toHaveLength(256);
  });

  it("fails a harness closed when the shared provider cap omits its discovered routes", async () => {
    const piModels = [
      "provider model context max-out thinking images",
      ...Array.from(
        { length: MAX_DISCOVERED_PROVIDERS },
        (_, index) => `pi-provider-${index} model-${index} 128K 16K yes no`,
      ),
    ].join("\n");
    const openCodeModels = [
      "opencode-provider-0/model-0",
      "opencode-provider-1/model-1",
    ].join("\n");
    const reader = createGenericHarnessModelCatalogReader({
      homePath: "/home/matrix/home",
      enabledHarnesses: ["pi", "opencode"],
      openCodeDisabled: async () => false,
      run: vi.fn(async (command: string) => ({
        stdout: basename(command) === "opencode" ? openCodeModels : piModels,
        stderr: "",
      })),
    });

    const catalog = await reader.getCatalog({ refresh: true });
    const visibleModelsByProvider = new Map(catalog.providers.map((provider) => [
      provider.id,
      new Set(provider.models.map((model) => model.id)),
    ]));

    expect(catalog.providers.length).toBeLessThanOrEqual(MAX_DISCOVERED_PROVIDERS);
    expect(catalog.accessSources.every((source) => source.eligibleModelIds.every((modelId) =>
      visibleModelsByProvider.get(source.providerId)?.has(modelId) === true))).toBe(true);
    expect(catalog.accessSources).toContainEqual(expect.objectContaining({ harness: "pi" }));
    expect(catalog.accessSources).not.toContainEqual(expect.objectContaining({ harness: "opencode" }));
    expect(catalog.failures).not.toContain("pi");
    expect(catalog.failures).toContain("opencode");
  });
});
