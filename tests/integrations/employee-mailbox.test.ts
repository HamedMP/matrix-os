import { describe, expect, it } from "vitest";
import { getAction } from "../../packages/gateway/src/integrations/registry.js";
import { gmailApiTarget } from "../../packages/gateway/src/integrations/native-gmail/request.js";

const from = "assistant@example.org";
const message = { from, to: "colleague@example.net", subject: "Re: schedule", body: "Thursday works." };

describe("delegated employee sender", () => {
  it("uses the chosen From on the Gmail wire and rejects injected headers", () => {
    const action = getAction("gmail", "send_employee_mail");
    expect(action).toBeDefined();
    const raw = action!.directApi!.mapBody!(message) as { raw: string };
    expect(Buffer.from(raw.raw, "base64url").toString()).toContain(`From: ${from}\r\n`);
    expect(action!.paramsSchema!.safeParse({ ...message, from: from + "\r\nCc: other@example.net" }).success).toBe(false);
  });

  it("saves the Graph send to Sent Items with the chosen sender", () => {
    const action = getAction("microsoft_outlook", "send_employee_mail");
    expect(action?.directApi?.mapBody?.(message)).toMatchObject({
      saveToSentItems: true, message: { from: { emailAddress: { address: from } }, body: { content: message.body } },
    });
  });

  it("can look up Gmail send-as identities over the same validated transport", () => {
    const url = "https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs?fields=sendAs(sendAsEmail,isPrimary,verificationStatus)";
    expect(gmailApiTarget({ externalUserId: "user_test", url }, "GET").pathname).toMatch(/settings\/sendAs$/);
  });
});
