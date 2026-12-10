// Local "your post is live" notification, iOS only (Android is unchanged).
import { Platform } from "react-native";
import { t } from "~/lib/i18n";
import { notify, requestNotificationPermission } from "~/modules/background-upload";

/** Asked when the user posts a video, the moment the notification is useful. iOS prompts only once. */
export async function askPostNotificationPermission(): Promise<void> {
  // Below iOS 26 the upload stops in the background, so the notification never
  // fires there; asking would spend the one prompt iOS allows.
  if (Platform.OS !== "ios" || parseInt(String(Platform.Version), 10) < 26) return;
  try {
    await requestNotificationPermission();
  } catch {
    // never block the post on this
  }
}

/** No-op off iOS (the module is iOS only); iOS drops it if permission was denied. */
export function notifyPublished(): void {
  notify(t("upload.notification.published_title"), t("upload.notification.published_body"));
}
