import { describe, expect, it } from "vitest";
import { CanonicalProviderDriverKindSchema } from "@matrix-os/contracts";

describe("canonical Chat provider drivers", () => {
  it("recognizes the internal Claude SDK kernel as an execution driver", () => {
    expect(CanonicalProviderDriverKindSchema.parse("kernel")).toBe("kernel");
  });

  it("recognizes Antigravity as a coding execution driver", () => {
    expect(CanonicalProviderDriverKindSchema.parse("antigravity")).toBe("antigravity");
  });
});
