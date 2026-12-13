import { AppOsCallReplySchema } from "@matrix-os/contracts/app-os";
import {
  StudioSpaceListInputSchema, StudioSpaceListResultSchema, StudioSpaceMembersInputSchema,
  StudioSpaceMembersResultSchema, StudioSpacePinInputSchema, StudioSpaceSchema,
} from "@matrix-os/contracts/studio";
import type { ZodType, infer as Infer } from "zod/v4";
import type { SettingsSession } from "../components/settings/sections/chat-defaults-session";

export class WebStudioSpaceConflictError extends Error {
  override name = "WebStudioSpaceConflictError";
}

/** Account-wide owner operations use Platform, independently of the selected computer's gateway. */
export function createWebStudioSpacesPort(session: SettingsSession) {
  function operation<InputSchema extends ZodType, Result>(name: "list" | "members" | "update", input: InputSchema, result: ZodType<Result>) {
    return async (value: Infer<InputSchema>, options: { signal: AbortSignal }): Promise<Result> => {
      const requestSignal = AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]);
      function checkCurrent() {
        requestSignal.throwIfAborted();
        if (!session.isCurrent()) throw new DOMException("Space owner session changed", "AbortError");
      }
      checkCurrent();
      const payload = input.parse(value);
      const token = await session.token();
      checkCurrent();
      const response = await fetch(`/api/v1/studio.spaces.${name}`, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: requestSignal,
      });
      checkCurrent();
      const reply = AppOsCallReplySchema.safeParse(await response.json());
      checkCurrent();
      if (response.status === 409 && reply.success && !reply.data.ok && reply.data.error.code === "conflict") {
        throw new WebStudioSpaceConflictError("This Space changed. Refresh and try again.");
      }
      if (!response.ok || !reply.success || !reply.data.ok) throw new Error("Space request unavailable");
      return result.parse(reply.data.result);
    };
  }
  return {
    list: operation("list", StudioSpaceListInputSchema, StudioSpaceListResultSchema),
    members: operation("members", StudioSpaceMembersInputSchema, StudioSpaceMembersResultSchema),
    update: operation("update", StudioSpacePinInputSchema, StudioSpaceSchema),
  };
}
