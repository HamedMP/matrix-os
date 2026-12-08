/**
 * Old Settings section ids and Figma pointer frames that land on a canonical
 * page (spec 2792 LC-11, LC-15). One hop only; an unknown id passes through.
 */
const REDIRECTS: Readonly<Record<string, string>> = {
  agent: "agents-providers",
  providers: "agents-providers",
  "3g.1": "agents-providers",
  "ai-usage": "usage",
  "3g.2": "usage",
  "11.1": "usage",
  services: "integrations",
  computers: "runtime",
  mcps: "mcp",
  "12.1": "mcp",
  "3g.5": "mcp",
  "21.1": "appearance",
  "3g.13": "appearance",
  "18.1": "voice",
  "24.5": "voice",
  "3g.15": "account",
  "3g.16": "billing",
  "3g.18": "system",
};

export function resolveSettingsSectionId(id: string): string {
  return Object.hasOwn(REDIRECTS, id) ? REDIRECTS[id]! : id;
}
