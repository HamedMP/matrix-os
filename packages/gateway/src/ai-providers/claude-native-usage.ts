import { createClaudeNativeCredentialReader } from "./claude-native-credential.js";
import { z } from "zod/v4";
import type { ProviderAllowanceWindow } from "@matrix-os/contracts";
import type { CodexNativeAccountMetadata } from "./codex-native-account-metadata.js";

type Usage = NonNullable<CodexNativeAccountMetadata["usage"]>;
const WindowSchema = z.object({
  utilization: z.number().finite().min(0).max(100), resets_at: z.iso.datetime({offset:true}).nullable(),
});
const LimitSchema = z.object({
  kind: z.enum(["session", "weekly_all", "weekly_scoped"]),
  percent: WindowSchema.shape.utilization,
  resets_at: WindowSchema.shape.resets_at,
  scope: z.object({ model: z.object({ display_name: z.string().max(30).regex(/^[A-Za-z0-9]+(?:[ .-][A-Za-z0-9]+)*$/) }).nullish() }).nullish(),
});
const claudeWindows = [
  ["five_hour", "5h"], ["seven_day", "Weekly"], ["seven_day_opus", "Opus weekly"],
  ["seven_day_sonnet", "Sonnet weekly"], ["seven_day_routines", "Routines"], ["seven_day_cowork", "Cowork"],
] as const;

export function normalizeClaudeNativeUsage(raw: unknown, now: Date): Usage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const record = raw as Record<string, unknown>;
  const windows: ProviderAllowanceWindow[] = [];
  function add(id: string, label: string, percent: number, reset: string | null) {
    if (windows.length >= 12 || windows.some(window => window.id === id)) return;
    if (reset !== null && Date.parse(reset) <= +now) return;
    windows.push({ id, label, usedBasisPoints: Math.round(percent * 100),
      resetsAt: reset === null ? null : new Date(reset).toISOString() });
  }
  for (const [id, label] of claudeWindows) {
    const parsed = WindowSchema.safeParse(record[id]);
    if (parsed.success) add(id, label, parsed.data.utilization, parsed.data.resets_at);
  }
  if (Array.isArray(record.limits) && record.limits.length <= 256) {
    for (const entry of record.limits) {
      const parsed = LimitSchema.safeParse(entry);
      if (!parsed.success) continue;
      const { kind, percent, resets_at, scope } = parsed.data;
      const model = scope?.model?.display_name;
      if (kind === "session") add("five_hour", "5h", percent, resets_at);
      else if (kind === "weekly_all") add("seven_day", "Weekly", percent, resets_at);
      else if (model && model.toLowerCase() !== "all models") {
        add("seven_day_" + model.toLowerCase().replaceAll(" ", "_"), model + " weekly", percent, resets_at);
      }
    }
  }
  const summary = windows.find(window => window.id === "five_hour") ?? windows.find(window => window.id === "seven_day") ?? windows[0];
  if (!summary) return;
  return {kind:"subscription_allowance", authority:"provider_allowance", state:"current", scope:"account",
    usedBasisPoints:summary.usedBasisPoints, resetsAt:summary.resetsAt, asOf:now.toISOString(), windows};
}

/** Read-only native Linux credential authority. Tokens never enter snapshots or logs. */
export function createClaudeNativeUsageReader(input: {homePath:string; now?:()=>Date; fetch?:typeof fetch}) {
  const now = input.now ?? (() => new Date());
  const credential = createClaudeNativeCredentialReader({ ...input, scope: "user:profile", now });
  type Observation = {usage:Usage; isCurrent:()=>Promise<boolean>};
  let pending:Promise<Observation|null>|null=null;
  let cached:{proof:string; until:number; observation:Observation|null}|null=null;
  const fresh = (usage:Usage) => (usage.windows ?? [usage]).every(window => !window.resetsAt || Date.parse(window.resetsAt) > +now());
  return ():Promise<Observation|null> => {
    if (!pending) pending=(async()=>{
      const before = await credential();
      if (!before) {cached=null;return null;}
      if (cached?.proof === before.proof && cached.until > +now()) {
        // A failed probe keeps its short cooldown. A successful window that
        // reset during the longer TTL must fetch the next authoritative window.
        if (!cached.observation || fresh(cached.observation.usage)) return cached.observation;
      }
      cached={proof:before.proof,until:+now()+60_000,observation:null};
      try {
        const response=await (input.fetch ?? fetch)("https://api.anthropic.com/api/oauth/usage",{
          headers:{Authorization:`Bearer ${before.token}`,"anthropic-beta":"oauth-2025-04-20"},
          signal:AbortSignal.timeout(5000),redirect:"error",
        });
        if (!response.ok || !response.body) {await response.body?.cancel();return null;}
        const reader=response.body.getReader(); const chunks:Uint8Array[]=[];let size=0;
        try {
          for (;;) {
            const part=await reader.read();if (part.done) break;
            size+=part.value.byteLength;if(size>65_536){await reader.cancel();return null;}chunks.push(part.value);
          }
        } finally {reader.releaseLock();}
        const usage=normalizeClaudeNativeUsage(JSON.parse(Buffer.concat(chunks).toString("utf8")),now());
        const proof=before.proof;
        if(!usage || (await credential())?.proof !== proof)return null;
        const observation={usage,isCurrent:async()=>fresh(usage) && (await credential())?.proof === proof};
        cached={proof,until:+now()+300_000,observation};return observation;
      } catch(error:unknown) {
        console.warn("[provider-settings] Claude usage unavailable:",error instanceof Error ? error.name : "UnknownError");
        return null;
      }
    })().finally(()=>{pending=null;});
    return pending;
  };
}
