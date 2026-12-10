import { z } from "zod/v4";
import {
  SafeVoiceErrorCodeSchema,
  VoiceAudioDataSchema,
  VoiceEpochSchema,
  VoiceOpaqueIdSchema,
  VoiceSeqSchema,
  VoiceSessionTicketSchema,
  VOICE_SESSION_LIMITS,
} from "./voice-session.js";

export const DICTATION_STREAM_PATH = "/ws/speech/dictation" as const;
export const DICTATION_STREAM_MAX_FRAME_BYTES = 16 * 1024;
const encoder = new TextEncoder();

/** Call before JSON decoding on both sides of the socket. */
export function isDictationStreamFrameWithinLimit(frame: string): boolean {
  return frame.length <= DICTATION_STREAM_MAX_FRAME_BYTES
    && encoder.encode(frame).byteLength <= DICTATION_STREAM_MAX_FRAME_BYTES;
}

export const CreateDictationSessionRequestSchema = z.object({
  chatId: VoiceOpaqueIdSchema.optional(),
  locale: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/).optional(),
}).strict();

export const CreateDictationSessionResponseSchema = z.object({
  ticket: VoiceSessionTicketSchema,
  wsPath: z.literal(DICTATION_STREAM_PATH),
  engine: z.literal("cloud_live"),
}).strict();

/** Audio is mono; the caller can finish and await a transcript or cancel the turn. */
export const DictationClientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"),
    input: z.object({ codec: z.literal("pcm_s16le"), sampleRateHz: z.literal(16_000) }).strict(),
  }).strict(),
  z.object({ type: z.literal("audio"), seq: VoiceSeqSchema, data: VoiceAudioDataSchema }).strict(),
  z.object({ type: z.literal("finish") }).strict(),
  z.object({ type: z.literal("cancel") }).strict(),
]);

const stamp = { epoch: VoiceEpochSchema, seq: VoiceSeqSchema };
const segment = { ...stamp, segmentId: VoiceOpaqueIdSchema };
const text = z.string().max(VOICE_SESSION_LIMITS.maxTranscriptChars);

/** A provisional frame replaces its segment; only a nonblank final settles it. */
export const DictationServerFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), ...stamp }).strict(),
  z.object({ type: z.literal("transcript.provisional"), ...segment, text }).strict(),
  z.object({ type: z.literal("transcript.final"), ...segment, text: text.refine((value) => value.trim().length > 0) }).strict(),
  z.object({ type: z.literal("error"), ...stamp, code: SafeVoiceErrorCodeSchema }).strict(),
  z.object({
    type: z.literal("ended"),
    ...stamp,
    reason: z.enum(["finished", "cancelled", "no_speech", "max_duration", "server_shutdown", "error"]),
  }).strict(),
]);

export type CreateDictationSessionRequest = z.infer<typeof CreateDictationSessionRequestSchema>;
export type CreateDictationSessionResponse = z.infer<typeof CreateDictationSessionResponseSchema>;
export type DictationClientFrame = z.infer<typeof DictationClientFrameSchema>;
export type DictationServerFrame = z.infer<typeof DictationServerFrameSchema>;
