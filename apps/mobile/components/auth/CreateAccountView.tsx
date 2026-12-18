import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/Button";
import { CheckIcon } from "@/components/ui/icons";
import { USERNAME_RULES } from "@/lib/clerk-email-sign-up";
import type { EmailFieldError } from "@/lib/use-email-sign-up";

import { AuthField } from "./AuthField";
import { AuthFormScreen } from "./AuthFormScreen";
import { AuthLegalNotice } from "./AuthLegalNotice";
import { AuthStatusScreen } from "./AuthStatusScreen";
import { AuthTextLink } from "./AuthTextLink";

export interface CreateAccountViewProps {
  email: string;
  onEmailChange: (value: string) => void;
  emailError: EmailFieldError | null;
  username: string;
  onUsernameChange: (value: string) => void;
  usernameError: string | null;
  formError: string | null;
  creating: boolean;
  onCreate: () => void;
  /** Sign in with the email typed here: from the link, or the "has an account" error. */
  onSignIn: () => void;
  onBack: () => void;
}

/**
 * 2.1: an email account. The username starts from the email and names the
 * computer; a taken one (4.5) or an email with an account (4.6) shows under
 * its field once Create account is pressed.
 */
export function CreateAccountView({
  email,
  onEmailChange,
  emailError,
  username,
  onUsernameChange,
  usernameError,
  formError,
  creating,
  onCreate,
  onSignIn,
  onBack,
}: CreateAccountViewProps) {
  const ready = email.trim().length > 0 && username.length > 0;

  return (
    <AuthFormScreen
      testID="create-account"
      title="Create your account"
      subtitle="We’ll email you a 6-digit code to confirm it’s you."
      onBack={onBack}
    >
      <View style={styles.fields}>
        <AuthField
          label="Email"
          value={email}
          onChangeText={onEmailChange}
          error={emailError?.message ?? null}
          errorAction={emailError?.hasAccount ? { label: "Sign in instead", onPress: onSignIn } : undefined}
          placeholder="you@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          returnKeyType="next"
          autoFocus
          editable={!creating}
        />
        <AuthField
          label="Username"
          value={username}
          onChangeText={onUsernameChange}
          error={usernameError}
          hint={USERNAME_RULES}
          placeholder="alex-lee"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username-new"
          textContentType="username"
          returnKeyType="go"
          editable={!creating}
          onSubmitEditing={() => {
            if (ready) onCreate();
          }}
        />
        {formError ? (
          <Text accessibilityLiveRegion="polite" style={styles.error}>
            {formError}
          </Text>
        ) : null}
      </View>
      <View style={styles.buttons}>
        <Button
          label={creating ? "Sending code…" : "Create account"}
          size="large"
          fullWidth
          disabled={!ready}
          onPress={creating ? undefined : onCreate}
        />
        <AuthLegalNotice lead="By creating an account, you agree to the" terms="Terms of Service" />
        <AuthTextLink lead="Already have an account?" link="Sign in" onPress={onSignIn} />
      </View>
    </AuthFormScreen>
  );
}

/** 2.4: the account exists and its email is verified, but the session did not start. */
export function EmailVerifiedView({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <AuthStatusScreen
      testID="create-account-verified"
      icon={CheckIcon}
      title="Your email is verified"
      body="Your account is ready, but we couldn’t sign you in. Try again to continue."
      actions={<Button label="Try again" size="large" fullWidth loading={retrying} onPress={onRetry} />}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: {
    gap: theme.v2.space[16],
  },
  buttons: {
    gap: theme.v2.space[16],
  },
  error: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.danger,
  },
}));
