import { Capacitor } from '@capacitor/core';
import { AppUpdate, AppUpdateAvailability } from '@capawesome/capacitor-app-update';

export async function checkForcedAppUpdate() {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') {
    return { updateRequired: false };
  }

  try {
    const info = await AppUpdate.getAppUpdateInfo();
    if (info?.updateAvailability === AppUpdateAvailability.UPDATE_AVAILABLE) {
      if (info.immediateUpdateAllowed) {
        try {
          await AppUpdate.performImmediateUpdate();
        } catch (err) {
          console.warn('[AppUpdate] Immediate update canceled or failed:', err?.message || err);
        }
      }
      return {
        updateRequired: true,
        availableVersionCode: info.availableVersionCode || null,
        immediateUpdateAllowed: Boolean(info.immediateUpdateAllowed),
      };
    }
  } catch (err) {
    console.warn('[AppUpdate] Failed to check for updates:', err?.message || err);
  }

  return { updateRequired: false };
}

export async function triggerPlayStoreUpdate() {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
  try {
    const info = await AppUpdate.getAppUpdateInfo();
    if (info?.updateAvailability === AppUpdateAvailability.UPDATE_AVAILABLE && info.immediateUpdateAllowed) {
      await AppUpdate.performImmediateUpdate();
      return;
    }
  } catch {
    // Fallback to Play Store listing below
  }
  try {
    await AppUpdate.openAppStore();
  } catch (err) {
    console.warn('[AppUpdate] Could not open Play Store:', err?.message || err);
  }
}
