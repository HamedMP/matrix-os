import { useState } from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import type { MatrixBillingStatusV2 } from "@matrix-os/contracts";

import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { billingDate, billingPurchaseResult, firstChangeChoice, planLabelOf, type ChangePlanChoice } from "@/lib/app-store/billing";
import { priceLabel, purchaseDisclosure } from "@/lib/app-store/plans";
import { purchaseFromAppStore } from "@/lib/app-store/purchase";
import type { AppStoreSession } from "@/lib/app-store/storekit";
import { ChoiceCard } from "./ChoiceCard";
import { PurchaseDisclosure } from "./PurchaseDisclosure";
import { purchaseOutcomeFor, showPurchaseResult } from "./show-purchase-result";

type Entitlement = NonNullable<MatrixBillingStatusV2["entitlement"]>;

/**
 * 7.2 Change plan: Apple changes the subscription StoreKit holds in place. A
 * larger plan applies now; a smaller one at the next renewal. The computer
 * stays in its region.
 */
export function ChangePlanSheet({ visible, choices, entitlement, session, onClose, onChanged }: {
  visible: boolean;
  choices: ChangePlanChoice[];
  entitlement: Entitlement;
  session: AppStoreSession;
  onClose: () => void;
  /** The plan, or its next renewal, changed: read billing status again. */
  onChanged: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Sheet visible={visible} onClose={onClose} showDragIndicator testID="change-plan-sheet">
      <View style={[styles.content, { paddingBottom: insets.bottom + 16 }]}>
        {visible ? <ChangePlan choices={choices} entitlement={entitlement} session={session} onClose={onClose} onChanged={onChanged} /> : null}
      </View>
    </Sheet>
  );
}

function ChangePlan({ choices, entitlement, session, onClose, onChanged }: {
  choices: ChangePlanChoice[];
  entitlement: Entitlement;
  session: AppStoreSession;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [picked, setPicked] = useState(() => firstChangeChoice(choices)?.plan.planSlug ?? null);
  const [buying, setBuying] = useState(false);
  const [sheet] = useState(() => ({}));
  const choice = choices.find((candidate) => candidate.plan.planSlug === picked) ?? null;
  const currentLabel = planLabelOf(entitlement.planSlug);
  const renewal = billingDate(entitlement.appStore?.expiresAt);

  async function buy() {
    const regionSlug = entitlement.runtimePlacement?.regionSlug;
    if (buying || !choice || choice.current || !regionSlug) return;
    setBuying(true);
    const outcome = await purchaseOutcomeFor(purchaseFromAppStore({ kind: "plan", planSlug: choice.plan.planSlug, regionSlug }, session), sheet);
    setBuying(false);
    // The sheet was opened again and joined this purchase: that copy says what happened.
    if (!outcome) return;
    const result = billingPurchaseResult(outcome, { kind: "plan", label: choice.plan.label, renewal });
    showPurchaseResult(result);
    // Nothing was charged: the owner may try again or pick another plan.
    if (result.kind === "stay" || result.kind === "keep-open") return;
    onClose();
    onChanged();
  }

  return (
    <>
      <Text accessibilityRole="header" style={styles.title}>Change plan</Text>
      <View accessibilityRole="radiogroup" style={styles.options}>
        {choices.map((candidate) => (
          <ChoiceCard
            key={candidate.plan.planSlug}
            title={candidate.plan.label}
            tag={candidate.current ? "Current" : undefined}
            trailing={priceLabel(candidate.plan.displayPrice)}
            detail={candidate.machine}
            accessibilityLabel={[
              candidate.plan.label,
              candidate.current ? "current plan" : null,
              priceLabel(candidate.plan.displayPrice),
              candidate.machine,
            ].filter(Boolean).join(", ")}
            selected={candidate.plan.planSlug === picked}
            disabled={buying}
            onSelect={() => setPicked(candidate.plan.planSlug)}
          />
        ))}
      </View>
      {choice && !choice.current ? <Text style={styles.note}>{changeNote(choice, currentLabel, renewal)}</Text> : null}
      <Button
        label={buttonLabel(choice, renewal)}
        size="large"
        fullWidth
        loading={buying}
        disabled={buying || !choice || choice.current}
        onPress={() => void buy()}
      />
      {choice && !choice.current ? <PurchaseDisclosure text={purchaseDisclosure(choice.plan.label, choice.plan.displayPrice)} /> : null}
    </>
  );
}

function changeNote(choice: ChangePlanChoice, currentLabel: string, renewal: string | null): string {
  if (choice.direction === "upgrade") return `Upgrades take effect now. Apple refunds the unused part of ${currentLabel}.`;
  return renewal
    ? `Smaller plans start at your next renewal, on ${renewal}. You keep ${currentLabel} until then.`
    : `Smaller plans start at your next renewal. You keep ${currentLabel} until then.`;
}

function buttonLabel(choice: ChangePlanChoice | null, renewal: string | null): string {
  if (!choice || choice.current) return "Current plan";
  if (choice.direction === "upgrade") return `Upgrade for ${priceLabel(choice.plan.displayPrice)}`;
  return renewal ? `Switch on ${renewal}` : "Switch at next renewal";
}

const styles = StyleSheet.create((theme) => ({
  content: {
    gap: theme.v2.space[12],
    paddingTop: theme.v2.space[24],
    paddingHorizontal: theme.v2.space[20],
  },
  title: {
    ...theme.v2.text.headline,
    color: theme.v2.colors.textDefault,
  },
  options: {
    gap: theme.v2.space[10],
  },
  note: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
}));
