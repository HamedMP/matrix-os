import * as LocalAuthentication from "expo-local-authentication";
import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { capacityCards, type MobileCapacity, type MobileReclaimProposal } from "@matrix-os/contracts/mobile";

import { Button, PressableScale } from "@/components/ui";

/**
 * M17.9 on top of Needs you (`3372:297789`), Native: reclaim memory on a
 * pressured computer (all idle items, or the ones chosen) and approve a job
 * computer, each after Face ID or the passcode. Wait hides the suggestion here.
 * swarm-stub: the WS-4 `mobile_action` proof joins when its wire format exists.
 */
export function CapacityCards({ capacity, onReclaim, onApproveJob }: {
  capacity: MobileCapacity;
  onReclaim: (proposal: MobileReclaimProposal, itemIds: string[] | null) => Promise<void>;
  onApproveJob: (goalId: string, jobLabel: string) => Promise<void>;
}) {
  const cards = capacityCards(capacity);
  const proposal = cards.reclaim ? capacity.reclaim.find((candidate) => candidate.id === cards.reclaim!.proposalId) : undefined;
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [waited, setWaited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const job = cards.job && cards.job.jobLabel !== waited ? cards.job : null;

  const run = async (promptMessage: string, action: () => Promise<void>, failure: string) => {
    setError(null);
    const presence = await LocalAuthentication.authenticateAsync({ promptMessage, cancelLabel: "Cancel", disableDeviceFallback: false });
    if (!presence.success) {
      setError("This needs Face ID or your passcode.");
      return;
    }
    setBusy(true);
    try {
      await action();
      setChoosing(false);
      setChosen([]);
    } catch (cause: unknown) {
      console.warn("[mobile] capacity action failed", cause instanceof Error ? cause.name : typeof cause);
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  if (!cards.reclaim && !job) return null;
  return (
    <View style={styles.wrap}>
      {cards.reclaim && proposal ? (
        <View style={[styles.card, styles.warn]}>
          <Text accessibilityRole="header" style={[styles.title, styles.warnText]}>{cards.reclaim.title}</Text>
          <Text style={[styles.detail, styles.warnText]}>{cards.reclaim.detail}</Text>
          {choosing ? (
            <View style={styles.items}>
              {cards.reclaim.items.map((item) => {
                const checked = chosen.includes(item.id);
                return (
                  <PressableScale
                    key={item.id}
                    accessibilityRole="checkbox"
                    accessibilityLabel={`${item.label}, ${item.size}`}
                    accessibilityState={{ checked }}
                    onPress={() => setChosen((current) => (checked ? current.filter((id) => id !== item.id) : [...current, item.id]))}
                    style={styles.item}
                  >
                    <View style={[styles.box, checked && styles.boxChecked]} />
                    <Text style={styles.itemLabel}>{item.label}</Text>
                    <Text style={styles.detail}>{`${item.size} · undo: ${item.undo}`}</Text>
                  </PressableScale>
                );
              })}
              <Button label={`Reclaim ${chosen.length} selected`} fullWidth loading={busy} disabled={chosen.length === 0 || busy} onPress={() => void run(cards.reclaim!.title, () => onReclaim(proposal, chosen), "Couldn't reclaim. Try again.")} />
            </View>
          ) : (
            <View style={styles.actions}>
              <Button label={cards.reclaim.button} loading={busy} disabled={busy} onPress={() => void run(cards.reclaim!.title, () => onReclaim(proposal, null), "Couldn't reclaim. Try again.")} />
              <Button label="Choose" variant="secondary" onPress={() => setChoosing(true)} />
            </View>
          )}
        </View>
      ) : null}
      {job ? (
        <View style={[styles.card, styles.info]}>
          <Text accessibilityRole="header" style={[styles.title, styles.infoText]}>{job.title}</Text>
          <Text style={[styles.detail, styles.infoText]}>{job.detail}</Text>
          <View style={styles.actions}>
            <Button label="Approve with Face ID" loading={busy} disabled={busy} onPress={() => void run(job.title, () => onApproveJob(job.goalId, job.jobLabel), "Couldn't start the job computer. Try again.")} />
            <Button label="Wait" variant="secondary" onPress={() => setWaited(job.jobLabel)} />
          </View>
        </View>
      ) : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: { gap: theme.v2.space[8], paddingBottom: theme.v2.space[8] },
  card: { gap: theme.v2.space[6], padding: theme.v2.space[12], borderRadius: theme.v2.radius.field },
  warn: { backgroundColor: theme.v2.colors.card, borderWidth: 1, borderColor: theme.v2.colors.action },
  info: { backgroundColor: theme.v2.colors.card, borderWidth: 1, borderColor: theme.v2.colors.info },
  title: { ...theme.v2.text.bodySemiBold },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  warnText: { color: theme.v2.colors.action },
  infoText: { color: theme.v2.colors.info },
  actions: { flexDirection: "row", gap: theme.v2.space[8], paddingTop: theme.v2.space[4] },
  items: { gap: theme.v2.space[4], paddingTop: theme.v2.space[4] },
  item: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[8], minHeight: 44 },
  box: { width: 20, height: 20, borderRadius: theme.v2.radius.tag, borderWidth: 1.5, borderColor: theme.v2.colors.textSubtle },
  boxChecked: { backgroundColor: theme.v2.colors.textDefault, borderColor: theme.v2.colors.textDefault },
  itemLabel: { ...theme.v2.text.label, color: theme.v2.colors.textDefault, flex: 1 },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
