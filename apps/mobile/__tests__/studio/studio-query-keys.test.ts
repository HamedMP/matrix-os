import { matchQuery } from "@tanstack/react-query";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: null }) }));
jest.mock("../../lib/client", () => ({ useMobileClient: () => ({}) }));

import { studioQueryKeys } from "../../lib/studio/use-studio-computers";

describe("Studio summary cache keys (Codex P1)", () => {
  it("keeps two self-hosted gateways apart even though both are self:primary", () => {
    expect(studioQueryKeys.summary("self-hosted", "self:primary", "https://a.example"))
      .not.toEqual(studioQueryKeys.summary("self-hosted", "self:primary", "https://b.example"));
  });

  it("still lets a rename invalidate the computer's summary by its first three parts", () => {
    const query = { queryKey: studioQueryKeys.summary("user_1", "alice:primary", "https://app.matrix-os.com/vm/alice"), queryHash: "h" } as never;
    expect(matchQuery({ queryKey: studioQueryKeys.summary("user_1", "alice:primary") }, query)).toBe(true);
  });
});
