import { z } from "zod";
import { acpAdapter } from "./acp.ts";

const index = z.object({ version: z.string().max(80), agents: z.unknown().array().max(4096) });
const agent = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/),
  name: z.string().trim().min(1).max(160),
  version: z.string().max(128),
  description: z.string().max(4096),
  icon: z.url({ protocol: /^https$/ }).optional(),
  distribution: z.object({
    binary: z.record(z.string(), z.unknown()).optional(),
    npx: z.object({ package: z.string() }).optional(),
    uvx: z.object({ package: z.string() }).optional(),
  }),
});

export const registryEntries = (value: unknown) => {
  const seen = new Set<string>();
  return index.parse(value).agents.flatMap((raw) => {
    const item = agent.safeParse(raw).data;
    if (!item || seen.has(item.id)) return [];
    seen.add(item.id);
    const { distribution, ...summary } = item;
    return [{ ...summary, formats: Object.keys(distribution) }];
  });
};

export async function fetchRegistry() {
  const response = await fetch("https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json", {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !response.body) throw new Error("Could not read agent catalog");
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 8 * 1024 * 1024) throw new Error("Agent catalog too large");
    chunks.push(Buffer.from(chunk));
  }
  return registryEntries(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export const localRegistryDriver = (trustedArgs: readonly string[]) =>
  acpAdapter(z.string().max(4096).array().max(64).parse(trustedArgs));
