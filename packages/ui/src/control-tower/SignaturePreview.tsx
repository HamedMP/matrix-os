"use client";

import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient } from "./client.js";
import { SAMPLE_REPLY, signaturePreview, type IdentityDraft } from "./identity-model.js";
import { EmployeeFace } from "./primitives.js";

/** How the employee shows up where people talk to it: a Slack reply under its name and photo, and a signed Linear reply. */
export function SignaturePreview({ client, employee, draft }: { client: ControlTowerClient; employee: FactoryEmployee; draft: IdentityDraft }) {
  const preview = signaturePreview(draft, employee.roles);
  return <div className="ct-sigpreview" aria-label="How replies look">
    <figure className="ct-sigpreview__card" aria-label="In Slack">
      <figcaption className="ct-section__label">In Slack</figcaption>
      <div className="ct-sigpreview__slack">
        <EmployeeFace client={client} employee={{ ...employee, name: preview.slackName }} size={32} />
        <span className="ct-section" style={{ gap: 2, minWidth: 0 }}>
          <span className="ct-sigpreview__who"><strong>{preview.slackName}</strong><span className="ct-sigpreview__app">APP</span></span>
          <span className="ct-sigpreview__text">{SAMPLE_REPLY}</span>
        </span>
      </div>
    </figure>
    <figure className="ct-sigpreview__card" aria-label="In Linear">
      <figcaption className="ct-section__label">In Linear</figcaption>
      <p className="ct-sigpreview__text">{SAMPLE_REPLY}</p>
      <p className="ct-sigpreview__sig" data-testid="linear-signature">— {preview.linearSignature}</p>
    </figure>
  </div>;
}
