import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { CloudComputerIcon, LaptopComputerIcon, ServerComputerIcon } from "@/components/m/icons";
import { CloseIcon, IconButton, Sheet } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

import { SettingsCard, SettingsLinkRow } from "./SettingsChrome";

type Option = "mac" | "ssh";

// Pairing a Mac or adding an SSH server happens on a computer; the phone says
// where, instead of offering a button that does nothing.
const HOW_TO: Record<Option, string> = {
  mac: "Open Matrix on your Mac and choose Pair this Mac. It shows up here once it is paired.",
  ssh: "Add an SSH server from Matrix on a computer, under Settings, Computers, Add. It shows up here once it connects.",
};

export interface AddComputerSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Connects this phone to a Matrix computer by its address (the existing sign-in screen). */
  onConnectMatrixComputer: () => void;
  /** M19: pair a laptop, server or Pi by the code or QR from `matrix join`. */
  onPairWithCode: () => void;
}

/** M12.4 Add: Mac, SSH server or Matrix computer. */
export function AddComputerSheet({ visible, onClose, onConnectMatrixComputer, onPairWithCode }: AddComputerSheetProps) {
  const { theme } = useUnistyles();
  const [howTo, setHowTo] = useState<Option | null>(null);
  const close = () => {
    setHowTo(null);
    onClose();
  };
  return (
    <Sheet visible={visible} onClose={close} testID="add-computer-sheet">
      <View style={styles.content}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>Add a computer</Text>
          <IconButton
            accessibilityLabel="Close add computer options"
            icon={CloseIcon}
            iconSize={20}
            iconColor={theme.v2.colors.textDefault}
            buttonSize={mTokens.touch}
            onPress={close}
          />
        </View>
        <SettingsCard>
          <SettingsLinkRow
            label="Pair with a code"
            icon={ServerComputerIcon}
            detail="A laptop, server or Pi running matrix join"
            accessibilityLabel="Pair with a code"
            onPress={() => {
              close();
              onPairWithCode();
            }}
          />
          <SettingsLinkRow label="Mac"icon={LaptopComputerIcon} detail="Pair from Matrix on your Mac" accessibilityLabel="Mac" onPress={() => setHowTo("mac")} />
          <SettingsLinkRow label="SSH server" icon={ServerComputerIcon} detail="A server you reach over SSH" accessibilityLabel="SSH server" onPress={() => setHowTo("ssh")} />
          <SettingsLinkRow
            label="Matrix computer"
            icon={CloudComputerIcon}
            detail="Connect one by its address"
            accessibilityLabel="Matrix computer"
            onPress={() => {
              close();
              onConnectMatrixComputer();
            }}
          />
        </SettingsCard>
        {howTo ? <Text accessibilityLiveRegion="polite" style={styles.howTo}>{HOW_TO[howTo]}</Text> : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { paddingHorizontal: mTokens.margin, paddingTop: theme.v2.space[12], paddingBottom: theme.v2.space[24], gap: theme.v2.space[12] },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  howTo: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
}));
