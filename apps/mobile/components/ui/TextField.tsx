import { useState } from "react";
import { TextInput, View, type TextInputProps } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { size } from "@/lib/theme-v2";

import { IconButton } from "./IconButton";
import { CloseIcon } from "./icons";

export interface TextFieldProps
  extends Pick<
    TextInputProps,
    | "placeholder"
    | "autoFocus"
    | "onSubmitEditing"
    | "returnKeyType"
    | "maxLength"
    | "editable"
    | "secureTextEntry"
    | "accessibilityLabel"
    | "testID"
    | "keyboardType"
    | "autoCapitalize"
    | "autoCorrect"
    | "autoComplete"
    | "textContentType"
  > {
  value: string;
  onChangeText: (value: string) => void;
  /** Shows a clear button while there is a value. */
  clearable?: boolean;
  /**
   * `filled` sits on the card colour with no border at rest. `outlined` sits on
   * the page colour inside a hairline border, as in account forms.
   */
  appearance?: "filled" | "outlined";
  /** Draws the border in the danger colour, whether or not the field is focused. */
  invalid?: boolean;
}

const CLEAR_ICON_SIZE = 18;
const CLEAR_SLOP = (size.tapTarget - CLEAR_ICON_SIZE) / 2;

/** Single-line text field. */
export function TextField({
  value,
  onChangeText,
  clearable = false,
  appearance = "filled",
  invalid = false,
  placeholder,
  editable,
  accessibilityLabel,
  testID,
  ...inputProps
}: TextFieldProps) {
  const { theme } = useUnistyles();
  const [focused, setFocused] = useState(false);
  const name = accessibilityLabel ?? placeholder;
  const showClear = clearable && editable !== false && value.length > 0;

  return (
    <View
      testID={testID ? `${testID}-container` : undefined}
      style={[
        styles.field,
        appearance === "outlined" && styles.outlined,
        focused && styles.fieldFocused,
        invalid && styles.fieldInvalid,
      ]}
    >
      <TextInput
        {...inputProps}
        testID={testID}
        accessibilityLabel={name}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.v2.colors.textTertiary}
        selectionColor={theme.v2.colors.success}
        cursorColor={theme.v2.colors.success}
        editable={editable}
        multiline={false}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={styles.input}
      />
      {showClear ? (
        <IconButton
          accessibilityLabel={name ? `Clear ${name}` : "Clear"}
          icon={CloseIcon}
          iconSize={CLEAR_ICON_SIZE}
          buttonSize={CLEAR_ICON_SIZE}
          hitSlop={CLEAR_SLOP}
          onPress={() => onChangeText("")}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  field: {
    height: theme.v2.size.field,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
    borderRadius: theme.v2.radius.field,
    // Always present, so focusing the field does not move its content.
    borderWidth: theme.v2.borderWidth.emphasis,
    borderColor: "transparent",
    paddingHorizontal: theme.v2.space[14],
    backgroundColor: theme.v2.colors.card,
  },
  // The outlined border thickens when focused or invalid, as in the Figma field.
  outlined: {
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderSubtle,
    paddingHorizontal: theme.v2.space[16],
    backgroundColor: theme.v2.colors.background,
  },
  fieldFocused: {
    borderWidth: theme.v2.borderWidth.emphasis,
    borderColor: theme.v2.colors.textDefault,
  },
  fieldInvalid: {
    borderWidth: theme.v2.borderWidth.emphasis,
    borderColor: theme.v2.colors.danger,
  },
  // A one-line input centres its own text; a line height would only offset it
  // and stretch the caret.
  input: {
    flex: 1,
    alignSelf: "stretch",
    fontFamily: theme.v2.text.headlineRegular.fontFamily,
    fontSize: theme.v2.text.headlineRegular.fontSize,
    color: theme.v2.colors.textDefault,
  },
}));
