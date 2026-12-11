import type { QueryKey } from "@tanstack/react-query";

export const studioQueryKeys = {
  computers: (owner: string) => ["studio-computers", owner] as const,
  /**
   * The computer's address is part of the key: every self-hosted gateway is
   * "self:primary", and one must never show another's rows. Invalidating with
   * the first three parts still matches every address.
   */
  summary: (owner: string, computerId: string, baseUrl?: string): readonly string[] =>
    baseUrl === undefined ? ["studio-sessions", owner, computerId] : ["studio-sessions", owner, computerId, baseUrl],
};

/** The owner of a Studio query of `kind`, or null for any other query. */
export function studioOwnerOf(queryKey: QueryKey, kind: "studio-computers" | "studio-sessions"): string | null {
  if (queryKey[0] !== kind || typeof queryKey[1] !== "string") return null;
  if (kind === "studio-computers" && queryKey.length !== 2) return null;
  if (kind === "studio-sessions" && ((queryKey.length !== 3 && queryKey.length !== 4) || typeof queryKey[2] !== "string" || (queryKey.length === 4 && typeof queryKey[3] !== "string"))) return null;
  // Self-hosted gateways have no Clerk user; their cache is not persisted per user.
  return queryKey[1] === "self-hosted" ? null : queryKey[1];
}
