import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { openLegalLink, PRIVACY_POLICY_URL, TERMS_OF_SERVICE_URL } from "@/lib/legal-links";

export function AuthLegalLinks({ prefix, testID, leftAligned = false }: {
  prefix: string;
  testID?: string;
  leftAligned?: boolean;
}) {
  return (
    <View style={leftAligned ? undefined : styles.centered}>
      <Text style={[styles.text, !leftAligned && styles.textCentered]}>{prefix}</Text>
      <View style={[styles.links, !leftAligned && styles.linksCentered]} testID={testID}>
        <LegalLink label="Terms of Service" url={TERMS_OF_SERVICE_URL} />
        <Text style={styles.text}>and</Text>
        <LegalLink label="Privacy Policy" url={PRIVACY_POLICY_URL} />
      </View>
    </View>
  );
}

// Give the links separate tap targets and avoid overlapping the surrounding text.
function LegalLink({ label, url }: { label: string; url: string }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      onPress={() => openLegalLink(url)}
      style={({ pressed }) => [styles.target, pressed && styles.pressed]}
    >
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  centered: {
    marginTop: 22,
    paddingHorizontal: theme.v2.spacing.lg,
    alignItems: "center",
  },
  links: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start" },
  linksCentered: { justifyContent: "center" },
  text: {
    fontFamily: theme.v2.fonts.body,
    fontSize: 12,
    color: theme.v2.appColors.muted,
    lineHeight: 18,
  },
  textCentered: { textAlign: "center" },
  target: {
    minHeight: 44,
    justifyContent: "flex-start",
    paddingHorizontal: theme.v2.spacing.xs,
  },
  link: {
    fontFamily: theme.v2.fonts.medium,
    fontSize: 12,
    color: theme.v2.appColors.ink,
    textDecorationLine: "underline",
    lineHeight: 18,
  },
  pressed: { opacity: 0.6 },
}));
