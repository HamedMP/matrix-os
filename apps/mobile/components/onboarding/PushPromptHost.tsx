import { useRouter } from "expo-router";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { PushPrePrompt } from "@/components/onboarding/PushPrePrompt";
import { capture } from "@/lib/analytics";
import { usePushPrePrompt } from "@/lib/push-permission-timing";

/** Overlays the pre-prompt at the bottom of Studio when it is the value moment (no layout shift). */
export function PushPromptHost({ agentStarted, needsYouNow }: { agentStarted: boolean; needsYouNow: boolean }) {
  const router = useRouter();
  const prompt = usePushPrePrompt({ agentStarted, needsYouNow });
  if (!prompt.visible) return null;
  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <PushPrePrompt
        onNotNow={() => {
          capture("mobile_push_permission", { result: "not_now" });
          prompt.notNow();
        }}
        onAllow={() => {
          void prompt.allow().then((result) => {
            capture("mobile_push_permission", { result });
            // Delivery is chosen per computer on the existing notifications screen (spec 652 consent).
            if (result === "granted") router.push("/settings-detail/notifications" as never);
          });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  overlay: { position: "absolute", left: 0, right: 0, bottom: 0 },
}));
