import { cloneElement, useState } from "react";
import { Alert, View, type AlertButton } from "react-native";

import { DropdownItems } from "@/components/ui/DropdownItems";

import { chatMenuActionKey, menuAccessibilityProps, type ChatMenuTriggerProps } from "./chat-menu-actions";

// Android's alert holds three buttons at most. With fewer actions there is
// room for Cancel; a tap outside or Back closes it either way.
const ALERT_BUTTON_LIMIT = 3;

/**
 * Android's chat menu, opened by a long press: an alert for the few actions it
 * has room for, a dropdown under the row for more. iOS draws a native context
 * menu instead.
 */
export function ChatMenuTrigger(props: ChatMenuTriggerProps) {
  return props.actions.length > ALERT_BUTTON_LIMIT ? <DropdownTrigger {...props} /> : <AlertTrigger {...props} />;
}

function AlertTrigger({ title, actions, onOpen, children }: ChatMenuTriggerProps) {
  return cloneElement(children, {
    ...menuAccessibilityProps(actions),
    onLongPress: () => {
      onOpen();
      const buttons: AlertButton[] = actions.map((action) => ({
        text: action.label,
        style: action.id === "item" && action.destructive ? "destructive" : undefined,
        onPress: action.onSelect,
      }));
      if (buttons.length < ALERT_BUTTON_LIMIT) buttons.push({ text: "Cancel", style: "cancel" });
      Alert.alert(title, undefined, buttons, { cancelable: true });
    },
  });
}

function DropdownTrigger({ actions, note, onOpen, children }: ChatMenuTriggerProps) {
  const [open, setOpen] = useState(false);
  // A row that was never long-pressed hosts no menu: a list has many rows.
  const [hosted, setHosted] = useState(false);
  const items = actions.map((action) => ({
    key: chatMenuActionKey(action),
    label: action.label,
    ...(action.id === "item" ? { destructive: action.destructive, disabled: action.disabled } : {}),
    onSelect: action.onSelect,
  }));

  return (
    <View>
      {hosted ? <DropdownItems open={open} onClose={() => setOpen(false)} items={items} note={note} /> : null}
      {cloneElement(children, {
        ...menuAccessibilityProps(actions),
        onLongPress: () => {
          onOpen();
          setHosted(true);
          setOpen(true);
        },
      })}
    </View>
  );
}
