import { useState } from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { MatrixAppStoreCreditPack } from "@matrix-os/contracts";

import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { CheckIcon, SuccessIcon } from "@/components/ui/icons";
import { Sheet } from "@/components/ui/Sheet";
import { billingPurchaseResult, creditPackLabel } from "@/lib/app-store/billing";
import type { AppStoreProducts } from "@/lib/app-store/products";
import { purchaseFromAppStore } from "@/lib/app-store/purchase";
import type { AppStoreSession } from "@/lib/app-store/storekit";
import { useMatrixCreditBalance } from "@/lib/queries/use-matrix-credit-balance";
import { ChoiceCard } from "./ChoiceCard";
import { purchaseOutcomeFor, showPurchaseResult } from "./show-purchase-result";

type Pack = AppStoreProducts["creditPacks"][number];
const PREFERRED_PACK: MatrixAppStoreCreditPack = "usd_10";

/** 7.5 Buy Matrix AI credit, then 7.6 Credit added. Each pack is a one-time App Store purchase. */
export function BuyCreditSheet({ visible, packs, session, onClose }: {
  visible: boolean;
  packs: Pack[];
  session: AppStoreSession;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Sheet visible={visible} onClose={onClose} showDragIndicator testID="buy-credit-sheet">
      <View style={[styles.content, { paddingBottom: insets.bottom + 16 }]}>
        {visible ? <BuyCredit packs={packs} session={session} onClose={onClose} /> : null}
      </View>
    </Sheet>
  );
}

function BuyCredit({ packs, session, onClose }: { packs: Pack[]; session: AppStoreSession; onClose: () => void }) {
  const credit = useMatrixCreditBalance();
  const [picked, setPicked] = useState(() => (packs.find((pack) => pack.pack === PREFERRED_PACK) ?? packs[0])?.pack ?? null);
  const [buying, setBuying] = useState(false);
  const [sheet] = useState(() => ({}));
  /** The pack bought and the balance before it, once the server credited it. */
  const [added, setAdded] = useState<{ pack: MatrixAppStoreCreditPack; before: number | null } | null>(null);
  const pack = packs.find((candidate) => candidate.pack === picked) ?? null;

  async function buy() {
    if (buying || !pack) return;
    setBuying(true);
    const before = credit.balanceMicrousd;
    const outcome = await purchaseOutcomeFor(purchaseFromAppStore({ kind: "credit", pack: pack.pack }, session), sheet);
    // The sheet was opened again and joined this purchase: that copy says what happened.
    if (!outcome) return setBuying(false);
    if (outcome.kind === "completed") {
      await credit.refetch();
      setBuying(false);
      return setAdded({ pack: pack.pack, before });
    }
    setBuying(false);
    const result = billingPurchaseResult(outcome, { kind: "credit" });
    showPurchaseResult(result);
    // Nothing was charged: the owner may try again or pick another pack.
    if (result.kind === "close" || result.kind === "support") onClose();
  }

  if (added) {
    // A balance read before the ledger caught up is not called new.
    const grew = added.before !== null && credit.balanceMicrousd !== null && credit.balanceMicrousd > added.before;
    return <CreditAdded message={`${creditPackLabel(added.pack)} is ready to use.${grew ? ` Your balance is now ${credit.label}.` : ""}`} onDone={onClose} />;
  }

  return (
    <>
      <Text accessibilityRole="header" style={styles.title}>Buy Matrix AI credit</Text>
      {credit.label ? (
        <View style={styles.balance}>
          <Text style={styles.subtle}>Current balance</Text>
          <Text style={styles.balanceValue}>{credit.label}</Text>
        </View>
      ) : null}
      <View accessibilityRole="radiogroup" style={styles.options}>
        {packs.map((candidate) => (
          <ChoiceCard
            key={candidate.pack}
            title={creditPackLabel(candidate.pack)}
            trailing={candidate.displayPrice}
            selected={candidate.pack === picked}
            disabled={buying}
            onSelect={() => setPicked(candidate.pack)}
          />
        ))}
      </View>
      <NoSubscriptionNote />
      {pack ? (
        <Button label={`Buy for ${pack.displayPrice}`} size="large" fullWidth loading={buying} disabled={buying} onPress={() => void buy()} />
      ) : null}
    </>
  );
}

function NoSubscriptionNote() {
  const { theme } = useUnistyles();
  return (
    <View style={styles.noteRow}>
      <Icon icon={CheckIcon} size={14} color={theme.v2.colors.textSubtle} />
      <Text style={[styles.subtle, styles.noteText]}>Credit doesn’t expire. One-time purchase, no subscription.</Text>
    </View>
  );
}

function CreditAdded({ message, onDone }: { message: string; onDone: () => void }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.added}>
      <View style={styles.addedIcon}>
        <Icon icon={SuccessIcon} size={22} color={theme.v2.colors.textDefault} />
      </View>
      <Text accessibilityRole="header" style={styles.title}>Credit added</Text>
      <Text style={[styles.subtle, styles.centered]}>{message}</Text>
      <Button label="Done" size="large" fullWidth onPress={onDone} />
    </View>
  );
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
  balance: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: theme.v2.space[10],
    paddingHorizontal: theme.v2.space[12],
    borderRadius: theme.v2.radius.card,
    backgroundColor: theme.v2.colors.card,
  },
  balanceValue: {
    ...theme.v2.text.captionMedium,
    color: theme.v2.colors.textDefault,
  },
  options: {
    gap: theme.v2.space[10],
  },
  subtle: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
  noteRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.v2.space[8],
  },
  noteText: {
    flex: 1,
  },
  added: {
    alignItems: "center",
    gap: theme.v2.space[12],
  },
  addedIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.v2.colors.card,
  },
  centered: {
    textAlign: "center",
  },
}));
