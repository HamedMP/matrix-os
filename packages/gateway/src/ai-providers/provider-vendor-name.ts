/** Brand spelling for a provider vendor id. */
const VENDOR_NAMES: Readonly<Record<string, string>> = {
  alibaba: "Alibaba", amazon: "Amazon", anthropic: "Anthropic", cloudflare: "Cloudflare Workers AI", deepseek: "DeepSeek",
  google: "Google", meta: "Meta", mistral: "Mistral", moonshotai: "Moonshot AI", openai: "OpenAI", opencode: "OpenCode",
  openrouter: "OpenRouter", xai: "xAI", zai: "Z.ai",
};

export function providerVendorName(id: string): string {
  return Object.hasOwn(VENDOR_NAMES, id) ? VENDOR_NAMES[id]! : id.slice(0, 1).toUpperCase() + id.slice(1);
}
