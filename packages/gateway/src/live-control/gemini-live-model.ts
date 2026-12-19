import { createGeminiLiveClient, type GeminiLiveConnection } from "../onboarding/gemini-live.js";
import type { LiveModelConnect, LiveModelTool } from "./live-model.js";

/** Gemini's function declarations spell JSON Schema types in upper case. */
function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(Object.entries(schema).map(([key, value]) =>
    [key, key === "type" && typeof value === "string" ? value.toUpperCase() : toGeminiSchema(value)]));
}
/** A command is short; waiting a conversational 1.2 s for the speaker to finish would be most of the delay.
 * Shorter than this cut requests in two at a comma on real runs. */
const LIVE_CONTROL_SILENCE_MS = 600;
const toDeclaration = (tool: LiveModelTool) => ({ name: tool.name, description: tool.description, parameters: toGeminiSchema(tool.parameters) });
const text = (event: unknown) => (event && typeof event === "object" && "text" in event && typeof event.text === "string" ? event.text : "");

/**
 * Gemini Live as the live model. It reuses the gateway's existing Gemini Live
 * client, so the connection goes through the same platform relay as voice and
 * no provider key is held on the computer.
 */
export function createGeminiLiveModel(options: {
  connection: GeminiLiveConnection;
  model: string;
  createClient?: typeof createGeminiLiveClient;
}): LiveModelConnect {
  return async ({ system, tools, events }) => {
    const client = (options.createClient ?? createGeminiLiveClient)(options.connection, options.model, {
      systemInstruction: system,
      tools: [{ functionDeclarations: tools.map(toDeclaration) }],
      silenceDurationMs: LIVE_CONTROL_SILENCE_MS,
    });
    let closing = false;
    let reported = false;
    const lost = () => { if (closing || reported) return; reported = true; events.closed(); };
    client.on("tool_call", (event) => {
      if (!event || typeof event !== "object" || !("name" in event) || typeof event.name !== "string") return;
      const call = event as { id?: unknown; name: string; args?: unknown };
      events.toolCall({ id: typeof call.id === "string" ? call.id : "", name: call.name,
        args: call.args && typeof call.args === "object" && !Array.isArray(call.args) ? call.args as Record<string, unknown> : {} });
    });
    client.on("input_transcript", (event) => { const said = text(event); if (said) events.caption("owner", said); });
    client.on("output_transcript", (event) => { const said = text(event); if (said) events.caption("assistant", said); });
    client.on("audio", (event) => { if (event && typeof event === "object" && "data" in event && typeof event.data === "string") events.audio(event.data); });
    client.on("interrupted", () => events.interrupted());
    client.on("disconnected", lost);
    client.on("error", () => { console.warn("[live-control] live model connection error"); });
    await client.connect();
    return {
      sendAudio: (data) => client.sendAudio(data),
      sendText: (value) => client.sendText(value),
      sendFrame: (data) => client.sendVideo?.(data),
      sendToolResult: (id, _name, result) => client.sendToolResponse(id, result),
      close() { closing = true; client.close(); },
    };
  };
}
