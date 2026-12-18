import { Platform, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button } from "@/components/ui/Button";
import { GithubLogoIcon, MailIcon } from "@/components/ui/icons";
import { RabbitMark } from "@/components/ui/RabbitMark";

import { AuthLegalNotice } from "./AuthLegalNotice";
import { AuthTextLink } from "./AuthTextLink";
import { AppleLogo, GoogleLogo } from "./SignInLogos";

export type WelcomeProvider = "apple" | "google" | "github";

// From the top of the safe area to the rabbit.
const BRAND_TOP = 79;

export interface WelcomeViewProps {
  /** The provider whose sign-in is running; the other ways in wait meanwhile. */
  busyProvider: WelcomeProvider | null;
  /** Shown in place of the hint, in the danger colour. */
  error: string | null;
  onApple: () => void;
  onGoogle: () => void;
  onGithub: () => void;
  onEmail: () => void;
  onSelfHosted: () => void;
  /** Shows "New here? Create account" when given. */
  onCreateAccount?: () => void;
}

/** The first signed-out screen: the brand, then every way in. */
export function WelcomeView({
  busyProvider,
  error,
  onApple,
  onGoogle,
  onGithub,
  onEmail,
  onSelfHosted,
  onCreateAccount,
}: WelcomeViewProps) {
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  const busy = busyProvider !== null;
  const provider = (name: WelcomeProvider) => ({
    loading: busyProvider === name,
    disabled: busy && busyProvider !== name,
  });

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + BRAND_TOP, paddingBottom: insets.bottom + theme.v2.space[24] },
      ]}
      showsVerticalScrollIndicator={false}
      alwaysBounceVertical={false}
    >
      <View style={styles.brand}>
        <View style={styles.lockup}>
          <RabbitMark height={56} color={theme.v2.colors.wordmark} />
          <Text accessibilityRole="header" style={styles.wordmark}>
            Matrix OS
          </Text>
        </View>
        <Text style={styles.tagline}>
          Your own computer in the cloud. Agents and apps keep working while your phone is in your pocket.
        </Text>
      </View>

      <View style={styles.actions}>
        <View style={styles.providers}>
          {error ? (
            <Text accessibilityLiveRegion="polite" style={[styles.hint, styles.error]}>
              {error}
            </Text>
          ) : (
            <Text style={styles.hint}>Sign in or create an account.</Text>
          )}
          {Platform.OS === "ios" ? (
            <Button
              label="Continue with Apple"
              variant="outline"
              size="large"
              fullWidth
              leading={<AppleLogo />}
              onPress={onApple}
              {...provider("apple")}
            />
          ) : null}
          <Button
            label="Continue with Google"
            variant="outline"
            size="large"
            fullWidth
            leading={<GoogleLogo />}
            onPress={onGoogle}
            {...provider("google")}
          />
          <Button
            label="Continue with GitHub"
            variant="outline"
            size="large"
            fullWidth
            icon={GithubLogoIcon}
            onPress={onGithub}
            {...provider("github")}
          />
          <Button
            label="Continue with email"
            variant="outline"
            size="large"
            fullWidth
            icon={MailIcon}
            onPress={onEmail}
            disabled={busy}
          />
        </View>

        <View style={styles.links}>
          {onCreateAccount ? <AuthTextLink lead="New here?" link="Create account" onPress={onCreateAccount} /> : null}
          <AuthTextLink size="small" lead="Self-hosted?" link="Connect your server" onPress={onSelfHosted} />
        </View>

        <AuthLegalNotice lead="By continuing, you agree to the" terms="Terms" />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.v2.colors.background,
  },
  content: {
    flexGrow: 1,
    justifyContent: "space-between",
    gap: theme.v2.space[24],
    paddingHorizontal: theme.v2.space[20],
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
  },
  brand: {
    alignItems: "center",
    gap: theme.v2.space[12],
  },
  lockup: {
    alignItems: "center",
    gap: theme.v2.space[8],
  },
  wordmark: {
    fontFamily: theme.fonts.displaySemiBold,
    fontSize: 28,
    lineHeight: 35,
    color: theme.v2.colors.wordmark,
  },
  tagline: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
    textAlign: "center",
  },
  actions: {
    gap: theme.v2.space[24],
  },
  providers: {
    gap: theme.v2.space[12],
  },
  hint: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
    textAlign: "center",
  },
  error: {
    color: theme.v2.colors.danger,
  },
  links: {
    gap: theme.v2.space[12],
  },
}));
