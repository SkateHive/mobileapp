// Local "your post is live" notification, iOS only (Android is unchanged).
import { t } from "~/lib/i18n";
import { notify, requestNotificationPermission } from "~/modules/background-upload";

/** Asked when the user posts a video, the moment the notification is useful. iOS prompts only once. */
export async function askPostNotificationPermission(): Promise<void> {
  // The module is a no-op off iOS and below iOS 26 (no prompt there).
  try {
    await requestNotificationPermission();
  } catch {
    // never block the post on this
  }
}

/** No-op off iOS and below iOS 26; iOS drops it if permission was denied. */
export function notifyPublished(): void {
  notify(t("upload.notification.published_title"), t("upload.notification.published_body"));
}
