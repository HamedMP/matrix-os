import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/Button";
import { CODE_LENGTH, CodeInput } from "@/components/ui/CodeInput";
import type { CodeError } from "@/lib/use-email-sign-in";

import { AuthFormScreen } from "./AuthFormScreen";

export interface CodeStepViewProps {
  /** Where the code went, as Clerk shows it. */
  sentTo: string;
  code: string;
  onCodeChange: (value: string) => void;
  error: CodeError | null;
  verifying: boolean;
  sending: boolean;
  /** Seconds until a new code can be asked for. */
  resendIn: number;
  onVerify: (code?: string) => void;
  onResend: () => void;
  onUseDifferentEmail: () => void;
  onBack: () => void;
  /** "Check your email" unless told otherwise. */
  title?: string;
  /** The primary action's label: "Verify and sign in" unless told otherwise. */
  verifyLabel?: string;
  testID?: string;
}

type CodeActionsProps = Pick<
  CodeStepViewProps,
  "code" | "verifying" | "sending" | "resendIn" | "onVerify" | "onResend" | "onUseDifferentEmail"
> & { kind: CodeError["kind"] | null; verifyLabel: string };

/** The buttons under the code, which change with what went wrong. */
function CodeActions({
  kind,
  code,
  verifying,
  sending,
  resendIn,
  onVerify,
  onResend,
  onUseDifferentEmail,
  verifyLabel,
}: CodeActionsProps) {
  // An expired code needs a new one; a lockout waits. Neither can be resent here.
  const verifyText = verifying ? "Verifying…" : verifyLabel;
  const primary =
    kind === "expired" ? (
      <Button label="Send a new code" size="large" fullWidth loading={sending} onPress={onResend} />
    ) : (
      <Button
        label={verifyText}
        size="large"
        fullWidth
        disabled={kind === "locked" || sending || code.length < CODE_LENGTH}
        onPress={verifying ? undefined : () => onVerify()}
      />
    );
  const canResend = kind !== "expired" && kind !== "locked";

  return (
    <View style={styles.stack}>
      {primary}
      {canResend ? (
        <Button
          label={resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}
          variant="secondary"
          size="large"
          fullWidth
          loading={sending}
          disabled={resendIn > 0 || verifying}
          onPress={onResend}
        />
      ) : null}
      <Button
        label="Use a different email"
        variant="text"
        size="large"
        fullWidth
        disabled={verifying || sending}
        onPress={onUseDifferentEmail}
      />
    </View>
  );
}

/**
 * 1.4: the six-digit code. A wrong code can be retyped (4.2), an expired one
 * needs a new code (4.3), and a lockout waits (4.4).
 */
export function CodeStepView({
  sentTo,
  code,
  onCodeChange,
  error,
  verifying,
  sending,
  resendIn,
  onVerify,
  onResend,
  onUseDifferentEmail,
  onBack,
  title = "Check your email",
  verifyLabel = "Verify and sign in",
  testID = "sign-in-code",
}: CodeStepViewProps) {
  const kind = error?.kind ?? null;
  const settled = kind === "expired" || kind === "locked";

  return (
    <AuthFormScreen
      testID={testID}
      title={title}
      subtitle={`We sent a ${CODE_LENGTH}-digit code to ${sentTo}.`}
      onBack={onBack}
    >
      <View style={styles.code}>
        <CodeInput
          testID={`${testID}-input`}
          value={code}
          onChangeText={onCodeChange}
          onComplete={(complete) => {
            if (!settled) onVerify(complete);
          }}
          invalid={kind !== null}
          editable={!verifying && !sending && kind !== "locked"}
          autoFocus
        />
        {error ? (
          <Text accessibilityLiveRegion="polite" style={styles.error}>
            {error.message}
          </Text>
        ) : null}
      </View>
      <CodeActions
        kind={kind}
        code={code}
        verifying={verifying}
        sending={sending}
        resendIn={resendIn}
        onVerify={onVerify}
        onResend={onResend}
        onUseDifferentEmail={onUseDifferentEmail}
        verifyLabel={verifyLabel}
      />
    </AuthFormScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  code: {
    gap: theme.v2.space[8],
  },
  error: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.danger,
  },
  stack: {
    gap: theme.v2.space[12],
  },
}));
