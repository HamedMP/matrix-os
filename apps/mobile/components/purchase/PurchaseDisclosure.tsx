import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { PRIVACY_POLICY_URL, TERMS_OF_SERVICE_URL, openLegalLink } from "@/lib/legal-links";

/**
 * App Store guideline 3.1.2 under a subscribe button (6.1, 7.2): the
 * subscription's name, length, price and renewal terms, then the Terms of
 * Use and Privacy Policy links.
 */
export function PurchaseDisclosure({ text }: { text: string | null }) {
  return (
    <View testID="purchase-disclosure" style={styles.disclosure}>
      {text ? <Text style={styles.text}>{text}</Text> : null}
      <Text style={styles.text}>
        <Text accessibilityRole="link" style={styles.link} onPress={() => openLegalLink(TERMS_OF_SERVICE_URL)}>
          Terms of Use
        </Text>
        {" · "}
        <Text accessibilityRole="link" style={styles.link} onPress={() => openLegalLink(PRIVACY_POLICY_URL)}>
          Privacy Policy
        </Text>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  disclosure: {
    gap: theme.v2.space[4],
  },
  text: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
    textAlign: "center",
  },
  link: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
    textDecorationLine: "underline",
  },
}));
