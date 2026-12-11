import type { Context, Hono } from "hono";
import { CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader, type ChatDefaultsWriteTarget } from "@matrix-os/contracts";
import {
  StudioFolderPathSchema, StudioListFoldersRequestSchema, studioComputerKind, type StudioFolderBrowserErrorCode,
} from "@matrix-os/contracts/studio";
import { processRuntimeIdentity } from "../chat/expected-target.js";
import { getOptionalRequestPrincipal, isInteractiveOwnerPrincipal } from "../request-principal.js";
import { createStudioFolderListing } from "./studio-folder-listing.js";

type Refusal = { code: StudioFolderBrowserErrorCode; status: 400 | 403 | 409 | 503 };

function authorize(c: Context): ChatDefaultsWriteTarget | Refusal {
  const ownerId = process.env.MATRIX_USER_ID ?? process.env.MATRIX_CLERK_USER_ID;
  const identity = processRuntimeIdentity();
  if (!ownerId || !identity.machineId) return { code: "unavailable", status: 503 };
  const principal = getOptionalRequestPrincipal(c);
  if (principal?.userId !== ownerId || !isInteractiveOwnerPrincipal(c, principal)) {
    return { code: "forbidden", status: 403 };
  }
  const header = parseChatExpectedTargetHeader(c.req.header(CHAT_EXPECTED_TARGET_HEADER));
  if (header.status !== "present") return { code: "invalid_request", status: 400 };
  if (header.target.ownerId !== ownerId || header.target.machineId !== identity.machineId || header.target.runtimeSlot !== identity.runtimeSlot) {
    return { code: "target_changed", status: 409 };
  }
  return header.target;
}

/** The folder browser is a bounded projection of Files, with separate owner and target admission. */
export function registerStudioFolderListingRoute(app: Hono, home: string): void {
  const list = createStudioFolderListing(home);
  app.get("/api/files/list", async (c, next) => {
    if (c.req.query("view") !== "folders") return next();
    c.header("Cache-Control", "no-store");
    try {
      const target = authorize(c);
      if ("code" in target) return c.json({ status: "error", code: target.code }, target.status);
      const { view: _view, path = "", includeHidden, ...query } = c.req.query();
      if (!StudioFolderPathSchema.safeParse(path).success) return c.json({ status: "error", code: "invalid_path" }, 400);
      if (includeHidden !== undefined && includeHidden !== "true" && includeHidden !== "false") {
        return c.json({ status: "error", code: "invalid_request" }, 400);
      }
      const request = StudioListFoldersRequestSchema.safeParse({
        ...query, path, ...(includeHidden !== undefined ? { includeHidden: includeHidden === "true" } : {}),
      });
      if (!request.success || studioComputerKind(request.data.computerId) !== "matrix") {
        return c.json({ status: "error", code: "invalid_request" }, 400);
      }
      if (request.data.computerId !== `computer:${target.runtimeSlot}`) {
        return c.json({ status: "error", code: "target_changed" }, 409);
      }
      const key = JSON.stringify([target.ownerId, target.machineId, target.runtimeSlot]);
      const result = await list(request.data, key, c.req.raw.signal);
      const current = authorize(c);
      if ("code" in current) return c.json({ status: "error", code: "target_changed" }, 409);
      return c.json(result);
    } catch (error: unknown) {
      console.warn("[studio-folder-listing] request unavailable", error instanceof Error ? error.name : typeof error);
      return c.json({ status: "error", code: "unavailable" }, 503);
    }
  });
}
