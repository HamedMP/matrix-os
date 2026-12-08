import { z } from "zod/v4";
import { boundedOperation } from "../bounded-operation.js";
import { admitGmailSend, type BeforeGmailSend } from "./gmail-send-admission.js";
import { encodeGmailRequestBody } from "./gmail-request-body.js";
import { GMAIL_MAX_URL_LENGTH } from "./gmail-url.js";
import { draftPath, emptyGmailReply, gmailApiTarget, isNativeGmailAccount, NativeGmailRequestError, readGmailResponse,
  type NativeGmailRequest } from "./native-gmail/request.js";

const inputSchema = z.strictObject({
  externalUserId: z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:@-]+$/),
  accountId: z.string().min(1).max(160).regex(/^[A-Za-z0-9_-]+$/).refine(id => !isNativeGmailAccount(id)),
  url: z.string().max(GMAIL_MAX_URL_LENGTH), params: z.record(z.string(), z.string()).optional(),
  headers: z.record(z.string(), z.string()).optional(), body: z.record(z.string(), z.unknown()).optional(),
});
const mailRead = /^\/gmail\/v1\/users\/me\/(?:threads(?:\/[^/]+)?|labels\/[^/]+|drafts)$/;
// A send's reply is read by the bounded reader as well: with no admission callback it would otherwise take the SDK proxy.
const mailWrite = /^\/gmail\/v1\/users\/me\/(?:drafts|messages\/send|messages\/batchModify|messages\/[^/]+\/trash)$/;

/** The Mail API routes use bounded transport even under legacy connection consent. */
export function isGuardedLegacyGmailRequest(url: string, method: string): boolean {
  const target = URL.parse(url);
  if (target?.origin !== "https://gmail.googleapis.com") return false;
  if (method === "GET") return mailRead.test(target.pathname) || draftPath.test(target.pathname);
  return method === "POST" && mailWrite.test(target.pathname);
}

/** Only guarded, reviewed Gmail API paths use this raw transport. No retries, SDK proxy or shared read admission.
 * SDK application-token resolution and Pipedream's remote upstream queue remain independently managed boundaries. */
export function createGuardedPipedreamGmailRequest(options: {
  projectId: string; environment: "development" | "production"; getAccessToken: () => Promise<string>;
  fetcher?: typeof fetch;
}) {
  const projectId = z.string().min(1).max(160).regex(/^[A-Za-z0-9_-]+$/).parse(options.projectId);
  const environment = z.enum(["development", "production"]).parse(options.environment);
  return async (rawInput: NativeGmailRequest, method: string, beforeSend?: BeforeGmailSend, parentSignal?: AbortSignal): Promise<unknown> => {
    try {
      if (typeof beforeSend !== "function" && !isGuardedLegacyGmailRequest(rawInput.url, method)) throw new NativeGmailRequestError();
      const input = inputSchema.parse(rawInput);
      const target = gmailApiTarget(input, method);
      const body = encodeGmailRequestBody(target, method, input.body);
      const url = new URL(`https://api.pipedream.com/v1/connect/${projectId}/proxy/${Buffer.from(target.href).toString("base64url")}`);
      url.searchParams.set("external_user_id", input.externalUserId); url.searchParams.set("account_id", input.accountId);
      return await boundedOperation(async signal => {
        const token = await options.getAccessToken();
        await admitGmailSend(signal, beforeSend);
        signal.throwIfAborted();
        const response = await (options.fetcher ?? fetch)(url.href, { method, body, redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          headers: { Authorization: `Bearer ${token}`, "x-pd-environment": environment, "x-pd-proxy-accept": "application/json",
            ...(body ? { "Content-Type": "application/json", "x-pd-proxy-content-type": "application/json" } : {}) } });
        // messages.batchModify answers 204 with no body, exactly as on the native path.
        if (emptyGmailReply(response, target, method, signal)) return {};
        return readGmailResponse(response, target, target.pathname.includes("/attachments/") ? 1400 * 1024 : 2 * 1024 * 1024, signal);
      }, 10_000, parentSignal);
    } catch (error: unknown) {
      if (error instanceof NativeGmailRequestError) throw error;
      // Callback, token and network errors may contain private diagnostics; expose no raw message.
      throw new NativeGmailRequestError();
    }
  };
}
