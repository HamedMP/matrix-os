import { z } from "zod/v4";
import { createBotIntegrationClient, type BotIntegrationTransport } from "../../bots/integration-client.js";
import { discardGooglePolicyResponse } from "../../google-data/runtime/response-cleanup.js";
import type { BrainSourceKind, BrainSourceScopes } from "@matrix-os/contracts/brain";
import type { GoogleOrigin, RecordGoogleCopy } from "../../google-data/provenance/index.js";
import { awaitBrainOperation } from "../abort.js";

export const BRAIN_GOOGLE_PURPOSE = "brain_personal_index";
export const GOOGLE_CALL_MS = 10_000;

type Page = { pageToken?: string; maxResults: number };
export type BrainGoogleRequest =
  | { method: "users.messages.list"; params: Page & { q: string } }
  | { method: "users.messages.get"; params: { id: string; format: "metadata" | "full"; fields: string; metadataHeaders?: readonly string[] } }
  | { method: "users.history.list"; params: Page & { startHistoryId: string; historyTypes: "messageAdded" } }
  | { method: "events.list"; params: Page & { calendarId: "primary"; singleEvents: true; timeMin: string; timeMax: string; fields: string } };
export type BrainGoogleRead = (request: BrainGoogleRequest, signal: AbortSignal) => Promise<unknown>;

interface Subject {
  ownerId: string;
  kind: BrainSourceKind;
  purpose: typeof BRAIN_GOOGLE_PURPOSE;
}
export interface BrainGoogleConnection {
  connectionId: string;
  /** Google-data consent whose derived origin owns copies made by this source. */
  consentId?: string;
  ownAddresses: readonly string[];
  accessGranted: boolean;
  origin?: GoogleOrigin;
  retention?: RecordGoogleCopy["retention"];
  /** Reviewed-purpose read. The adapter checks live authority for each call and uses only GET. */
  read: BrainGoogleRead;
}

/**
 * The Google-data host binds the reviewed personal-index purpose to its owner-verified connection,
 * consent, revocation and GET transport. A missing purpose or account resolves to null.
 */
export interface BrainGoogleSourcesPort {
  resolve(subject: Subject, signal: AbortSignal): Promise<BrainGoogleConnection | null>;
  grant(subject: Subject & { connectionId: string; scopes: BrainSourceScopes }, signal: AbortSignal): Promise<boolean>;
  revoke(subject: Subject & { connectionId: string }, signal: AbortSignal): Promise<void>;
}

export function googleCall<T>(lifetime: AbortSignal, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(GOOGLE_CALL_MS)]);
  return awaitBrainOperation(signal, () => operation(signal));
}

/** The owner-scoped disconnect routes call provider revocation and revoke the Google-data consent. */
export function createBrainGoogleRevoker(transport: BotIntegrationTransport): BrainGoogleSourcesPort["revoke"] {
  const integrations = createBotIntegrationClient(transport);
  return async ({ ownerId, kind, connectionId }, signal) => {
    const id = z.uuid().parse(connectionId);
    const connection = (await integrations.inventory(ownerId, signal)).find((candidate) => candidate.connectionId === id);
    if (!connection) return;
    if (connection.service !== (kind === "gmail" ? "gmail" : "google_calendar")) throw new Error("Source connection changed");
    const result = await transport(ownerId, { method: "DELETE", path: `/${id}`, signal });
    discardGooglePolicyResponse(result);
    if (result.status !== 200 && result.status !== 404) throw new Error("Source revocation unavailable");
  };
}
