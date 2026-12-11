import { BotRecipeRefSchema, BotRecipeSetupContextSchema, type BotRecipeRef, type BotRecipeSetupContext } from "@matrix-os/contracts/bots";

type RecipeSetupContextRequest = (path: string, method: "GET", body?: undefined, options?: { signal?: AbortSignal }) => Promise<unknown>;

/** Reads the exact catalog version through the host's authenticated, selected-runtime transport. */
export async function readBotRecipeSetupContext(
  request: RecipeSetupContextRequest, ref: BotRecipeRef, options?: { signal?: AbortSignal },
): Promise<BotRecipeSetupContext> {
  const { recipeId, version } = BotRecipeRefSchema.parse(ref);
  options?.signal?.throwIfAborted();
  const path = `/api/chat-agents/bot-recipes/${encodeURIComponent(recipeId)}/${encodeURIComponent(version)}/setup-context`;
  const reply = options?.signal ? await request(path, "GET", undefined, options) : await request(path, "GET");
  const context = BotRecipeSetupContextSchema.parse(reply);
  if (context.recipeId !== recipeId || context.version !== version) throw new Error("Recipe setup context does not match the requested version");
  return context;
}
