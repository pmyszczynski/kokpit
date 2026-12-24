import { scheduledInventory } from "./backupFiles";
import { BackupSchema, type KokpitConfig } from "./schema";
import { backupSettings, getConfigPath, getConfigSnapshotForWrite, getPublishedConfigSnapshot } from "./server";

const TIMER = Symbol.for("kokpit.settings.backupTimer");
const FAILURE = Symbol.for("kokpit.settings.backupFailure");
const host = globalThis as typeof globalThis & {
  [TIMER]?: NodeJS.Timeout;
  [FAILURE]?: { key: string; message: string };
};

function key(policy: KokpitConfig["backups"]) {
  return JSON.stringify([getConfigPath(), process.env.KOKPIT_BACKUP_ROOT, policy]);
}

// Filesystem exceptions can contain private paths. Only send fixed guidance.
function guidance(error: unknown) {
  if (error instanceof Error && error.message === "Invalid backup directory") {
    return "Use private directories (0700) for the backup root and subfolder. Files and symbolic links are not allowed.";
  }
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case "EDQUOT": case "ENOSPC": return "Backup storage is full. Free space or check the disk quota.";
    case "EPERM": case "EROFS": case "EACCES": return "Check directory ownership, write access and hard link support.";
    case "ENOTDIR": case "ENOENT": return "Check that the backup volume is mounted and its parent directory exists.";
    default: return "Check the settings file, backup volume and write permissions.";
  }
}

export function runScheduledBackup() {
  const published = getPublishedConfigSnapshot();
  if (published.state !== "ready" || !published.config?.backups?.enabled) {
    delete host[FAILURE];
    return;
  }
  const { state, config, source } = getConfigSnapshotForWrite();
  if (state !== "ready" || !config?.backups?.enabled || !source) return;
  try {
    const result = backupSettings({ config, source }, "scheduled");
    delete host[FAILURE];
    return result;
  } catch (error) {
    host[FAILURE] = { key: key(config.backups), message: guidance(error) };
    throw error;
  }
}

export function backupStatus(policy: KokpitConfig["backups"], now = Date.now()) {
  const options = BackupSchema.parse(policy ?? {});
  const failure = host[FAILURE];
  let error = options.enabled && failure?.key === key(options) ? failure.message : null;
  let last: number | null = null;
  try {
    const inventory = scheduledInventory(getConfigPath(), options);
    last = inventory.last;
    if (inventory.count > options.keep && !error) {
      error = "More copies than the retention limit remain. Rotation runs on the next backup. Check delete permissions if this persists.";
    }
  } catch (cause) {
    error = guidance(cause);
  }
  const next = options.enabled && last !== null ? last + options.interval_hours * 3_600_000 : null;
  return { last, next, due: options.enabled && (next === null || next <= now), error };
}

let failed = false;
export function checkSchedule() {
  try {
    runScheduledBackup();
    failed = false;
  } catch {
    if (!failed) console.error("[kokpit] Scheduled settings backup failed. Check the backup mount and permissions.");
    failed = true;
  }
}

export function startBackupScheduler() {
  if (host[TIMER]) return;
  checkSchedule();
  host[TIMER] = setInterval(checkSchedule, 60_000).unref();
}
