import { defineConfig, devices } from "@playwright/test";
import path from "path";

export default defineConfig({
  globalSetup: "./e2e/auth-global-setup.ts",
  testDir: "./e2e/tests",
  testMatch: "**/auth.spec.ts",
  timeout: 60_000,
  expect: { timeout: 60_000 },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3001" },
    },
  ],
  webServer: {
    command: "node e2e/prepare-auth-runtime.mjs && sh e2e/start-prod.sh",
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    env: {
      // Absolute paths so they survive the `cd` into the standalone dir.
      KOKPIT_DB_PATH: path.resolve("./e2e/fixtures/auth-test-users.db"),
      KOKPIT_CONFIG_PATH: path.resolve("./e2e/.runtime/auth/settings.yaml"),
      KOKPIT_BACKUP_ROOT: path.resolve("./e2e/.runtime/auth-backups"),
      PORT: "3001",
      KOKPIT_INSECURE_COOKIE: "true",
      KOKPIT_SESSION_SECRET: "test-secret-32-chars-minimum-length-xx",
    },
    url: "http://localhost:3001/api/health",
  },
});
