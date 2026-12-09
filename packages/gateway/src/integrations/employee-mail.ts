import { z } from "zod/v4";
import type { ServiceAction } from "./types.js";

export const employeeAddress = z.email().max(254).regex(/^[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+$/);
export const employeeMessage = z.strictObject({
  to: employeeAddress, subject: z.string().max(200).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u),
  body: z.string().min(1).max(2000),
});
const sendSchema = employeeMessage.extend({ from: employeeAddress });
const google = "https://gmail.googleapis.com/gmail/v1/users/me";
const graph = "https://graph.microsoft.com/v1.0/me";
const field = { type: "string" as const, required: true };
function send(url: string, mapBody: (p: z.infer<typeof sendSchema>) => Record<string, unknown>): ServiceAction {
  return { risk: "write", description: "Send one plain-text email from the selected identity",
    params: { from: field, to: field, subject: field, body: field }, paramsSchema: sendSchema,
    directApi: { method: "POST", url, mapBody: p => mapBody(sendSchema.parse(p)) } };
}
function identities(url: string): ServiceAction {
  return { risk: "read", description: "List mailbox sender addresses", params: {}, paramsSchema: z.strictObject({}),
    directApi: { method: "GET", url } };
}
export const EMPLOYEE_MAIL_WRITES = {
  gmail: { send_employee_mail: send(`${google}/messages/send`, p => {
    const headers = [`From: ${p.from}`, `To: ${p.to}`, `Subject: =?UTF-8?B?${Buffer.from(p.subject).toString("base64")}?=`,
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64"];
    return { raw: Buffer.from([...headers, "", Buffer.from(p.body).toString("base64")].join("\r\n")).toString("base64url") };
  }) },
  microsoft_outlook: { send_employee_mail: send(`${graph}/sendMail`, p => ({
    message: { from: { emailAddress: { address: p.from } }, toRecipients: [{ emailAddress: { address: p.to } }],
      subject: p.subject, body: { contentType: "Text", content: p.body } }, saveToSentItems: true,
  })) },
};
export const EMPLOYEE_MAIL_READS: Record<string, Record<string, ServiceAction>> = {
  gmail: { mailbox_identities: identities(`${google}/settings/sendAs?fields=sendAs(sendAsEmail,isPrimary,verificationStatus)`) },
  microsoft_outlook: {
    mailbox_identities: identities(`${graph}?$select=mail,proxyAddresses`),
    employee_inbox: { risk: "read", description: "Read recent messages in the connected Inbox",
      params: { address: field }, paramsSchema: z.strictObject({ address: employeeAddress }),
      directApi: { method: "GET", url: `${graph}/mailFolders/inbox/messages`, mapParams: p => ({
        "$search": `"recipients:${employeeAddress.parse(p.address)}"`, "$top": "10",
        "$select": "id,subject,from,toRecipients,ccRecipients,bodyPreview,body",
      }), staticHeaders: { Prefer: 'outlook.body-content-type="text"' } },
    },
  },
};
