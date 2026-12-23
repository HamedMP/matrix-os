import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button, Spacer, Text } from "@/components/ui";

export interface FileNoticeProps {
  message: string;
  detail?: string;
  /** Offered when trying again can help. */
  onRetry?: () => void;
  retrying?: boolean;
}

/** Says, in place of a file or a folder, why it is not there. */
export function FileNotice({ message, detail, onRetry, retrying = false }: FileNoticeProps) {
  return (
    <View testID="file-notice" style={styles.notice}>
      <View accessible accessibilityRole="alert">
        <Text size="body" align="center">{message}</Text>
        {detail ? (
          <>
            <Spacer size="sm" />
            <Text size="muted" tone="subtle" align="center">{detail}</Text>
          </>
        ) : null}
      </View>
      {onRetry ? (
        <>
          <Spacer size="lg" />
          <Button variant="outline" label="Try again" loading={retrying} onPress={onRetry} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.v2.space[24],
  },
}));
