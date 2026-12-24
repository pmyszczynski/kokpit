// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { BackupSchema, KokpitConfigSchema } from "@/config/schema";
import { prepareImport } from "@/config/importSettings";
import { saveBackup } from "@/config/backupFiles";

const source = `# Original
schema_version: 2
old_extension: remove-on-restore
auth: { enabled: true, session_idle_timeout_hours: 2 }
backups: { enabled: true, directory: home, interval_hours: 1, keep: 2 }
appearance: { theme: light }
services: []
service_tiles: []
`;
const current = KokpitConfigSchema.parse(parse(source));
const incoming = `# From another instance
schema_version: 2
auth: { enabled: false }
backups: { enabled: true, directory: other }
appearance: { theme: oled }
services: []
service_tiles: []
`;

describe("backup policy and import validation", () => {
  it("defaults to opt-in daily snapshots", () => {
    expect(BackupSchema.parse({})).toEqual({ enabled: false, directory: "settings", keep: 14, interval_hours: 24 });
  });

  it.each([{ directory: "../public" }, { directory: "/etc" }, { directory: "." }, { directory: "a\\b" },
    { interval_hours: 0 }, { keep: 0 }, { keep: 366 }, { enabled: "yes" }, { typo: true }])("rejects %j", (policy) => {
    expect(BackupSchema.safeParse(policy).success).toBe(false);
  });

  it("keeps local login and scheduling settings while preserving imported comments", () => {
    const result = prepareImport(incoming, current);
    expect(result).toContain("# From another instance");
    expect(parse(result)).toMatchObject({ auth: current.auth, backups: current.backups, appearance: { theme: "oled" } });
    expect(parse(prepareImport(incoming, { ...current, backups: undefined }))).not.toHaveProperty("backups");
  });

  it.each(["", "broken: [private", "schema_version: 1", "schema_version: 3", "schema_version: 2\nservices: private",
    "schema_version: 2\na: &first text\nb: *first", "schema_version: 2\nschema_version: 2",
    "schema_version: 2\n---\nprivate", "schema_version: 2\n__proto__: private"])("rejects invalid YAML without echoing it", value => {
    expect(() => prepareImport(value, current)).toThrow(new Error(
      "Choose a valid, current schema-v2 settings.yaml (up to 2 MiB). Expand YAML aliases before import."
    ));
  });

  it("accepts deeply nested extension data supported by the loader", () => {
    const nested = "extension: " + "{ item: ".repeat(42) + "value" + " }".repeat(42);
    const uploaded = incoming + nested;
    expect(parse(prepareImport(uploaded, current)).extension).toEqual(parse(uploaded).extension);
  });

  it("counts the UTF-8 bytes before parsing", () => {
    expect(() => prepareImport(source + "#" + "ą".repeat(1024 * 1024), current)).toThrow(/2 MiB/);
  });
});

describe("backup storage and loader integration", () => {
  let root: string, file: string, folder: string;
  beforeEach(() => {
    vi.resetModules();
    root = mkdtempSync(join(tmpdir(), "kokpit-backups-"));
    file = join(root, "settings.yaml");
    folder = join(root, "copies", "home");
    vi.stubEnv("KOKPIT_CONFIG_PATH", file);
    vi.stubEnv("KOKPIT_BACKUP_ROOT", join(root, "copies"));
    writeFileSync(file, source);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("derives due times from complete scheduled files and ignores manual or partial copies", async () => {
    const { backupStatus } = await import("@/config/backupScheduler");
    const now = 1800000000000;
    expect(backupStatus(current.backups, now)).toEqual({ last: null, next: null, due: true, error: null });
    const name = saveBackup(file, current.backups, source, "scheduled", now)!;
    saveBackup(file, current.backups, source, "manual", now + 42);
    writeFileSync(join(folder, name.replace(String(now), String(now + 50)) + ".partial"), "unfinished");
    expect(backupStatus(current.backups, now + 3599999)).toEqual({ last: now, next: now + 3600000, due: false, error: null });
    expect(backupStatus(current.backups, now + 3600000).due).toBe(true);
    expect(backupStatus({ ...current.backups!, enabled: false }, now)).toEqual({ last: now, next: null, due: false, error: null });
  });

  it("reports a failed tick only for its own policy and clears it on a successful retry", async () => {
    const loader = await import("@/config/loader");
    const { backupStatus, runScheduledBackup } = await import("@/config/backupScheduler");
    loader.loadConfig();
    mkdirSync(join(root, "copies"), { mode: 0o700 });
    mkdirSync(folder, { mode: 0o700 });
    chmodSync(folder, 0o755);
    expect(() => runScheduledBackup()).toThrow("Invalid backup directory");
    chmodSync(folder, 0o700);
    expect(backupStatus(current.backups).error).toContain("0700");
    expect(backupStatus({ ...current.backups!, directory: "elsewhere" }).error).toBeNull();
    expect(runScheduledBackup()).toMatch(/^kokpit-scheduled-/);
    expect(backupStatus(current.backups)).toMatchObject({ error: null, due: false });
  });

  it("does nothing when disabled, respects elapsed intervals and rotates only its own files", () => {
    const now = 1800000000000;
    expect(saveBackup(file, undefined, source, "scheduled", now)).toBeNull();
    expect(readdirSync(root)).toEqual(["settings.yaml"]);
    const scheduled = (hour: number) => saveBackup(file, current.backups, source, "scheduled", now + hour * 3600000);
    const first = scheduled(0)!;
    expect(scheduled(0.5)).toBeNull();
    const manual = saveBackup(file, current.backups, source, "manual")!;
    expect(statSync(join(folder, manual)).mode & 0o777).toBe(0o600);
    writeFileSync(join(folder, "other.yaml"), "unrelated");
    const second = scheduled(1)!;
    const third = scheduled(2)!;
    expect(readdirSync(folder).sort()).toEqual([manual, second, third, "other.yaml"].sort());
    expect(readdirSync(folder)).not.toContain(first);
  });

  it("backs up the published bytes and restores the entire validated file, including clearing old keys", async () => {
    const loader = await import("@/config/loader");
    const { runScheduledBackup } = await import("@/config/backupScheduler");
    loader.loadConfig();
    const scheduled = runScheduledBackup()!;
    expect(readFileSync(join(folder, scheduled), "utf8")).toBe(source);
    expect(runScheduledBackup()).toBeNull();
    const previous = loader.importSettings({ config: current, source }, incoming);
    expect(readFileSync(join(folder, previous!), "utf8")).toBe(source);
    const installed = readFileSync(file, "utf8");
    expect(parse(installed)).not.toHaveProperty("old_extension");
    expect(loader.getConfig()).not.toHaveProperty("old_extension");
    expect(loader.getConfigSnapshotForWrite()).toMatchObject({ source: installed, state: "ready",
      config: { appearance: { theme: "oled" }, auth: current.auth, backups: current.backups } });
    loader.importSettings({ config: loader.getConfig(), source: installed }, source);
    expect(loader.getConfig().appearance.theme).toBe("light");
  });

  it("rejects pre-existing non-private storage without changing mount permissions", () => {
    const mount = join(root, "copies");
    mkdirSync(mount, { mode: 0o700 });
    mkdirSync(folder, { mode: 0o700 });
    for (const dir of [mount, folder]) {
      chmodSync(dir, 0o755);
      expect(() => saveBackup(file, current.backups, source, "manual")).toThrow("Invalid backup directory");
      expect(statSync(dir).mode & 0o777).toBe(0o755);
      expect(readdirSync(folder)).toEqual([]);
      chmodSync(dir, 0o700);
    }
  });

  it("rejects migrations, stale editors and an unusable rollback path without replacing the file", async () => {
    const loader = await import("@/config/loader");
    loader.loadConfig();
    const restore = () => loader.importSettings({ config: current, source }, incoming);
    expect(() => loader.importSettings({ config: current, source }, incoming + "layout: { columns: 4 }")).toThrow(/schema-v2/);
    mkdirSync(join(root, "copies"), { mode: 0o700 });
    symlinkSync(root, folder);
    expect(restore).toThrow(/Invalid backup directory/);
    expect(readFileSync(file, "utf8")).toBe(source);
    writeFileSync(file, source + "# external edit");
    expect(restore).toThrow(loader.ConfigRevisionMismatchError);
    expect(readFileSync(file, "utf8")).toBe(source + "# external edit");
  });
});
