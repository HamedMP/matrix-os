/**
 * The live model port (spec 2798). One realtime multimodal model is held open
 * for a whole session: it hears the owner, reads what it is told about the
 * screen, and acts only by calling tools. Adapters translate one provider.
 */
export interface LiveModelTool {
  name: string;
  description: string;
  /** JSON Schema for the arguments, in the provider-neutral lower-case form. */
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
}

export interface LiveModelToolCall { id: string; name: string; args: Record<string, unknown> }

export interface LiveModelEvents {
  toolCall(call: LiveModelToolCall): void;
  /** Transcript of what the owner said or what the model is saying. */
  caption(role: "owner" | "assistant", text: string): void;
  /** Base64 PCM of the model's speech. */
  audio(data: string): void;
  /** The owner spoke over the model. */
  interrupted(): void;
  /** The connection ended and will not come back. */
  closed(): void;
}

export interface LiveModelSession {
  /** Base64 16 kHz mono PCM16. */
  sendAudio(data: string): void;
  sendText(text: string): void;
  /** One base64 JPEG of the screen. Absent on a model that cannot take pictures. */
  sendFrame?(data: string): void;
  sendToolResult(id: string, name: string, result: Record<string, unknown>): void;
  close(): void;
}

export type LiveModelConnect = (options: {
  system: string;
  tools: LiveModelTool[];
  events: LiveModelEvents;
}) => Promise<LiveModelSession>;
