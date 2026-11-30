import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { nativeBuildTargetMatches } from "@/lib/native-callback-target";
import { applyBackgroundDismiss, DISMISS_TASK_NAME, loadNotificationTaskManager } from "./native-state";
import { parseNotificationDismiss } from "./wire";

const taskManager = Platform.OS === "web" ? null : loadNotificationTaskManager();

taskManager?.defineTask<Notifications.NotificationTaskPayload>(DISMISS_TASK_NAME, async ({ data, error }) => {
  const result = Notifications.BackgroundNotificationTaskResult;
  if (error) return result.Failed;
  if (!nativeBuildTargetMatches()) return result.NoData;
  const dismiss = parseNotificationDismiss(data);
  if (!dismiss) return result.NoData;
  try {
    // A delayed push can carry a count older than the current app icon.
    // Only the authenticated foreground snapshot updates the badge in JS.
    const applied = await applyBackgroundDismiss(dismiss.handle, dismiss.notificationIds);
    if (applied.failed) return result.Failed;
    return applied.dismissed > 0 ? result.NewData : result.NoData;
  } catch (failure: unknown) {
    console.warn("[mobile] Background notification unavailable", failure instanceof Error ? failure.name : "UnknownError");
    return result.Failed;
  }
});
