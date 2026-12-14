import { useRouter } from "expo-router";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MEmptyState } from "@/components/m/EmptyState";
import { MNavBar } from "@/components/m/NavBar";

export interface ComingSoonTabProps {
  title: string;
  description: string;
  fallbackLabel: string;
  fallbackHref: string;
}

/** A Studio tab whose layer has not landed yet: says so and links to today's screen. */
export function ComingSoonTab({ title, description, fallbackLabel, fallbackHref }: ComingSoonTabProps) {
  const router = useRouter();
  return (
    <View style={styles.screen}>
      <MNavBar title={title} />
      <MEmptyState
        testID={`coming-soon-${title.toLowerCase()}`}
        title={`${title} on your phone is on the way`}
        description={description}
        actionLabel={fallbackLabel}
        onAction={() => router.push(fallbackHref as never)}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
}));
