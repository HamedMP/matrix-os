"use client";

import type { ReferralSummary } from "@matrix-os/contracts/growth";
import { useState } from "react";
import { Button } from "../Button.js";
import { ReferralRow } from "./ReferralRow.js";

const summary: ReferralSummary = {
  code: "ava-7Q2",
  link: "https://matrix-os.com/r/ava-7Q2",
  invited: 6,
  joined: 3,
  earnedMicrousd: 15_000_000,
  friendMicrousd: 5_000_000,
  referrerMicrousd: 5_000_000,
  monthlyCapMicrousd: 50_000_000,
};
const fixtureClient = { getReferral: async () => summary };

/** Figma 81.13 (3210:187000). The plan and referral summary are sample values. */
export function ReferralGallery() {
  const [draft, setDraft] = useState<{ subject: string; body: string } | null>(null);
  return (
    <section className="st-gallery-board" aria-label="81.13 Billing referral">
      <div className="growth-referral-example">
        <section className="growth-referral" aria-labelledby="sample-referral-plan">
          <h3 id="sample-referral-plan">Plan</h3>
          <div className="growth-referral-card growth-referral-example-plan">
            <div>
              <div><strong>Free</strong><p>Free cloud (sleeps 6h) · own machines free</p></div>
              <Button tone="studio" variant="outline" size="sm" disabled>Keep it always on</Button>
            </div>
            <div>
              <div><strong>AI credit</strong><p>$4.88 left · daily cap $1.00</p></div>
              <Button tone="studio" variant="outline" size="sm" disabled>Add credit</Button>
            </div>
          </div>
        </section>
        <ReferralRow client={fixtureClient} onComposeEmail={setDraft} />
        {draft && <section className="growth-referral-card" aria-label="Sample email draft">
          <strong>{draft.subject}</strong>
          <p>{draft.body}</p>
        </section>}
      </div>
    </section>
  );
}
