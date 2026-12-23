import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import type { MatrixBillingStatusV2, MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import { AuthStatusScreen } from "@/components/auth/AuthStatusScreen";
import { Button } from "@/components/ui/Button";
import { GlobeIcon } from "@/components/ui/icons";
import { nearestRegion, soldRegions } from "@/lib/app-store/plans";
import type { AppStoreSession } from "@/lib/app-store/storekit";
import { chooseAppStoreRegion } from "@/lib/requests/app-store";
import { RegionStepScreen } from "./RegionStepScreen";

const REGION_FULL = "That region is full right now. Pick another region.";
const REGION_NOT_SAVED = "We couldn’t save your region. Check your connection, then try again.";

/**
 * The region step for an App Store plan that has none: the regions its plan
 * is sold in, the closest picked. Continue saves the choice, then builds.
 */
export function ChooseRegion({ entitlement, session, preferred = null, timeZone, onChosen, onContactSupport, menu }: {
  entitlement: NonNullable<MatrixBillingStatusV2["entitlement"]>;
  session: AppStoreSession;
  /** Picked first when the plan is sold there: the region chosen on 6.1 before a Restore. */
  preferred?: MatrixHostedBillingRegionSlug | null;
  timeZone: string | undefined;
  /** The region is saved, or the owner asks again (status and journey are read afresh). */
  onChosen: () => void;
  onContactSupport: () => void;
  menu: ReactNode;
}) {
  const sold = entitlement.allowedSelections
    .filter((selection) => selection.planSlug === entitlement.planSlug)
    .map((selection) => selection.regionSlug);
  const choices = soldRegions(sold, timeZone);
  const [picked, setPicked] = useState<MatrixHostedBillingRegionSlug | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second tap before the first re-renders must not post the region twice.
  const saving = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const kept = choices.some((choice) => choice.regionSlug === preferred) ? preferred : null;
  const selected = picked ?? kept ?? nearestRegion(choices, timeZone)?.regionSlug ?? null;

  async function save() {
    if (!selected || saving.current) return;
    saving.current = true;
    setWorking(true);
    setError(null);
    const answer = await chooseAppStoreRegion(session.getToken, selected);
    saving.current = false;
    if (!mounted.current) return;
    setWorking(false);
    if (answer.ok) return onChosen();
    setError(answer.code === "capacity_unavailable" ? REGION_FULL : REGION_NOT_SAVED);
  }

  if (choices.length === 0) {
    // Nothing to pick: the plan is sold in no region right now.
    return (
      <AuthStatusScreen
        testID="paywall-region-step-empty"
        icon={GlobeIcon}
        title="No region available"
        body="Your plan is active, but no region has room for its computer right now. Check again later, or contact support."
        menu={menu}
        actions={
          <>
            <Button label="Check again" size="large" fullWidth onPress={onChosen} />
            <Button label="Contact support" variant="outline" size="large" fullWidth onPress={onContactSupport} />
          </>
        }
      />
    );
  }

  return (
    <RegionStepScreen
      choices={choices}
      selected={selected}
      onChoose={(regionSlug) => {
        setPicked(regionSlug);
        setError(null);
      }}
      onContinue={() => void save()}
      working={working}
      error={error}
      menu={menu}
    />
  );
}
