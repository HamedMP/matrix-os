import { createHash } from "node:crypto";
import { z } from "zod/v4";
import { MailAddress, MailService, type MailboxMessage } from "@matrix-os/contracts/rabbits";
import type { BotIntegrationClient } from "../bots/integration-client.js";
import { RabbitError } from "./errors.js";

export type MailClient = Pick<BotIntegrationClient, "inventory" | "call">;
export type MailAccount = { service: z.infer<typeof MailService>; key: string; label: string; connectionId: string };
export async function mailAccounts(client: MailClient, owner: string, signal?: AbortSignal): Promise<MailAccount[]> {
  const inventory = await client.inventory(owner, signal);
  return inventory.flatMap(c => {
    const service = MailService.safeParse(c.service);
    if (!service.success || inventory.some(other => other !== c && other.service === c.service && other.label === c.label)) return [];
    const key = createHash("sha256").update([owner, c.service, c.connectionId].join("\0")).digest("hex").slice(0, 32);
    return [{ ...c, service: service.data, key }];
  }).slice(0, 50);
}

const identityList = z.object({ sendAs: z.array(z.object({ sendAsEmail: z.string(), isPrimary: z.boolean().optional(),
  verificationStatus: z.string().optional() })).max(200) });
const graphIdentity = z.object({ mail: z.string().nullable(), proxyAddresses: z.array(z.string()).max(400).optional() });

export async function mailIdentities(client: MailClient, owner: string, a: MailAccount, signal?: AbortSignal) {
  const { data } = await client.call(owner, { ...a, action: "mailbox_identities", read: true, params: {} }, signal);
  let primary: string | null;
  let candidates: (string | null)[];
  if (a.service === "gmail") {
    const rows = identityList.parse(data).sendAs;
    primary = rows.find(row => row.isPrimary)?.sendAsEmail ?? null;
    candidates = rows.filter(row => row.isPrimary || row.verificationStatus === "accepted").map(row => row.sendAsEmail);
  } else {
    const row = graphIdentity.parse(data);
    const proxies = row.proxyAddresses ?? [];
    primary = proxies.find(v => v.startsWith("SMTP:"))?.slice(5) ?? row.mail;
    candidates = [row.mail, ...proxies.filter(v => /^smtp:/i.test(v)).map(v => v.slice(5))];
  }
  const addresses = [...new Set([primary, ...candidates].flatMap(v => v && MailAddress.safeParse(v).success ? [v.toLowerCase()] : []))].slice(0, 100);
  return { primary: primary && addresses.includes(primary.toLowerCase()) ? primary.toLowerCase() : null, addresses };
}

const gmailList = z.object({ messages: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) })).max(10).optional() });
const graphRecipient = z.object({ emailAddress: z.object({ address: z.string() }) });
const graphList = z.object({ value: z.array(z.object({ id: z.string().min(1).max(512), from: graphRecipient.optional(), subject: z.string(),
  receivedDateTime: z.iso.datetime({ offset: true }).optional(), sentDateTime: z.iso.datetime({ offset: true }).optional(),
  toRecipients: z.array(graphRecipient), ccRecipients: z.array(graphRecipient), bodyPreview: z.string(), body: z.object({ contentType: z.string(), content: z.string() }).optional() })).max(10) });
const gmailMessage = z.object({ id: z.string(), snippet: z.string().optional(), labelIds: z.array(z.string()), payload: z.object({
  headers: z.array(z.object({ name: z.string(), value: z.string() })), mimeType: z.string().optional(),
  body: z.object({ data: z.string().optional() }).optional(),
  parts: z.array(z.object({ mimeType: z.string(), filename: z.string().optional(), body: z.object({ data: z.string().optional() }).optional() })).optional(),
}) });

export async function readEmployeeInbox(client: MailClient, owner: string, a: MailAccount, address: string, signal?: AbortSignal): Promise<MailboxMessage[]> {
  const read = async (action: string, params: Record<string, unknown>) => (await client.call(owner, { ...a, action, params, read: true }, signal)).data;
  if (a.service === "microsoft_outlook") {
    const [inbox, sentItems] = await Promise.all(["employee_inbox", "employee_sent"].map(action => read(action, { address })));
    const received = graphList.parse(inbox).value
      .filter(m => [...m.toRecipients, ...m.ccRecipients].some(r => r.emailAddress.address.toLowerCase() === address))
      .map(m => ({ m, sent: false, at: m.receivedDateTime }));
    const sent = graphList.parse(sentItems).value.filter(m => m.from?.emailAddress.address.toLowerCase() === address)
      .map(m => ({ m, sent: true, at: m.sentDateTime }));
    return [...received, ...sent].sort((a, b) => Date.parse(b.at ?? "1970-01-01") - Date.parse(a.at ?? "1970-01-01"))
      .slice(0, 10).map(({ m, sent }) => ({ id: m.id, subject: m.subject.slice(0, 500), from: (m.from?.emailAddress.address ?? "").slice(0, 512),
        ...(sent ? { sent: true } : {}), text: (m.body?.contentType.toLowerCase() === "text" ? m.body.content : m.bodyPreview).slice(0, 6000) }));
  }
  // Message search is scoped on the provider. Never fetch an ID supplied by the employee, or expand a whole thread.
  const list = gmailList.parse(await read("list_messages", { query: `{to:${address} cc:${address} deliveredto:${address} from:${address}} -in:spam -in:trash`, maxResults: 10 }));
  const messages: MailboxMessage[] = [];
  for (const { id } of list.messages ?? []) {
    const m = gmailMessage.parse(await read("get_message", { messageId: id }));
    if (m.id !== id) throw new RabbitError("unavailable");
    const header = (name: string) => m.payload.headers.find(h => h.name.toLowerCase() === name)?.value ?? "";
    // Confirm an exact recipient after search. Strip quoted display names before splitting an address list.
    const matchesAddress = (names: string[]) => m.payload.headers.filter(h => names.includes(h.name.toLowerCase()))
      .some(h => h.value.replace(/"(?:[^"\\]|\\.)*"/g, "").split(",").some(part => {
        const match = /^(?:[^<>]*<([^<>]+)>|([^<>]+))$/.exec(part.trim());
        return (match?.[1] ?? match?.[2])?.trim().toLowerCase() === address;
      }));
    const sent = m.labelIds.includes("SENT") && matchesAddress(["from"]);
    if (!sent && !(m.labelIds.includes("INBOX") && matchesAddress(["to", "cc", "delivered-to"]))) continue;
    const body = m.payload.mimeType === "text/plain" ? m.payload.body : m.payload.parts?.find(p => !p.filename && p.mimeType === "text/plain")?.body;
    messages.push({ id, ...(sent ? { sent: true } : {}), from: header("from").slice(0, 512), subject: header("subject").slice(0, 500),
      text: (body?.data ? Buffer.from(body.data, "base64url").toString("utf8") : m.snippet ?? "").slice(0, 6000) });
  }
  return messages;
}
