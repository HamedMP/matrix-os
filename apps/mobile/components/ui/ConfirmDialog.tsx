import { useEffect, useRef } from "react";
import {
  KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View,
  type ScrollViewInstance, type TextInputInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { warningHaptic } from "@/lib/haptics";

import { DISABLED_OPACITY } from "./pressable-state";
import { PressableScale } from "./PressableScale";
import { Spacer } from "./Spacer";

// Android opens no keyboard for a field focused before the dialog's own window
// takes input, which it does up to about 50 ms after it is shown.
const ANDROID_FOCUS_DELAY_MS = 100;

export interface ConfirmDialogField {
  accessibilityLabel: string;
  value: string;
  onChangeText: (value: string) => void;
  maxLength?: number;
  /** A name in ordinary words, which the keyboard may capitalize and correct. */
  prose?: boolean;
  /** How much of the value is selected as the dialog opens, such as a name without its extension. All of it when left out. */
  selectTo?: number;
}

export interface ConfirmDialogProps {
  visible: boolean;
  title: string;
  /** What the action will do, in the person's terms. */
  message: string;
  confirmLabel: string;
  confirmAccessibilityLabel?: string;
  /** Names the area around the dialog, which cancels like Cancel does. */
  dismissAccessibilityLabel: string;
  /** For an action that removes something: a red action button, and the warning haptic as the dialog opens. */
  destructive?: boolean;
  /** While the action runs: both buttons wait, and so does the area around the dialog. */
  busy?: boolean;
  error?: string | null;
  /** A text field above the buttons, such as a new name. Return on the keyboard confirms. */
  field?: ConfirmDialogField;
  onCancel: () => void;
  onConfirm: () => void;
}

/** The app's one confirmation dialog: a card over the screen with Cancel and the action. */
export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  confirmAccessibilityLabel,
  dismissAccessibilityLabel,
  destructive = false,
  busy = false,
  error = null,
  field,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const input = useRef<TextInputInstance>(null);
  const content = useRef<ScrollViewInstance>(null);
  // Large text can be taller than the screen. The field and its error come last.
  const showField = () => content.current?.scrollToEnd({ animated: false });
  const focusSoon = () => {
    setTimeout(() => input.current?.focus(), ANDROID_FOCUS_DELAY_MS);
  };
  const cancel = () => {
    if (!busy) onCancel();
  };

  useEffect(() => {
    if (visible && destructive) warningHaptic();
  }, [visible, destructive]);

  return (
    <Modal
      transparent
      animationType="fade"
      visible={visible}
      onRequestClose={cancel}
      onShow={Platform.OS === "android" ? focusSoon : undefined}
    >
      <KeyboardAvoidingView behavior="padding" style={styles.overlay}>
        <Pressable accessibilityLabel={dismissAccessibilityLabel} onPress={cancel} style={styles.backdrop} />
        <View pointerEvents="box-none" style={[styles.space, { paddingVertical: insets.top }]}>
          <View accessibilityViewIsModal style={styles.card}>
            <ScrollView
              ref={content}
              alwaysBounceVertical={false}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={field ? showField : undefined}
              onLayout={field ? showField : undefined}
              style={styles.content}
            >
              <Spacer size="xl" />
              <Text accessibilityRole="header" style={styles.title}>{title}</Text>
              <Spacer size="sm" />
              <Text style={styles.message}>{message}</Text>
              {field ? (
                <>
                  <Spacer size="lg" />
                  <TextInput
                    ref={input}
                    accessibilityLabel={field.accessibilityLabel}
                    autoCapitalize={field.prose ? "sentences" : "none"}
                    autoCorrect={field.prose === true}
                    spellCheck={field.prose === true}
                    autoFocus={Platform.OS !== "android"}
                    editable={!busy}
                    maxLength={field.maxLength}
                    onChangeText={field.onChangeText}
                    onSubmitEditing={onConfirm}
                    returnKeyType="done"
                    selectTextOnFocus={field.selectTo === undefined}
                    onFocus={() => {
                      if (field.selectTo !== undefined) input.current?.setSelection(0, field.selectTo);
                    }}
                    value={field.value}
                    placeholderTextColor={theme.v2.colors.textTertiary}
                    style={styles.input}
                  />
                </>
              ) : null}
              {error ? (
                <>
                  <Spacer size="sm" />
                  <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
                </>
              ) : null}
            </ScrollView>
            <Spacer size="xl" />
            <View style={styles.buttons}>
              <DialogButton label="Cancel" disabled={busy} onPress={onCancel} />
              <DialogButton
                label={confirmLabel}
                accessibilityLabel={confirmAccessibilityLabel}
                destructive={destructive}
                disabled={busy}
                onPress={onConfirm}
              />
            </View>
            <Spacer size="xl" />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function DialogButton({
  label,
  accessibilityLabel,
  destructive = false,
  disabled,
  onPress,
}: {
  label: string;
  accessibilityLabel?: string;
  destructive?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, destructive ? styles.buttonDestructive : styles.buttonNeutral, disabled && styles.disabled]}
    >
      <Text style={[styles.buttonText, destructive && styles.buttonTextDestructive]}>{label}</Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create((theme) => ({
  overlay: {
    flex: 1,
  },
  space: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: theme.v2.space[24],
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: theme.v2.colors.scrim,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    maxHeight: "100%",
    alignSelf: "center",
    paddingHorizontal: theme.v2.space[20],
    backgroundColor: theme.v2.colors.background,
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderSubtle,
    borderRadius: theme.v2.radius.container,
    boxShadow: theme.v2.designShadows.lg,
  },
  content: {
    flexGrow: 0,
    flexShrink: 1,
  },
  title: {
    fontFamily: theme.v2.fonts.semibold,
    fontSize: 19,
    color: theme.v2.colors.textDefault,
  },
  message: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
  },
  input: {
    minHeight: 48,
    paddingVertical: theme.v2.space[4],
    paddingHorizontal: theme.v2.space[14],
    fontFamily: theme.v2.fonts.body,
    fontSize: 15,
    color: theme.v2.colors.textDefault,
    backgroundColor: theme.v2.colors.card,
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderSubtle,
    borderRadius: theme.v2.radius.card,
  },
  error: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.danger,
  },
  buttons: {
    flexDirection: "row",
    // Large text puts the buttons under each other instead of off the card.
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.v2.space[8],
  },
  button: {
    minWidth: 88,
    minHeight: theme.v2.size.control,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.v2.space[16],
    borderWidth: theme.v2.borderWidth.hairline,
    borderRadius: theme.v2.radius.card,
  },
  buttonNeutral: {
    backgroundColor: theme.v2.colors.controlOutline,
    borderColor: theme.v2.colors.controlOutlineBorder,
  },
  buttonDestructive: {
    backgroundColor: theme.v2.palette.coral[700],
    borderColor: theme.v2.palette.coral[700],
  },
  buttonText: {
    ...theme.v2.text.labelMedium,
    color: theme.v2.colors.onControl,
  },
  buttonTextDestructive: {
    color: theme.v2.palette.neutral[50],
  },
  disabled: {
    opacity: DISABLED_OPACITY,
  },
}));
