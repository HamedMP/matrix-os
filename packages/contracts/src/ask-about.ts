/**
 * "Ask about this" (spec 2788 ASK-1..ASK-4): what an office app publishes
 * about the owner's current selection. The text is untrusted document or
 * mail content; it is always wrapped as external content before any prompt.
 */
import { z } from "zod/v4";
import { AppIdentitySchema } from "#app-capabilities";
import { AppFilePathSchema } from "#app-files";

export const ASK_ABOUT_MAX_TEXT = 4_000;
export const ASK_ABOUT_MAX_SURROUNDING = 16_000;

export const AskAboutKindSchema = z.enum(["text", "cell", "range", "event", "message"]);
export type AskAboutKind = z.infer<typeof AskAboutKindSchema>;

export const AskAboutContextSchema = z.strictObject({
  app: AppIdentitySchema,
  kind: AskAboutKindSchema,
  text: z.string().max(ASK_ABOUT_MAX_TEXT),
  surrounding: z.string().max(ASK_ABOUT_MAX_SURROUNDING),
  anchor: z.strictObject({ label: z.string().max(120), ref: z.string().max(256) }),
  source: z.strictObject({ title: z.string().max(255), path: AppFilePathSchema.optional() }),
});
export type AskAboutContext = z.infer<typeof AskAboutContextSchema>;

/**
 * The overlay's context reference.
 * swarm-stub: AgentContextRef from WS-14 (`openMatrixAgent({ context })`, spec 2791 OV-7).
 * Replace with the WS-14 schema when it lands; the mapping below stays WS-10's.
 */
export interface AgentContextRefStub {
  kind: "selection";
  app: string;
  label: string;
  ref: string;
  text: string;
  title: string;
  path?: string;
}

export function askAboutToAgentContextRef(context: AskAboutContext): AgentContextRefStub {
  return {
    kind: "selection", app: context.app, label: context.anchor.label, ref: context.anchor.ref,
    text: context.text, title: context.source.title, ...(context.source.path ? { path: context.source.path } : {}),
  };
}
