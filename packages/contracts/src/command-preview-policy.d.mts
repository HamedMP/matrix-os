export const MAX_COMMAND_PREVIEW_CHARS: number;
export const MAX_COMMAND_PREVIEW_BYTES: number;
export const MAX_PUBLIC_COMMAND_PREVIEW_CHARS: number;
export const MAX_PUBLIC_COMMAND_PREVIEW_BYTES: number;
export function containsCredentialPattern(value: string): boolean;
export function isAllowedCommandPreview(value: unknown): value is string;
