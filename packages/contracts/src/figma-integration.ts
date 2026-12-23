import { z } from "zod/v4";

export const FIGMA_SERVICE_ID = "figma";
export const FIGMA_DISCONNECT_REQUIRED = "figma_disconnect_required";
export const FIGMA_DISCONNECT_MESSAGE = "Disconnect the existing Figma account, then connect it again.";

export class FigmaConnectionError extends Error {
  constructor(
    readonly code: "invalid" | "conflict" | "unavailable" | "provider" | "expired" | "rejected" | "account_mismatch"
      | typeof FIGMA_DISCONNECT_REQUIRED | "forbidden" | "rate_limited",
    readonly status?: 403 | 429,
    readonly headers?: Readonly<Record<string, string>>,
  ) {
    super("Figma connection unavailable");
    this.name = "FigmaConnectionError";
  }
}

export const FIGMA_REST_PRESET = { id: "figma_rest", name: "Figma", url: "https://api.figma.com/v1" } as const;
export const FIGMA_SCOPES = ["file_content:read", "file_comments:read", "file_comments:write"] as const;

const fileKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const node = z.string().regex(/^[A-Za-z0-9_:;.-]{1,128}$/);
const fileParam = { fileKey: { type: "string" as const, required: true } };

export const FIGMA_ACTIONS = {
  get_file: {
    description: "Get a Figma file", risk: "read", scope: "file_content:read",
    params: { ...fileParam, depth: { type: "number" } },
    schema: z.strictObject({ fileKey, depth: z.number().int().min(1).max(10).optional() }),
  },
  get_nodes: {
    description: "Get selected nodes from a Figma file", risk: "read", scope: "file_content:read",
    params: { ...fileParam, ids: { type: "array", required: true } },
    schema: z.strictObject({ fileKey, ids: z.array(node).min(1).max(50) }),
  },
  list_comments: {
    description: "List comments on a Figma file", risk: "read", scope: "file_comments:read",
    params: fileParam, schema: z.strictObject({ fileKey }),
  },
  post_comment: {
    description: "Post a comment on a Figma file after approval", risk: "write", scope: "file_comments:write",
    params: { ...fileParam, message: { type: "string", required: true }, clientMeta: { type: "object" } },
    schema: z.strictObject({ fileKey, message: z.string().trim().min(1).max(4096),
      clientMeta: z.record(z.string(), z.union([z.string().max(256), z.number().finite(), z.strictObject({ x: z.number().finite(), y: z.number().finite() })]))
        .refine(value => Object.keys(value).length <= 12).optional() }),
  },
} as const;
