import { describe, expect, it, vi } from "vitest";
import type { BotResourceGrantService } from "../../packages/gateway/src/bots/resource-grant-service.js";
import type { SlackPilotReviewRules } from "../../packages/gateway/src/slack/pilot-review-rules.js";
import { withSlackPilotReviewGrants } from "../../packages/gateway/src/startup/slack-pilot-review-grants.js";

const owner = "user_owner";
const reviewer = "bot_reviewer";
const mappedSummary = { id: "rgr_" + "a".repeat(32), revision: 3, kind: "slack_channel", routeKind: "summary", label: "#alert · Summarize new messages" } as const;
const repo = { id: "rgr_" + "b".repeat(32), revision: 3, kind: "github_repository", label: "acme/demo" } as const;
type Rule = Awaited<ReturnType<SlackPilotReviewRules["set"]>>;

function fixture() {
  const oldApps = { grants: [mappedSummary, repo], candidates: [] };
  const ordinary: BotResourceGrantService = {
    list: vi.fn().mockResolvedValue(oldApps), grant: vi.fn(), revoke: vi.fn(),
  };
  const routeId = "rgr_7ec000000000" + "c".repeat(20);
  let authority = "source-old";
  let revision = 0;
  let rule: Rule | undefined;
  const handle = {
    read: vi.fn<SlackPilotReviewRules["read"]>(async () => ({ eligible: true, authority, rule })),
    set: vi.fn<SlackPilotReviewRules["set"]>(async input => {
      if (!rule || rule.enabled !== input.enabled) revision += 1;
      rule = { ...rule, enabled: input.enabled, routeId, revision } as Rule;
      return rule;
    }),
  };
  return {
    apps: withSlackPilotReviewGrants(ordinary, handle), ordinary, handle,
    replaceAuthority() { authority = "source-new"; },
  };
}

describe("owner #tech review assignment in Agent Apps", () => {
  it("adds the review separately, keeps the mapped summary, and gives older clients their original view", async () => {
    const { apps, handle } = fixture();
    const original = await apps.list(owner, reviewer);
    expect(original.grants).toEqual([mappedSummary, repo]);
    expect(handle.read).not.toHaveBeenCalled();
    const [review] = (await apps.listWithPilotReview!(owner, reviewer)).candidates;
    expect(review).toMatchObject({ label: "#tech · Review pull requests", routeKind: "review" });
    const { grant } = await apps.grant(owner, reviewer, review!.id);
    expect(handle.set).toHaveBeenLastCalledWith({ ownerId: owner, agentId: reviewer, enabled: true, baseRevision: 0, expectedAuthority: "source-old" });
    expect((await apps.grant(owner, reviewer, review!.id)).grant).toEqual(grant);
    expect((await apps.listWithPilotReview!(owner, reviewer)).grants).toEqual([mappedSummary, repo, grant]);
    expect(await apps.list(owner, reviewer)).toEqual(original);
    await apps.revoke(owner, reviewer, grant.id, grant.revision);
    expect((await apps.listWithPilotReview!(owner, reviewer)).grants).toEqual([mappedSummary, repo]);
  });

  it("rejects a candidate issued under a changed source or a different Agent before saving", async () => {
    const { apps, handle, replaceAuthority } = fixture();
    const [candidate] = (await apps.listWithPilotReview!(owner, reviewer)).candidates;
    await expect(apps.grant(owner, "bot_other", candidate!.id)).rejects.toMatchObject({ code: "conflict" });
    replaceAuthority();
    await expect(apps.grant(owner, reviewer, candidate!.id)).rejects.toMatchObject({ code: "conflict" });
    expect(handle.set).not.toHaveBeenCalled();
  });
});
