import { APP_GRANTS_PATH, AppOsGrantListSchema, type AppOsGrantList, type AppOsScope } from "@matrix-os/contracts/app-os";
import { z } from "zod/v4";
import { buildGatewayRequestUrl, fetchAuthenticatedJson, type RequestToken } from "./http";

const GrantListReplySchema = z.strictObject({ ok: z.literal(true), result: AppOsGrantListSchema });
const RevokeReplySchema = z.strictObject({ ok: z.literal(true), result: z.null() });

export async function fetchAppGrants(token: RequestToken, gatewayUrl: string): Promise<AppOsGrantList> {
  const reply = await fetchAuthenticatedJson({
    url: buildGatewayRequestUrl(gatewayUrl, APP_GRANTS_PATH), token, schema: GrantListReplySchema,
    errorMessage: "App permissions unavailable. Try again.",
  });
  return reply.result;
}

export async function revokeAppGrant(token: RequestToken, gatewayUrl: string, app: string, scope: AppOsScope): Promise<void> {
  await fetchAuthenticatedJson({
    url: buildGatewayRequestUrl(gatewayUrl, `${APP_GRANTS_PATH}/${encodeURIComponent(app)}/${scope}`), token,
    schema: RevokeReplySchema, errorMessage: "The permission could not be revoked. Try again.", method: "DELETE",
  });
}
