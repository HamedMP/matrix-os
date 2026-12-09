import { useState, type ComponentType, type ReactNode } from "react";
import { MATRIX_HOSTED_BILLING_PLANS, MATRIX_STUDIO_V2_MACHINE_PROFILES, resolveMatrixMachineProfile } from "@matrix-os/contracts";
import { FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 } from "@matrix-os/contracts/free-plan-copy";
import { FreeComputerAsleep, StarterActiveBanner, StarterReceipt } from "../../billing/FreeComputerPlanFrames.js";
import { Button } from "../../Button.js";

/** Design gallery fixture. Checkout, wake and receipt delivery are never sent to a service. */
export function FreeComputerPlanGallery({ NotificationHost }: { NotificationHost?: ComponentType<{ children: ReactNode }> }) {
  const [active, setActive] = useState(false);
  const [action, setAction] = useState("");
  const [bannerOpen, setBannerOpen] = useState(true);
  const [receiptOpen, setReceiptOpen] = useState(true);
  const plan = MATRIX_HOSTED_BILLING_PLANS.find(item => item.slug === "matrix_starter");
  const shape = resolveMatrixMachineProfile("matrix_starter", "region_fsn1", MATRIX_STUDIO_V2_MACHINE_PROFILES);
  return <section className="st-gallery-board" aria-label="Free and Starter computer">
    <h3>Free and Starter computer</h3>
    <div className="st-gallery-row">
      <Button tone="studio" variant="outline" aria-pressed={!active} onClick={() => { setActive(false); setAction(""); }}>Free asleep</Button>
      <Button tone="studio" variant="outline" aria-pressed={active} onClick={() => { setActive(true); setAction(""); }}>Starter active</Button>
    </div>
    <div style={{ minHeight: 420, height: "55vh" }}>
      {active ? <section className="mx-starter-confirmation" aria-label="Starter computer">
        {bannerOpen && <StarterActiveBanner renewalLabel="Jan 9" onDismiss={() => setBannerOpen(false)}
          onManageBilling={() => setAction("Manage billing selected")} />}
        <pre className="mx-plan-terminal-fixture" aria-label="Terminal preview">$ matrix status{"\n"}Main Computer · online</pre>
        {NotificationHost && receiptOpen && <NotificationHost><StarterReceipt receiptEmail="owner@example.com"
          onOpenComputer={() => { setAction("Open computer selected"); setReceiptOpen(false); }} onDismiss={() => setReceiptOpen(false)} /></NotificationHost>}
      </section> : <FreeComputerAsleep idleMinutes={FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2}
        starter={plan && shape ? { monthlyUsd: plan.monthlyUsd, memoryGb: shape.memoryGb } : undefined}
        onWake={() => setAction("Wake selected")} onCheckout={() => setAction("Starter checkout selected")} />}
    </div>
    {action && <output>{action}</output>}
  </section>;
}
