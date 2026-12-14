import type { ComponentProps } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { TextField } from "@/components/ui/TextField";

type FieldProps = Omit<ComponentProps<typeof TextField>, "appearance" | "invalid" | "accessibilityLabel" | "testID">;

export interface AuthFieldProps extends FieldProps {
  label: string;
  /** Guidance under the field, replaced by the error when there is one. */
  hint?: string;
  error?: string | null;
  /** A link at the end of the error, such as "Sign in instead". */
  errorAction?: { label: string; onPress: () => void };
  testID?: string;
}

/** An outlined field with its label above it and its hint or error below. */
export function AuthField({ label, hint, error, errorAction, testID, ...fieldProps }: AuthFieldProps) {
  const invalid = Boolean(error);

  return (
    <View testID={testID ? `${testID}-field` : undefined} style={styles.group}>
      <Text style={styles.label}>{label}</Text>
      <TextField {...fieldProps} testID={testID} appearance="outlined" invalid={invalid} accessibilityLabel={label} />
      {error ? (
        <Text accessibilityLiveRegion="polite" style={styles.error}>
          {error}
          {errorAction ? (
            <>
              {" "}
              <Text accessibilityRole="link" onPress={errorAction.onPress} style={styles.errorAction}>
                {errorAction.label}
              </Text>
            </>
          ) : null}
        </Text>
      ) : hint ? (
        <Text style={styles.hint}>{hint}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  group: {
    gap: theme.v2.space[6],
  },
  label: {
    ...theme.v2.text.captionMedium,
    color: theme.v2.colors.textSubtle,
  },
  hint: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
  error: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.danger,
  },
  errorAction: {
    ...theme.v2.text.captionMedium,
    color: theme.v2.colors.textDefault,
  },
}));
