import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { isAppOsAppOperationName } from "../../packages/contracts/src/app-os/protocol.js";
import { BINDINGS, OPERATIONS, SCOPES } from "../../packages/contracts/src/public-api/domains/rabbits.js";

const rabbitId = "bot_1234567890abcdef";
const draftId = "hdr_1234567890abcdef";
const warrenId = "wrn_1234567890abcdef";
const cardId = "wcd_1234567890abcdef";

describe("Rabbits public API domain", () => {
  it("binds the Rabbits client and its supporting routes to computer-scoped operations", () => {
    expect(Object.keys(OPERATIONS).sort()).toEqual([
      "activity.get", "activity.list", "archive", "autonomy.set", "drafts.create", "drafts.discard", "drafts.get",
      "drafts.hatch", "drafts.list", "drafts.update", "get", "handle.resolve", "life_events.list", "list",
      "mailbox.accounts", "mailbox.identities", "mailbox.inbox", "mailbox.state", "mailbox.update", "memory.edit", "memory.list",
      "memory.pin", "memory.unpin", "needs.approve", "needs.grant", "needs.items", "needs.snooze", "pause", "profile", "relationships.add",
      "relationships.list", "relationships.remove", "resume", "routine.day", "skills.list",
      "templates.list", "unarchive", "update", "warrens.cards.add", "warrens.cards.move", "warrens.cards.remove",
      "warrens.create", "warrens.get", "warrens.list", "warrens.members.add", "warrens.members.remove",
      "warrens.memory.add", "warrens.memory.remove", "warrens.remove",
    ].map((name) => `rabbits.${name}`).sort());
    expect(Object.keys(BINDINGS).sort()).toEqual(Object.keys(OPERATIONS).sort());
    for (const [name, operation] of Object.entries(OPERATIONS)) {
      expect(isAppOsAppOperationName(name), name).toBe(true);
      expect(operation).toMatchObject({ kind: "call", target: "gateway", surfaces: "all" });
      expect(BINDINGS[name as keyof typeof BINDINGS].http).toBe(true);
      expect(z.toJSONSchema(operation.input, { io: "input", unrepresentable: "any" }))
        .toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("keeps autonomy and approvals bound to the interactive owner and scopes ordinary calls", () => {
    for (const name of ["rabbits.autonomy.set", "rabbits.needs.approve", "rabbits.needs.grant"] as const) {
      expect(SCOPES[OPERATIONS[name].scope]).toMatchObject({ tier: "risky", humanOnly: true });
      expect(BINDINGS[name].grantableTo).toEqual([]);
    }
    expect(OPERATIONS["rabbits.list"].scope).toBe("rabbits.read");
    expect(BINDINGS["rabbits.list"].grantableTo).toEqual(["app", "view", "token"]);
    expect(OPERATIONS["rabbits.update"].scope).toBe("rabbits.write");
    expect(BINDINGS["rabbits.update"].grantableTo).toEqual(["token"]);
    expect(OPERATIONS["rabbits.needs.approve"].input.safeParse({
      chatId: "chat_1234567890abcdef", interactionId: "in_1234567890abcdef", baseRevision: 1, decision: "deny",
    }).success).toBe(false);
  });

  it("binds R.10 grant to the interactive owner at a profile revision, and snooze to an ordinary write", () => {
    const grant = OPERATIONS["rabbits.needs.grant"];
    expect(grant.input.safeParse({ rabbitId, itemId: "in_1234567890abcdef", baseRevision: 3 }).success).toBe(true);
    // The class is derived on the server from the pending approval; a caller can never name one.
    expect(grant.input.safeParse({ rabbitId, itemId: "in_1234567890abcdef", baseRevision: 3, actionClasses: ["send_message"] }).success).toBe(false);
    expect(grant.input.safeParse({ rabbitId, itemId: "../profile", baseRevision: 3 }).success).toBe(false);
    expect(grant.output.safeParse({ added: ["push_code"] }).success).toBe(false);
    const snooze = OPERATIONS["rabbits.needs.snooze"];
    expect(snooze.scope).toBe("rabbits.write");
    expect(BINDINGS["rabbits.needs.snooze"].grantableTo).toEqual(["token"]);
    expect(snooze.input.safeParse({ rabbitId, itemId: "task_1234567890abcdef" }).success).toBe(true);
    expect(snooze.input.safeParse({ rabbitId, itemId: "task_1234567890abcdef", until: "2099-01-01T00:00:00Z" }).success).toBe(false);
  });

  it("preserves strict revision-checked edits and the employee and template filters", () => {
    expect(OPERATIONS["rabbits.list"].input.parse({ employee: false, default: true }))
      .toEqual({ employee: false, default: true, limit: 50 });
    expect(OPERATIONS["rabbits.drafts.list"].input.parse({ templateId: "pr-reviewer" }))
      .toEqual({ templateId: "pr-reviewer" });
    expect(OPERATIONS["rabbits.update"].input.safeParse({ rabbitId, patch: { baseRevision: 1 } }).success).toBe(false);
    expect(OPERATIONS["rabbits.update"].input.parse({ rabbitId, patch: { baseRevision: 1, workIdentity: null } }))
      .toEqual({ rabbitId, patch: { baseRevision: 1, workIdentity: null } });
    expect(OPERATIONS["rabbits.drafts.update"].input.safeParse({ draftId, patch: { baseRevision: 1 } }).success).toBe(false);
    expect(OPERATIONS["rabbits.warrens.cards.move"].input.safeParse({ warrenId, cardId, patch: { baseRevision: 1 } }).success)
      .toBe(false);
    expect(OPERATIONS["rabbits.warrens.cards.remove"].input.safeParse({ warrenId, cardId }).success).toBe(false);
  });
});
