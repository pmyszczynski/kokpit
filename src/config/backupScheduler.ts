import { backupSettings, getConfigSnapshotForWrite, getPublishedConfigSnapshot } from "./server";

export function runScheduledBackup() {
  const published = getPublishedConfigSnapshot();
  if (published.state !== "ready" || !published.config?.backups?.enabled) return;
  const { state, config, source } = getConfigSnapshotForWrite();
  if (state === "ready" && config?.backups?.enabled && source) {
    return backupSettings({ config, source }, "scheduled");
  }
}

const TIMER = Symbol.for("kokpit.settings.backupTimer");

export function startBackupScheduler() {
  const host = globalThis as typeof globalThis & { [TIMER]?: NodeJS.Timeout };
  if (host[TIMER]) return;
  let failed = false;
  function tick() {
    try {
      runScheduledBackup();
      failed = false;
    } catch {
      if (!failed) console.error("[kokpit] Scheduled settings backup failed. Check the backup mount and permissions.");
      failed = true;
    }
  }
  tick();
  host[TIMER] = setInterval(tick, 60_000).unref();
}
