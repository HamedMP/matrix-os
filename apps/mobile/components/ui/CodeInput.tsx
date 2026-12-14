import { useRef, useState } from "react";
import { Pressable, Text, TextInput, View, type TextInputInstance } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export const CODE_LENGTH = 6;

export interface CodeInputProps {
  value: string;
  onChangeText: (code: string) => void;
  /** Called once with the code when its last digit arrives. */
  onComplete?: (code: string) => void;
  /** Draws every box's border in the danger colour, for a code that was wrong. */
  invalid?: boolean;
  editable?: boolean;
  autoFocus?: boolean;
  testID?: string;
}

/** Keeps the digits of what was typed or pasted, at most six. */
function digitsOf(text: string): string {
  return text.replace(/\D/g, "").slice(0, CODE_LENGTH);
}

/**
 * A six-digit verification code. One input sits over the boxes and takes every
 * key, paste and one-time-code autofill, so the boxes only draw what it holds.
 */
export function CodeInput({
  value,
  onChangeText,
  onComplete,
  invalid = false,
  editable,
  autoFocus,
  testID,
}: CodeInputProps) {
  const inputRef = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(false);
  const digits = digitsOf(value);
  // The box the next digit goes in; the last box once the code is complete.
  const activeIndex = Math.min(digits.length, CODE_LENGTH - 1);
  const showCaret = focused && !invalid && digits.length < CODE_LENGTH;

  const handleChange = (text: string) => {
    const next = digitsOf(text);
    onChangeText(next);
    if (next.length === CODE_LENGTH && digits.length < CODE_LENGTH) onComplete?.(next);
  };

  return (
    <Pressable
      accessible={false}
      onPress={() => inputRef.current?.focus()}
      style={styles.container}
    >
      <View
        testID={testID ? `${testID}-boxes` : undefined}
        style={styles.boxes}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {Array.from({ length: CODE_LENGTH }, (_, index) => {
          const digit = digits[index];
          const active = focused && index === activeIndex;
          return (
            <View
              key={index}
              testID={testID ? `${testID}-box-${index}` : undefined}
              style={[styles.box, active && styles.boxActive, invalid && styles.boxInvalid]}
            >
              {digit ? (
                <Text testID={testID ? `${testID}-digit-${index}` : undefined} style={styles.digit}>
                  {digit}
                </Text>
              ) : active && showCaret ? (
                <View testID={testID ? `${testID}-caret` : undefined} style={styles.caret} />
              ) : null}
            </View>
          );
        })}
      </View>
      <TextInput
        ref={inputRef}
        testID={testID}
        accessibilityLabel="Verification code"
        value={digits}
        onChangeText={handleChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        maxLength={CODE_LENGTH}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        autoFocus={autoFocus}
        editable={editable}
        caretHidden
        contextMenuHidden={false}
        style={styles.input}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    alignSelf: "stretch",
  },
  boxes: {
    flexDirection: "row",
    gap: theme.v2.space[10],
  },
  box: {
    flex: 1,
    height: 56,
    borderRadius: theme.v2.radius.card,
    backgroundColor: theme.v2.colors.background,
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  boxActive: {
    borderWidth: theme.v2.borderWidth.emphasis,
    borderColor: theme.v2.colors.textDefault,
  },
  boxInvalid: {
    borderWidth: theme.v2.borderWidth.emphasis,
    borderColor: theme.v2.colors.danger,
  },
  digit: {
    fontFamily: theme.v2.fonts.medium,
    fontSize: 22,
    lineHeight: 28,
    color: theme.v2.colors.textDefault,
  },
  caret: {
    width: 2,
    height: 24,
    borderRadius: 1,
    backgroundColor: theme.v2.colors.textDefault,
  },
  // Covers the boxes so a tap anywhere focuses it, but draws nothing: the boxes
  // show what it holds. Opacity 0, not a hidden view, so autofill still reaches it.
  input: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    opacity: 0,
    color: "transparent",
  },
}));
