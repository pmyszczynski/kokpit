import { appendFile, lstat, mkdir, mkdtemp } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { prepareRuntimeConfig } from "./prepare-runtime-config.mjs";

// Migrations, imports and browser edits must never write the tracked fixture.
const runtime = resolve("e2e/.runtime");
await mkdir(runtime, { recursive: true });
if (!(await lstat(runtime)).isDirectory()) throw new Error("Expected an isolated runtime directory");
const config = process.env.KOKPIT_CONFIG_PATH;
await prepareRuntimeConfig({
  runtimeConfigPath: config,
  runtimeDirectoryPath: join(runtime, "auth"),
  sourcePath: resolve("e2e/fixtures/auth-settings.yaml"),
});
const root = join(runtime, "auth-backups");
await mkdir(root, { recursive: true, mode: 0o700 });
if (!(await lstat(root)).isDirectory()) throw new Error("Expected an isolated backup directory");
const folder = basename(await mkdtemp(join(root, "test-")));
await appendFile(config, "\nbackups:\n  enabled: true\n  directory: " + folder + "\n  keep: 3\n");
