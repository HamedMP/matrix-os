import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Icon } from "@/components/ui/Icon";
import { ExternalLinkIcon } from "@/components/ui/icons";
import { appleCancelPlace, type AppleBilling } from "@/lib/app-store/billing";
import { openAppStoreSubscriptions } from "@/lib/app-store/manage";
import { isAppStoreRuntime } from "@/lib/app-store/storekit";

/**
 * 7.7 (guideline 5.1.1(v)): deleting the account does not cancel an App
 * Store subscription, and Matrix cannot cancel it for the owner. Deletion
 * goes ahead either way. Apple's subscription sheet opens on iOS only; on
 * Android the notice says where to cancel.
 */
export function AppleSubscriptionNotice({ billing }: { billing: AppleBilling }) {
  const { title, body } = noticeCopy(billing);
  return (
    <View testID="apple-subscription-notice" style={styles.notice}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.body}>{body}</Text>
      {isAppStoreRuntime() ? <ManageSubscriptionLink /> : null}
    </View>
  );
}

function ManageSubscriptionLink() {
  const { theme } = useUnistyles();
  return (
    <Pressable
        accessibilityRole="button"
        accessibilityLabel="Manage subscription"
        hitSlop={8}
        onPress={() => void openAppStoreSubscriptions()}
        style={({ pressed }) => [styles.link, pressed && styles.pressed]}
      >
        <Text style={styles.linkText}>Manage subscription</Text>
        <Icon icon={ExternalLinkIcon} size={14} color={theme.v2.colors.textDefault} />
    </Pressable>
  );
}

function noticeCopy(billing: AppleBilling): { title: string; body: string } {
  if (billing.kind === "unknown") {
    return {
      title: "If you subscribed through the App Store",
      body: `Apple keeps billing until you cancel it ${isAppStoreRuntime() ? "there" : appleCancelPlace()}. Deleting your account doesn’t cancel it.`,
    };
  }
  if (billing.endsOn) {
    return {
      title: `Your ${billing.planLabel} plan ends on ${billing.endsOn}`,
      body: "Its renewal is off, so Apple won’t charge you again.",
    };
  }
  return {
    title: `Your ${billing.planLabel} subscription is billed by Apple`,
    body: `Deleting your account doesn’t cancel it. Cancel it ${appleCancelPlace()} so Apple stops charging you.`,
  };
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    gap: theme.v2.space[6],
    padding: theme.v2.space[14],
    borderRadius: theme.v2.radius.card,
    backgroundColor: theme.v2.colors.card,
  },
  title: {
    ...theme.v2.text.bodySemiBold,
    color: theme.v2.colors.textDefault,
  },
  body: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
  link: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: theme.v2.space[4],
    paddingTop: theme.v2.space[4],
  },
  linkText: {
    ...theme.v2.text.captionMedium,
    color: theme.v2.colors.textDefault,
  },
  pressed: {
    opacity: 0.6,
  },
}));
