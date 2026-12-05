import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { BackIcon } from "@/components/ui/icons";
import { isLikelyEmail, isValidVerificationCode, MAX_VERIFICATION_CODE_INPUT_LENGTH } from "@/lib/clerk-sign-in";
import { useEmailCodeSignUp } from "@/lib/use-email-code-sign-up";
import { AuthLegalLinks } from "./AuthLegalLinks";

export function EmailSignUpScreen({ initialEmail, onBack, onSuccess }: {
  initialEmail: string;
  onBack: () => void;
  onSuccess: () => void;
}) {
  const insets = useSafeAreaInsets();
  const flow = useEmailCodeSignUp(initialEmail, onSuccess);
  const { attempt, busy } = flow;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? undefined : "height"} style={styles.screen}>
      <ScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 20 }]}
      >
        <View style={styles.content}>
          <IconButton
            icon={BackIcon}
            accessibilityLabel="Back"
            onPress={attempt ? flow.useDifferentEmail : onBack}
            disabled={Boolean(busy)}
          />
          <Text accessibilityRole="header" style={styles.title}>
            {attempt ? "Verify your email" : "Create your account"}
          </Text>
          {attempt ? <VerifyEmailStep flow={flow} /> : <EmailEntryStep flow={flow} onBack={onBack} />}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

type SignUpFlow = ReturnType<typeof useEmailCodeSignUp>;

function EmailEntryStep({ flow, onBack }: { flow: SignUpFlow; onBack: () => void }) {
  const { busy, email, error, ready } = flow;
  const canSend = ready && !busy && isLikelyEmail(email);
  return (
    <>
      <View style={styles.field}>
        <Text style={styles.label}>Email</Text>
        <TextField
          accessibilityLabel="Email address"
          placeholder="you@example.com"
          value={email}
          onChangeText={flow.changeEmail}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          keyboardType="email-address"
          maxLength={254}
          returnKeyType="go"
          editable={!busy}
          onSubmitEditing={canSend ? flow.sendCode : undefined}
        />
      </View>
      <SignUpError message={error} />
      <Button fullWidth size="large" label={busy ? "Sending…" : "Send code"} disabled={!canSend} onPress={flow.sendCode} />
      <Text style={styles.hint}>We’ll email you a 6-digit code. No password needed.</Text>
      <Button variant="text" label="Already have an account? Sign in" disabled={Boolean(busy)} onPress={onBack} />
    </>
  );
}

function VerifyEmailStep({ flow }: { flow: SignUpFlow }) {
  const { attempt, busy, error, verified } = flow;
  const canVerify = !busy && (verified || isValidVerificationCode(flow.code));
  const verifyLabel = attempt?.kind === "sign-in" ? "Verify and sign in" : "Verify and create account";
  return (
    <>
      {verified ? <Text style={styles.hint}>Your email is verified.</Text> : <VerificationCodeInput flow={flow} canVerify={canVerify} />}
      <SignUpError message={error} />
      {attempt?.kind === "sign-up" && !verified ? (
        <AuthLegalLinks leftAligned prefix="By choosing Verify and create account, you agree to the" />
      ) : null}
      <Button
        fullWidth size="large"
        label={verificationButtonLabel(verifyLabel, verified, busy === "verify")}
        disabled={!canVerify}
        onPress={flow.verifyCode}
      />
      {!verified ? <ResendCodeButton flow={flow} /> : null}
      <Button fullWidth variant="secondary" size="large" label="Use a different email" disabled={Boolean(busy)} onPress={flow.useDifferentEmail} />
    </>
  );
}

function VerificationCodeInput({ flow, canVerify }: { flow: SignUpFlow; canVerify: boolean }) {
  return (
    <>
      <Text style={styles.hint}>We sent a 6-digit code to {flow.attempt?.address}.</Text>
      <View style={styles.field}>
        <Text style={styles.label}>Code</Text>
        <TextField
          accessibilityLabel="Verification code"
          placeholder="123456"
          value={flow.code}
          onChangeText={flow.changeCode}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={MAX_VERIFICATION_CODE_INPUT_LENGTH}
          editable={!flow.busy}
          invalid={Boolean(flow.error)}
          onSubmitEditing={canVerify ? flow.verifyCode : undefined}
        />
      </View>
    </>
  );
}

function ResendCodeButton({ flow }: { flow: SignUpFlow }) {
  const { busy, remainingSeconds } = flow;
  const cooldown = remainingSeconds > 0;
  let label = cooldown ? `Resend code in ${remainingSeconds}s` : "Resend code";
  if (busy === "send") label = "Sending…";
  return <Button fullWidth variant="secondary" size="large" label={label} disabled={Boolean(busy) || cooldown} onPress={flow.sendCode} />;
}

function SignUpError({ message }: { message: string | null }) {
  return message ? <Text accessibilityRole="alert" style={styles.error}>{message}</Text> : null;
}

function verificationButtonLabel(label: string, verified: boolean, busy: boolean) {
  if (verified) return busy ? "Continuing…" : "Continue";
  return busy ? "Verifying…" : label;
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.appColors.canvas },
  scroll: { flexGrow: 1, paddingHorizontal: theme.v2.spacing.xl },
  content: { alignSelf: "center", width: "100%", maxWidth: 430, gap: theme.v2.spacing.md },
  title: { fontFamily: theme.v2.fonts.semibold, fontSize: 25, color: theme.v2.appColors.ink },
  field: { gap: theme.v2.spacing.xs },
  label: { fontFamily: theme.v2.fonts.medium, fontSize: 13, color: theme.v2.appColors.ink },
  hint: { fontFamily: theme.v2.fonts.body, fontSize: 14, lineHeight: 20, color: theme.v2.appColors.muted },
  error: { fontFamily: theme.v2.fonts.medium, fontSize: 13, lineHeight: 18, color: theme.v2.colors.danger },
}));
