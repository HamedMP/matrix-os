import { creditOutView, type CreditOutAction, type CreditOutCode } from "@matrix-os/contracts/mobile";
import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { AlertIcon, Button, Icon } from "@/components/ui";

const ICON_SIZE = 18;

export interface CreditNoticeProps {
  code: CreditOutCode;
  /** The person's own ready accounts, as `creditOutAccounts` lists them. */
  accounts: readonly { id: string; label: string }[];
  onAction: (action: CreditOutAction) => void;
}

/** M5.10 `3223:7086`: Matrix AI refused the turn for credit. The message is kept; the ways forward are explicit. */
export function CreditNotice({ code, accounts, onAction }: CreditNoticeProps) {
  const { theme } = useUnistyles();
  const view = creditOutView(code, accounts);
  return (
    <View testID="credit-notice" style={styles.card}>
      <View style={styles.head}>
        <Icon icon={AlertIcon} size={ICON_SIZE} color={theme.v2.colors.textDefault} />
        <Text accessibilityRole="header" style={styles.title}>{view.title}</Text>
      </View>
      <Text style={styles.body}>{view.body}</Text>
      <View style={styles.actions}>
        {view.actions.map((action, index) => (
          <Button
            key={action.id}
            variant={index === 0 ? "filled" : "secondary"}
            label={action.label}
            onPress={() => onAction(action)}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    alignSelf: "stretch",
    gap: theme.v2.space[6],
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderSubtle,
    borderRadius: theme.v2.radius.field,
    paddingHorizontal: theme.v2.space[14],
    paddingVertical: theme.v2.space[12],
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
  },
  title: {
    ...theme.v2.text.labelMedium,
    color: theme.v2.colors.textDefault,
  },
  body: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
  actions: {
    gap: theme.v2.space[8],
    paddingTop: theme.v2.space[6],
  },
}));
