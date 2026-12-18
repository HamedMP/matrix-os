import type { ReactNode } from "react";
import { Platform } from "react-native";
import { ScreenStack, ScreenStackItem } from "react-native-screens";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { stepHasBack, type SignInStep } from "@/lib/sign-in-steps";

export interface AuthStepStackItem {
  step: SignInStep;
  content: ReactNode;
}

interface AuthStepStackProps {
  /** The steps walked through so far, the one showing last. */
  steps: readonly AuthStepStackItem[];
  /** The user swiped `step` away; drop it so the step under it shows. */
  onSwipeBack: (step: SignInStep) => void;
}

/**
 * The sign-in steps on a native stack, the same kind the app's pages use: a
 * new step slides in over the last one, a step that goes away slides back, and
 * on iOS a swipe from the left edge goes back one step. Android's back button
 * is handled by the sign-in screen, as the app's own stack does.
 */
export function AuthStepStack({ steps, onSwipeBack }: AuthStepStackProps) {
  const { theme } = useUnistyles();

  return (
    <ScreenStack style={styles.stack}>
      {steps.map(({ step, content }, index) => {
        const showing = index === steps.length - 1;
        return (
          <ScreenStackItem
            key={step}
            screenId={step}
            testID={`sign-in-step-${step}`}
            activityState={2}
            style={StyleSheet.absoluteFill}
            contentStyle={{ backgroundColor: theme.v2.colors.background }}
            headerConfig={{ hidden: true }}
            // A step that replaces another (create account to sign in) moves
            // forward, so it slides in like a new step.
            replaceAnimation="push"
            gestureEnabled={Platform.OS === "ios" && index > 0 && stepHasBack(step)}
            hideKeyboardOnSwipe
            aria-hidden={!showing}
            onDismissed={() => onSwipeBack(step)}
          >
            {content}
          </ScreenStackItem>
        );
      })}
    </ScreenStack>
  );
}

const styles = StyleSheet.create({
  stack: {
    flex: 1,
  },
});
