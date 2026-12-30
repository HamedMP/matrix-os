import { useIsFocused } from "expo-router";
import { useEffect, useEffectEvent, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button } from "@/components/ui";
import { useAppActive } from "@/lib/use-app-active";

import { Spinner } from "./Spinner";

/** The pause between one check and the next. */
export const MATRIX_AI_CHECK_EVERY_MS = 5_000;
/** How long the checks go on by themselves. A new computer needs a minute or two. */
export const MATRIX_AI_WAIT_LIMIT_MS = 3 * 60_000;

const SPINNER_SIZE = 12;

/**
 * Under the model button while Matrix AI is starting and nothing else can be
 * chosen: says so, and reads the models again until there is one or the limit
 * is reached, which then leaves a way to try again. It only checks while its
 * screen is in front, and each return to the screen starts the wait over. The
 * picker takes it away once a model can be chosen, which ends the checks.
 */
export function MatrixAiReadiness({ onCheck }: {
  /** Reads the models again, or joins the read already on its way. */
  onCheck: () => Promise<unknown>;
}) {
  const { theme } = useUnistyles();
  const focused = useIsFocused();
  const active = useAppActive();
  const visible = focused && active;
  const [attempt, setAttempt] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const check = useEffectEvent(() => {
    onCheck().catch((error: unknown) => {
      // A computer that is restarting does not answer; the next check asks again.
      console.warn("[mobile] Matrix AI check failed:", error instanceof Error ? error.name : "UnknownError");
    });
  });

  useEffect(() => {
    if (!visible) return;
    const deadline = Date.now() + MATRIX_AI_WAIT_LIMIT_MS;
    check();
    const timer = setInterval(() => {
      if (Date.now() < deadline) {
        check();
        return;
      }
      clearInterval(timer);
      setGaveUp(true);
    }, MATRIX_AI_CHECK_EVERY_MS);
    return () => {
      clearInterval(timer);
      setGaveUp(false);
    };
  }, [visible, attempt]);

  if (gaveUp) {
    return (
      <View style={styles.row}>
        <Text accessibilityRole="alert" style={styles.text}>Matrix AI isn’t available right now.</Text>
        <Button variant="outline" label="Try again" onPress={() => setAttempt((count) => count + 1)} />
      </View>
    );
  }
  return (
    <View style={styles.row}>
      <Spinner size={SPINNER_SIZE} color={theme.v2.colors.textSubtle} />
      <Text accessibilityLiveRegion="polite" style={styles.text}>Matrix AI is getting ready…</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexBasis: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[6],
    paddingHorizontal: theme.v2.space[10],
  },
  text: {
    ...theme.v2.text.footnote,
    flexShrink: 1,
    color: theme.v2.colors.textSubtle,
  },
}));
