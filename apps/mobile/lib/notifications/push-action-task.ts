import { Platform } from "react-native";
import * as Notifications from "expo-notifications";

import { MOBILE_ACTION_TASK_NAME, answerPushAction, isActionResponse } from "./mobile-actions";
import { loadNotificationTaskManager } from "./native-state";

// Approve and Deny do not open the app (spec 2794 MB-I7). With the app closed
// there is no mounted listener, so this task, defined at the entry point,
// answers them. Open in Matrix and default taps stay with the foreground code.
const taskManager = Platform.OS === "web" ? null : loadNotificationTaskManager();

taskManager?.defineTask<Notifications.NotificationTaskPayload>(MOBILE_ACTION_TASK_NAME, async ({ data, error }) => {
  const result = Notifications.BackgroundNotificationTaskResult;
  if (error) return result.Failed;
  if (!isActionResponse(data)) return result.NoData;
  try {
    return (await answerPushAction(data)) === "submitted" ? result.NewData : result.NoData;
  } catch (failure: unknown) {
    console.warn("[mobile] background push action failed", failure instanceof Error ? failure.name : "UnknownError");
    return result.Failed;
  }
});
