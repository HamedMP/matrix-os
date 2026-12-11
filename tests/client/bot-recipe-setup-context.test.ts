import { describe, expect, it, vi } from "vitest";
import { readBotRecipeSetupContext } from "@matrix-os/client";
import { createBotClient } from "../../packages/ui/src/chat-agents/bots/client.js";

const ref = { recipeId: "writing:bot", version: "2026-09-27.1" };
const context = { ...ref, name: "Writing Bot", description: "Prepare a draft", output: "A draft",
  instructions: "Write a concise draft.", capabilities: [], skills: [], integrations: [], mcpServers: [] };

describe("bound recipe setup context", () => {
  it("reads the exact recipe and forwards cancellation through the selected-runtime request", async () => {
    const request = vi.fn(async () => context);
    const signal = new AbortController().signal;
    await expect(readBotRecipeSetupContext(request, ref, { signal })).resolves.toEqual(context);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "/api/chat-agents/bot-recipes/writing%3Abot/2026-09-27.1/setup-context", "GET", undefined, { signal });
  });

  it("rejects an invalid recipe reference before calling the transport", async () => {
    const request = vi.fn();
    await expect(readBotRecipeSetupContext(request, { ...ref, recipeId: "../other" })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([{ ...context, version: "1" }, { ...context, instructions: "x".repeat(8001) }])(
    "rejects a mismatched or invalid response through the safe BotClient boundary", async (response) => {
      const bot = createBotClient(vi.fn(async () => response));
      await expect(bot.recipeSetupContext?.(ref)).rejects.toMatchObject({ name: "BotClientError", status: null, message: "Bots are temporarily unavailable." });
    },
  );

  it("keeps an unavailable catalog on the bound client and hides the transport body", async () => {
    const request = vi.fn(async () => { throw Object.assign(new Error("unavailable fixture details"), { status: 503 }); });
    const bot = createBotClient(request);
    await expect(bot.recipeSetupContext?.(ref)).rejects.toMatchObject({ name: "BotClientError", status: 503, message: "Bots are temporarily unavailable." });
    expect(request).toHaveBeenCalledOnce();
  });
});
