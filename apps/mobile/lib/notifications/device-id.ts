import AsyncStorage from "@react-native-async-storage/async-storage";
import { getRandomValues } from "expo-crypto";
import { NotificationDeviceIdSchema } from "@matrix-os/contracts/notifications";

import { mobileHostedStorageKey } from "@/lib/hosted-origin";

const STORAGE_KEY = mobileHostedStorageKey("matrix_os_notification_device_id");
let pendingDeviceId: Promise<string> | undefined;

async function loadDeviceId(): Promise<string> {
  const stored = NotificationDeviceIdSchema.safeParse(await AsyncStorage.getItem(STORAGE_KEY));
  if (stored.success) return stored.data;
  const bytes = getRandomValues(new Uint8Array(16));
  const deviceId = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  await AsyncStorage.setItem(STORAGE_KEY, deviceId);
  return deviceId;
}

/** One identifier per install, shared by every computer and foreground visit. */
export function getNotificationDeviceId(): Promise<string> {
  pendingDeviceId ??= loadDeviceId().catch((error: unknown) => {
    pendingDeviceId = undefined;
    throw error;
  });
  return pendingDeviceId;
}
