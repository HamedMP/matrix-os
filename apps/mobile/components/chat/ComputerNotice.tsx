import { useNavigationContainerRef } from "expo-router";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui";
import { forgetJourneyConnectable } from "@/lib/journey-cache";
import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { showGateFromRoot } from "@/lib/root-navigation";

/**
 * Why Chat cannot send, in the message box, for an account without a computer.
 * A link or a notification can open Chat without going through the setup gate,
 * which would otherwise have said so. A computer that does not answer is the
 * model picker's to tell (ModelReadiness).
 */
export function ComputerNotice() {
  const { userId, hasNoComputer } = useActiveGateway();
  return hasNoComputer ? <NoComputer userId={userId} /> : null;
}

function NoComputer({ userId }: { userId: string }) {
  const navigation = useNavigationContainerRef();
  const openSetup = async () => {
    // The gate opens the shell at once on a remembered "ready", which was about
    // a computer this account no longer has.
    await forgetJourneyConnectable(userId);
    showGateFromRoot(navigation);
  };
  return (
    <View style={styles.row}>
      <Text accessibilityRole="alert" style={styles.text}>
        Chat needs a computer to reply, and this account has none yet.
      </Text>
      <Button variant="outline" label="Set up" onPress={() => void openSetup()} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[12],
    paddingTop: theme.v2.space[10],
    paddingHorizontal: theme.v2.space[14],
  },
  text: {
    ...theme.v2.text.footnote,
    flex: 1,
    color: theme.v2.colors.textSubtle,
  },
}));
