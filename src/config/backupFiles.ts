import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BackupSchema, type KokpitConfig } from "./schema";

type Kind = "scheduled" | "manual" | "before-import";

function privateDirectory(dir: string) {
  try {
    mkdirSync(/* turbopackIgnore: true */ dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // Reject symlinks, including a symlink to another directory.
  const info = lstatSync(/* turbopackIgnore: true */ dir);
  // Never silently change access on an operator-provided mount.
  if (!info.isDirectory() || (info.mode & 0o077) !== 0) throw new Error("Invalid backup directory");
}

/** Caller owns the settings lock. Only complete files become visible as YAML. */
export function saveBackup(configPath: string, policy: KokpitConfig["backups"], source: string,
  kind: Kind, now = Date.now()): string | null {
  const options = BackupSchema.parse(policy ?? {});
  if (kind === "scheduled" && !options.enabled) return null;
  const root = process.env.KOKPIT_BACKUP_ROOT || path.join(path.dirname(configPath), ".kokpit-backups");
  const directory = path.join(root, options.directory);
  privateDirectory(root);
  privateDirectory(directory);

  const pattern = new RegExp("^kokpit-" + kind + "-([0-9]{13})-[a-f0-9-]{36}\\.yaml$");
  const prior = readdirSync(/* turbopackIgnore: true */ directory, { withFileTypes: true })
    .filter(file => file.isFile() && pattern.test(file.name))
    .map(file => file.name).sort().reverse();
  if (kind === "scheduled" && prior.length) {
    const last = Number(pattern.exec(prior[0])![1]);
    if (now - last < options.interval_hours * 3_600_000) return null;
  }

  const name = `kokpit-${kind}-${now}-${randomUUID()}.yaml`;
  const target = path.join(directory, name);
  const temp = target + ".partial";
  try {
    writeFileSync(/* turbopackIgnore: true */ temp, source, { flag: "wx", mode: 0o600, flush: true });
    linkSync(/* turbopackIgnore: true */ temp, target);
  } finally {
    try { unlinkSync(/* turbopackIgnore: true */ temp); } catch { /* never remove a complete file */ }
  }
  for (const old of prior.slice(options.keep - 1)) {
    try { unlinkSync(/* turbopackIgnore: true */ path.join(directory, old)); }
    catch { console.error("[kokpit] Could not rotate an old configuration backup."); }
  }
  return name;
}
