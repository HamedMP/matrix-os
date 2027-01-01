import type { ReactNode } from "react";
import { useState } from "react";
import { Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import { FreePlanIncludes } from "@/components/journey/FreePlanIncludes";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { AndroidBackIcon, BackIcon, ComputerIcon, GlobeIcon } from "@/components/ui/icons";
import { FREE_WHILE_PURCHASE_PENDING } from "@/lib/app-store/paywall";
import { machineLine, planRegion, priceLabel, purchaseDisclosure, regionChoices, subscribeLabel, type PaywallPlan, type PaywallRegionChoice } from "@/lib/app-store/plans";
import { ChoiceCard } from "./ChoiceCard";
import { PurchaseDisclosure } from "./PurchaseDisclosure";
import { RegionSheet } from "./RegionSheet";

/** The free plan, or a paid plan by slug. */
export type PaywallChoice = "free" | PaywallPlan["planSlug"];

export interface PlansScreenProps {
  plans: PaywallPlan[];
  /** The size of the paused computer these plans bring back, in its own region; null when a plan gets a new one. */
  pausedMachine?: string | null;
  /** The free plan is a choice only from 3.1, where it can still be set up. */
  freeAvailable: boolean;
  /** A plan purchase from this device may still go through: the free plan shows, turned off, and says why. */
  freeBlocked?: boolean;
  choice: PaywallChoice;
  /** The region chosen so far; each plan runs in the nearest one it is sold in. */
  regionSlug: MatrixHostedBillingRegionSlug | null;
  timeZone: string | undefined;
  onChoose: (choice: PaywallChoice) => void;
  onChooseRegion: (regionSlug: MatrixHostedBillingRegionSlug) => void;
  onBuy: () => void;
  onSetUpFree: () => void;
  onRestore: () => void;
  onBack: () => void;
  /** What is running: its button shows a spinner, and every other control is off until it ends. */
  busy: "purchase" | "restore" | null;
  menu: ReactNode;
}

const WIDE_LAYOUT = 700;
const WIDE_COLUMN = 640;

/** 6.1 "Choose your computer" (6.9 on iPad, 6.10a in dark mode). */
export function PlansScreen(props: PlansScreenProps) {
  const { plans, freeAvailable, freeBlocked = false, choice, timeZone, busy, menu } = props;
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_LAYOUT;
  const [picking, setPicking] = useState(false);
  const plan = plans.find((candidate) => candidate.planSlug === choice) ?? null;
  const region = plan ? planRegion(plan, props.regionSlug, timeZone) : null;
  const choices = plan ? regionChoices(plan, timeZone) : [];
  const where = choices.find((candidate) => candidate.regionSlug === region);

  return (
    <View testID="paywall-plans" style={styles.screen}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        <View style={[styles.column, wide && styles.wideColumn, { paddingTop: insets.top + 56, paddingBottom: insets.bottom + theme.v2.space[24] }]}>
          <View style={[styles.header, wide && styles.wideHeader]}>
            <Text accessibilityRole="header" style={[styles.title, wide && styles.centered]}>Choose your computer</Text>
            <Text style={[styles.subtitle, wide && styles.centered]}>Paid plans are always on and billed monthly.</Text>
          </View>

          <View accessibilityRole="radiogroup" style={styles.options}>
            {freeAvailable ? <FreePlanCard chosen={choice === "free"} blocked={freeBlocked} busy={busy !== null} onChoose={() => props.onChoose("free")} /> : null}
            <View style={[styles.paidPlans, wide && styles.paidPlansRow]}>
              {plans.map((candidate) => (
                <View key={candidate.planSlug} style={wide ? styles.paidPlanWide : undefined}>
                  <ChoiceCard
                    testID={`paywall-plan-${candidate.planSlug}`}
                    title={candidate.label}
                    trailing={priceLabel(candidate.displayPrice)}
                    detail={machineLine(candidate, planRegion(candidate, props.regionSlug, timeZone))}
                    selected={choice === candidate.planSlug}
                    disabled={busy !== null}
                    onSelect={() => props.onChoose(candidate.planSlug)}
                  />
                </View>
              ))}
            </View>
          </View>

          {where ? (
            <WhereItRuns region={where} pausedMachine={props.pausedMachine ?? null} canChange={choices.length > 1} disabled={busy !== null} onChange={() => setPicking(true)} />
          ) : null}

          <PlanActions plan={plan} busy={busy} freeBlocked={freeBlocked} onBuy={props.onBuy} onSetUpFree={props.onSetUpFree} onRestore={props.onRestore} />
        </View>
      </ScrollView>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        accessibilityState={{ disabled: busy !== null }}
        disabled={busy !== null}
        onPress={props.onBack}
        style={({ pressed }) => [styles.back, { top: insets.top + 4 }, pressed && styles.pressed]}
      >
        <Icon icon={Platform.OS === "android" ? AndroidBackIcon : BackIcon} size={24} color={busy !== null ? theme.v2.colors.textSubtle : theme.v2.colors.textDefault} />
      </Pressable>
      <View style={[styles.menu, { top: insets.top + 4 }]}>{menu}</View>

      {plan ? (
        <RegionSheet
          visible={picking}
          choices={choices}
          selected={region}
          onChoose={(regionSlug) => {
            setPicking(false);
            props.onChooseRegion(regionSlug);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </View>
  );
}

/** 6.1's free plan; turned off, with the reason, while a plan purchase from this device may still go through. */
function FreePlanCard({ chosen, blocked, busy, onChoose }: { chosen: boolean; blocked: boolean; busy: boolean; onChoose: () => void }) {
  return (
    <ChoiceCard
      testID="paywall-plan-free"
      title="Free"
      trailing="$0"
      detail={blocked ? FREE_WHILE_PURCHASE_PENDING : undefined}
      selected={chosen && !blocked}
      disabled={busy || blocked}
      onSelect={onChoose}
    >
      <FreePlanIncludes />
    </ChoiceCard>
  );
}

/** Under the plans: the paused computer they bring back, or "Runs in …" with Change when the plan is sold in more than one region. */
function WhereItRuns({ region, pausedMachine, canChange, disabled, onChange }: {
  region: PaywallRegionChoice;
  pausedMachine: string | null;
  canChange: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  const { theme } = useUnistyles();
  if (pausedMachine) return <PausedComputerRow region={region} machine={pausedMachine} />;
  return (
    <View style={styles.regionRow}>
      <Icon icon={GlobeIcon} size={16} color={theme.v2.colors.textSubtle} />
      <Text style={styles.regionText} numberOfLines={1}>
        {`Runs in ${region.label}${region.closest ? " · Closest" : ""}`}
      </Text>
      {canChange ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Change region"
          accessibilityState={{ disabled }}
          disabled={disabled}
          hitSlop={8}
          onPress={onChange}
        >
          <Text style={styles.regionChange}>Change</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The computer the owner comes back to: no plan moves it or resizes it, so there is nothing to change. */
function PausedComputerRow({ region, machine }: { region: PaywallRegionChoice; machine: string }) {
  const { theme } = useUnistyles();
  return (
    <View testID="paywall-paused-computer" style={styles.regionRow}>
      <Icon icon={ComputerIcon} size={16} color={theme.v2.colors.textSubtle} />
      <View style={styles.pausedComputer}>
        <Text style={styles.pausedComputerRegion}>{`Your computer runs in ${region.label}`}</Text>
        <Text style={styles.pausedComputerSize}>{machine}</Text>
      </View>
    </View>
  );
}

/** Subscribe (or Set up for Free), Restore purchases and the 3.1.2 disclosure. Nothing starts while one runs. */
function PlanActions({ plan, busy, freeBlocked, onBuy, onSetUpFree, onRestore }: {
  plan: PaywallPlan | null;
  busy: PlansScreenProps["busy"];
  freeBlocked: boolean;
  onBuy: () => void;
  onSetUpFree: () => void;
  onRestore: () => void;
}) {
  return (
    <View style={styles.actions}>
      {plan ? (
        <Button
          label={subscribeLabel(plan.displayPrice)}
          testID="paywall-subscribe"
          size="large"
          fullWidth
          loading={busy === "purchase"}
          disabled={busy !== null}
          onPress={onBuy}
        />
      ) : (
        <Button label="Set up" testID="paywall-set-up-free" size="large" fullWidth disabled={busy !== null || freeBlocked} onPress={onSetUpFree} />
      )}
      <Button
        label="Restore purchases"
        testID="paywall-restore"
        variant="text"
        fullWidth
        loading={busy === "restore"}
        disabled={busy !== null}
        onPress={onRestore}
      />
      <PurchaseDisclosure text={plan ? purchaseDisclosure(plan.label, plan.displayPrice) : null} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.v2.colors.background,
  },
  scroll: {
    flexGrow: 1,
  },
  column: {
    flexGrow: 1,
    gap: theme.v2.space[16],
    paddingHorizontal: theme.v2.space[20],
  },
  wideColumn: {
    width: "100%",
    maxWidth: WIDE_COLUMN,
    alignSelf: "center",
    justifyContent: "center",
  },
  header: {
    gap: theme.v2.space[4],
  },
  wideHeader: {
    alignItems: "center",
  },
  title: {
    ...theme.v2.text.heading,
    color: theme.v2.colors.textDefault,
  },
  subtitle: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
  centered: {
    textAlign: "center",
  },
  options: {
    gap: theme.v2.space[10],
  },
  paidPlans: {
    gap: theme.v2.space[10],
  },
  paidPlansRow: {
    flexDirection: "row",
  },
  paidPlanWide: {
    flex: 1,
  },
  regionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
    paddingVertical: theme.v2.space[10],
    paddingHorizontal: theme.v2.space[12],
    borderRadius: theme.v2.radius.card,
    backgroundColor: theme.v2.colors.card,
  },
  regionText: {
    ...theme.v2.text.caption,
    flex: 1,
    color: theme.v2.colors.textSubtle,
  },
  pausedComputer: {
    flex: 1,
    gap: theme.v2.space[4],
  },
  pausedComputerRegion: {
    ...theme.v2.text.captionMedium,
    color: theme.v2.colors.textDefault,
  },
  pausedComputerSize: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
  regionChange: {
    ...theme.v2.text.captionMedium,
    color: theme.v2.colors.textDefault,
  },
  actions: {
    gap: theme.v2.space[8],
  },
  back: {
    position: "absolute",
    left: 6,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: {
    opacity: 0.6,
  },
  menu: {
    position: "absolute",
    right: theme.v2.space[16],
  },
}));
