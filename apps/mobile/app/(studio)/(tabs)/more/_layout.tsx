import { Stack } from "expo-router";
import { useUnistyles } from "react-native-unistyles";

/** The More tab's own stack: More, then Settings and its pages (M12.1–M12.7). Re-pressing More pops to its first screen. */
export default function MoreStackLayout() {
  const { theme } = useUnistyles();
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.v2.colors.background } }} />;
}
