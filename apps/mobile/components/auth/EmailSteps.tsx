import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/Button";

import { AuthField } from "./AuthField";
import { AuthFormScreen } from "./AuthFormScreen";
import { AuthTextLink } from "./AuthTextLink";

export interface EmailStepViewProps {
  email: string;
  onEmailChange: (value: string) => void;
  error: string | null;
  busy: boolean;
  onContinue: () => void;
  onBack: () => void;
  /** Shows "New to Matrix? Create an account" when given. */
  onCreateAccount?: () => void;
}

/** 1.2: the email the account uses, which decides how it signs in. */
export function EmailStepView({ email, onEmailChange, error, busy, onContinue, onBack, onCreateAccount }: EmailStepViewProps) {
  return (
    <AuthFormScreen testID="sign-in-email" title="Continue with email" subtitle="Enter the email you use for Matrix." onBack={onBack}>
      <AuthField
        label="Email"
        value={email}
        onChangeText={onEmailChange}
        error={error}
        placeholder="you@example.com"
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="emailAddress"
        returnKeyType="go"
        autoFocus
        editable={!busy}
        onSubmitEditing={onContinue}
      />
      <View style={styles.buttons}>
        <Button
          label="Continue"
          size="large"
          fullWidth
          loading={busy}
          disabled={email.trim().length === 0}
          onPress={onContinue}
        />
        {onCreateAccount ? (
          <AuthTextLink lead="New to Matrix?" link="Create an account" onPress={onCreateAccount} />
        ) : null}
      </View>
    </AuthFormScreen>
  );
}

export interface PasswordStepViewProps {
  email: string;
  password: string;
  onPasswordChange: (value: string) => void;
  error: string | null;
  signingIn: boolean;
  sendingCode: boolean;
  onSignIn: () => void;
  onEmailCode: () => void;
  onChangeEmail: () => void;
  onBack: () => void;
}

/** 1.3: the account has a password. A code is one tap away. */
export function PasswordStepView({
  email,
  password,
  onPasswordChange,
  error,
  signingIn,
  sendingCode,
  onSignIn,
  onEmailCode,
  onChangeEmail,
  onBack,
}: PasswordStepViewProps) {
  const busy = signingIn || sendingCode;

  return (
    <AuthFormScreen
      testID="sign-in-password"
      title="Enter your password"
      subtitle={
        <View testID="sign-in-password-subtitle" style={styles.subtitleRow}>
          <Text style={styles.subtitle} numberOfLines={1}>
            {email}
          </Text>
          <Text style={styles.subtitle}>·</Text>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Change"
            onPress={onChangeEmail}
            hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text style={styles.subtitleLink}>Change</Text>
          </Pressable>
        </View>
      }
      onBack={onBack}
    >
      <AuthField
        label="Password"
        value={password}
        onChangeText={onPasswordChange}
        error={error}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        autoFocus
        editable={!busy}
        onSubmitEditing={onSignIn}
      />
      <View style={styles.stack}>
        <Button
          label="Sign in"
          size="large"
          fullWidth
          loading={signingIn}
          disabled={password.length === 0 || sendingCode}
          onPress={onSignIn}
        />
        <Button
          label="Email me a code instead"
          variant="outline"
          size="large"
          fullWidth
          loading={sendingCode}
          disabled={signingIn}
          onPress={onEmailCode}
        />
      </View>
    </AuthFormScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  buttons: {
    gap: theme.v2.space[16],
  },
  stack: {
    gap: theme.v2.space[12],
  },
  subtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[6],
  },
  subtitle: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
    flexShrink: 1,
  },
  subtitleLink: {
    ...theme.v2.text.labelMedium,
    color: theme.v2.colors.textDefault,
  },
  pressed: {
    opacity: 0.6,
  },
}));
