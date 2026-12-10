import { useState } from "react";
import { Button } from "../../Button.js";

const actions = ["Mark false positive", "Redact and continue", "Rotate key"] as const;

/** Frame 29.2. The gallery holds only the visible fragments of the synthetic key. */
export function SecretFindingGallery() {
  const [selected, setSelected] = useState<(typeof actions)[number] | null>(null);
  return (
    <section aria-label="Secret detected in a commit" className="st-secret-finding ph-no-capture">
      <div className="st-secret-finding-banner">
        <div className="st-secret-finding-message" role="status" aria-label="Finding">
          <span className="st-secret-finding-shield" aria-hidden="true" />
          <div>
            <strong>Secret detected and blocked</strong>
            <span>Stripe key (sk_live_…9f2c) in billing/config.ts · push blocked.</span>
          </div>
        </div>
        <div className="st-secret-finding-actions" role="group" aria-label="Finding actions">
          {actions.map(action => (
            <Button key={action} tone="studio" size="sm" variant={action === "Rotate key" ? "destructive" : "outline"}
              onClick={() => setSelected(action)}>
              {action === "Rotate key" && <span className="st-secret-finding-rotate" aria-hidden="true" />}
              {action}
            </Button>
          ))}
        </div>
      </div>
      <pre className="st-secret-finding-output" aria-label="Terminal output"><code>{'● git commit -m "wire usage meter"\n● git push origin billing/usage\n'}
        <span className="st-secret-finding-blocked">{'  ✗ blocked by Matrix secret scan · 1 finding\n'}</span>
        <span className="st-secret-finding-location">{'  billing/config.ts:14  STRIPE_KEY = "sk_live_••••••••9f2c"'}</span>
      </code></pre>
      <div role="status" aria-label="Preview action" className="st-secret-finding-feedback">{selected && `Preview action: ${selected}`}</div>
    </section>
  );
}
