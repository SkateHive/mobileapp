// Local "your post is live" notification, iOS only (Android is unchanged).
import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { t } from "~/lib/i18n";

/** Asked when the user posts a video, the moment the notification is useful. iOS prompts only once. */
export async function askPostNotificationPermission(): Promise<void> {
  if (Platform.OS !== "ios") return;
  try {
    await Notifications.requestPermissionsAsync();
  } catch {
    // never block the post on this
  }
}

export function notifyPublished(): void {
  if (Platform.OS !== "ios") return;
  Notifications.scheduleNotificationAsync({
    content: { title: t("upload.notification.published_title"), body: t("upload.notification.published_body") },
    trigger: null,
  }).catch(() => {}); // permission denied: nothing to show
}
