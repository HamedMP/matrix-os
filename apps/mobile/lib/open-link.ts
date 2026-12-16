import * as Clipboard from "expo-clipboard";
import { Alert, Linking } from "react-native";

const MAILTO = "mailto:";

/**
 * Opens a link the owner asked for. iOS cannot open `mailto:` without a mail
 * account (or on a simulator), so an email link shows its address to copy
 * instead of failing with nothing on screen.
 */
export async function openLink(url: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch (error: unknown) {
    console.warn("[mobile] link did not open", error instanceof Error ? error.name : typeof error);
    if (url.startsWith(MAILTO)) showAddress(url.slice(MAILTO.length));
  }
}

function showAddress(address: string): void {
  Alert.alert("Contact support", `Email us at ${address}.`, [
    { text: "OK", style: "cancel" },
    {
      text: "Copy address",
      onPress: () => void Clipboard.setStringAsync(address).catch((error: unknown) => {
        console.warn("[mobile] address not copied", error instanceof Error ? error.name : typeof error);
      }),
    },
  ]);
}
