import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { PRIVACY_POLICY_URL, TERMS_OF_SERVICE_URL, openLegalLink } from "@/lib/legal-links";

export interface AuthLegalNoticeProps {
  /** The sentence before the links, such as "By continuing, you agree to the". */
  lead: string;
  /** What the terms link reads: "Terms" or "Terms of Service". */
  terms: string;
}

/**
 * "By continuing, you agree to the Terms and Privacy Policy." The two links
 * are spans inside the sentence, so it wraps as one line of text; each is
 * still its own link for screen readers.
 */
export function AuthLegalNotice({ lead, terms }: AuthLegalNoticeProps) {
  return (
    <Text style={styles.notice}>
      {`${lead} `}
      <Text accessibilityRole="link" style={styles.link} onPress={() => openLegalLink(TERMS_OF_SERVICE_URL)}>
        {terms}
      </Text>
      {" and "}
      <Text accessibilityRole="link" style={styles.link} onPress={() => openLegalLink(PRIVACY_POLICY_URL)}>
        Privacy Policy
      </Text>
      .
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: {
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
