import { describe, expect, it } from "vitest";
import { checkoutRefusalMessage } from "../../../packages/ui/src/billing/checkout-messages";

// Codex review P1 on stack 1. User outcome: a refused checkout says what to
// do (join the Builder waitlist, contact us for 64 GB, pick another region)
// on Web and Electron alike. Faults caught: a known refusal shown as a
// generic failure, an unknown or server-written string shown to the buyer.
describe("checkout refusal messages", () => {
  it("maps the platform's refusal codes, from either error or code", () => {
    expect(checkoutRefusalMessage({ error: "builder_waitlist" })?.message).toMatch(/Builder is full right now/);
    expect(checkoutRefusalMessage({ code: "plan_unavailable" })?.message).toMatch(/64 GB/);
    expect(checkoutRefusalMessage({ error: "plan_unavailable_in_region" })?.message).toMatch(/another region/);
  });

  it("knows nothing else, so the surface keeps its generic copy", () => {
    expect(checkoutRefusalMessage({ error: "pg: relation user_machines" })).toBeNull();
    expect(checkoutRefusalMessage({ error: "toString" })).toBeNull();
    expect(checkoutRefusalMessage(null)).toBeNull();
  });
});
