import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

test("the running release matches both manifests and serves the dashboard", async ({ page }) => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  expect(lock.version).toBe(version);
  expect(lock.packages[""].version).toBe(version);
  for (const [probe, status] of [["health", "ok"], ["ready", "ready"]]) {
    const response = await page.goto("/api/" + probe);
    expect(response?.status()).toBe(200);
    expect(await response?.json()).toMatchObject({ version, status });
  }
  await page.goto("/");
  await expect(page.getByRole("navigation").first()).toBeVisible();
});
