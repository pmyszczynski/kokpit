import { test, expect } from "@playwright/test";

test("public dashboards never expose backup controls or raw credentials", async ({ page, request }) => {
  await page.goto("/settings");
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Backups" })).toHaveCount(0);
  const status = await request.get("/api/settings/backup", { headers: { "X-Kokpit-Request": "1" } });
  expect(status.status()).toBe(403);
  const response = await request.post("/api/settings/backup", {
    headers: { "X-Kokpit-Request": "1" }, data: { action: "export", password: "" },
  });
  expect(response.status()).toBe(403);
  expect(response.headers()["cache-control"]).toContain("no-store");
});
