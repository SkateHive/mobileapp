import { Platform } from "react-native";
import { requireNativeModule } from "expo-modules-core";

interface BackgroundUploadNativeModule {
  start(title: string, subtitle: string): void;
  setProgress(percent: number): void;
  finish(success: boolean): void;
}

// iOS only (same pattern as widget-bridge). The native side is a no-op below
// iOS 26, so callers never need to check the OS version.
let nativeModule: BackgroundUploadNativeModule | null = null;
if (Platform.OS === "ios") {
  try {
    nativeModule = requireNativeModule("BackgroundUpload");
  } catch {
    nativeModule = null;
  }
}

/** Asks iOS to keep the app running while the upload goes on (shows system progress UI). */
export function startBackgroundUpload(title: string, subtitle: string): void {
  nativeModule?.start(title, subtitle);
}

export function setBackgroundUploadProgress(percent: number): void {
  nativeModule?.setProgress(percent);
}

export function finishBackgroundUpload(success: boolean): void {
  nativeModule?.finish(success);
}
