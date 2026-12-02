import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

export interface AvailableUpdateInfo {
  version: string;
  notes: string;
  install: () => Promise<void>;
}

/**
 * Checks GitHub Releases (latest.json) via Tauri v2 Updater plugin.
 * Returns null gracefully when offline, unconfigured, or already on latest version.
 */
export async function checkForAppUpdate(): Promise<AvailableUpdateInfo | null> {
  try {
    const update = await check();
    if (!update) return null;
    return {
      version: update.version,
      notes: update.body ?? "Yeni özellikler ve iyileştirmeler",
      install: async () => {
        await update.downloadAndInstall();
        await relaunch();
      },
    };
  } catch {
    return null;
  }
}
