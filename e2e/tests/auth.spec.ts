import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { once } from "node:events";
import Database from "better-sqlite3";
import path from "path";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { parse, stringify } from "yaml";
import { generateSync } from "otplib";
import { schemaV2Fixtures } from "../helpers/schema-v2";
import { DEFAULT_MOCK_STATE } from "../helpers/mock-plex-server";
import { chunkedRequest } from "../helpers/chunked-request";

const ADMIN = { username: "testadmin", password: "Str0ngP@ssword1" };
const MOCK_PLEX = "http://localhost:32401";

// Wait for form hydration on public pages. Authenticated pages can keep
// prefetch requests open, so verify their rendered shell and interactions.
async function goto(page: Page, url: string) {
  await page.goto(url);
  const pathname = new URL(page.url()).pathname;
  if (pathname === "/settings") {
    await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
  } else if (pathname === "/") {
    await expect(page.getByRole("navigation")).toBeVisible();
  } else {
    await page.waitForLoadState("networkidle");
  }
}

async function selectSettingsTab(page: Page, tab: "Services" | "Auth", heading: string) {
  // Prefetch traffic can keep networkidle pending after the settings page has
  // loaded. A successful tab change proves the client has hydrated.
  await expect(async () => {
    await page.getByRole("button", { name: tab, exact: true }).click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
}

async function checkSignedInWidget(
  page: Page, request: APIRequestContext, upstream: ReturnType<typeof createServer>, widgetType: string,
  fields: Record<string, string>, checkTile: () => Promise<void>,
) {
  const configPath = path.resolve("./e2e/.runtime/auth/settings.yaml");
  await goto(page, "/login");
  await page.getByPlaceholder("Username").fill(ADMIN.username);
  await page.getByPlaceholder("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");
  const publishedRevision = async (): Promise<string | null> => {
    const result = await page.request.get("/api/config/revision");
    return result.ok() ? (await result.json()).revision : null;
  };
  const originalRevision = await publishedRevision();
  expect(originalRevision).toBeTruthy();
  const original = await readFile(configPath, "utf8");
  upstream.listen(0, "127.0.0.1");
  try {
    await once(upstream, "listening");
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP fixture");
    const config = parse(original);
    const fixture = schemaV2Fixtures([{ name: "Widget fixture", widget: {
      type: widgetType, config: { url: `http://127.0.0.1:${address.port}`, ...fields },
    } }]);
    Object.assign(config, fixture);
    config.service_tiles[0].footprint = { columnSpan: 3, rowSpan: 4 };
    await writeFile(configPath, stringify(config));
    await expect.poll(async () => {
      const revision = await publishedRevision();
      return Boolean(revision && revision !== originalRevision);
    }).toBe(true);
    const endpoint = `/api/widget?tile_id=${fixture.service_tiles[0].id}&widget_type=${widgetType}`;
    expect((await request.get(endpoint)).status()).toBe(401);
    await page.reload();
    await checkTile();
  } finally {
    await writeFile(configPath, original);
    upstream.closeAllConnections();
    await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
    await expect.poll(publishedRevision).toBe(originalRevision);
  }
}

// Tests run serially so each builds on the DB state left by the previous one.
// The global setup wipes the DB before the run, so the sequence always starts
// from a clean slate: no users → setup → post-setup guards → login → auth state.
test.describe.serial("authentication flow", () => {

  // ── Before any admin is created ──────────────────────────────────────────────

  test("unauthenticated visit to / redirects to /setup", async ({ page }) => {
    await goto(page, "/");
    await expect(page).toHaveURL("/setup");
  });

  test("visiting /login redirects to /setup when no admin exists", async ({ page }) => {
    await goto(page, "/login");
    await expect(page).toHaveURL("/setup");
  });

  test("/setup shows the account creation form", async ({ page }) => {
    await goto(page, "/setup");
    await expect(page.getByRole("heading", { name: "Welcome to Kokpit" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create admin account" })).toBeVisible();
  });

  // ── Setup form ────────────────────────────────────────────────────────────────

  test("setup rejects cross-site submissions before creating an account", async ({ request }) => {
    const response = await request.post("/api/setup", {
      headers: { "Content-Type": "text/plain", Origin: "https://untrusted.example", "Sec-Fetch-Site": "cross-site" },
      data: JSON.stringify({ username: "untrusted-setup", password: "untrusted-setup-password" }),
    });
    expect(response.status()).toBe(403);
    expect(await (await request.get("/api/setup")).json()).toEqual({ setupRequired: true });
  });

  test("setup form creates admin, shows the recovery code, and redirects to /login", async ({ page }) => {
    await goto(page, "/setup");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password (min 8 chars)").fill(ADMIN.password);
    await page.getByPlaceholder("Confirm password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Create admin account" }).click();

    await expect(page.getByRole("heading", { name: "Save your recovery code" })).toBeVisible();
    const continueButton = page.getByRole("button", { name: "Continue to login" });
    await expect(continueButton).toBeDisabled();
    await page.getByRole("checkbox").check();
    await expect(continueButton).toBeEnabled();
    await continueButton.click();

    await expect(page).toHaveURL("/login");
  });

  // ── Post-setup guards (these were broken before the force-dynamic fix) ────────

  test("/setup redirects to /login once an admin exists", async ({ page }) => {
    await goto(page, "/setup");
    await expect(page).toHaveURL("/login");
  });

  test("/login shows the sign-in form and does not loop back to /setup", async ({ page }) => {
    await goto(page, "/login");
    await expect(page).toHaveURL("/login");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  });

  // ── Login form ────────────────────────────────────────────────────────────────

  test("login with wrong password shows an error and stays on /login", async ({ page }) => {
    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill("wrongpassword");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Invalid credentials")).toBeVisible();
    await expect(page).toHaveURL("/login");
  });

  test("login with correct credentials redirects to the dashboard", async ({ page }) => {
    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("navigation")).toBeVisible();
  });

  test("legacy long-password login shows authenticated replacement guidance", async ({ page }) => {
    const database = new Database(path.resolve("e2e/fixtures/auth-test-users.db"));
    const userId = randomUUID();
    const prefix = "😀".repeat(18);
    try {
      database.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)")
        .run(userId, "legacy-byte-policy", await bcrypt.hash(prefix + "old suffix", 10), Date.now());
      await goto(page, "/login");
      await page.getByPlaceholder("Username").fill("legacy-byte-policy");
      await page.getByPlaceholder("Password").fill(prefix + "different suffix");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page).toHaveURL("/");
      await expect(page.getByRole("status").filter({ hasText: "Only the first 72 UTF-8 bytes" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Use your saved recovery code to replace this password." }))
        .toHaveAttribute("href", "/reset-password");
      expect(await (await page.request.get("/api/auth/me")).json()).toMatchObject({ passwordReplacementRecommended: true });
      await page.getByRole("link", { name: "Use your saved recovery code to replace this password." }).click();
      await expect(page.getByRole("heading", { name: "Reset your password", exact: true })).toBeVisible();
    } finally {
      database.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
      database.prepare("DELETE FROM totp_challenges WHERE user_id = ?").run(userId);
      database.prepare("DELETE FROM users WHERE id = ?").run(userId);
      database.close();
    }
  });

  test("invitation, viewer API boundaries, personal layout and administrator lifecycle", async ({ page, browser, baseURL }) => {
    test.setTimeout(120000);
    const headers={"X-Kokpit-Request":"1"};
    const login = async (target:Page, data:typeof ADMIN) =>
      target.request.post("/api/auth/login",{headers,data});
    expect((await login(page,ADMIN)).ok()).toBe(true);
    const configPath = path.resolve("./e2e/.runtime/auth/settings.yaml");
    const original = await readFile(configPath);
    const revision = async () => (await page.request.get("/api/settings")).headers()["x-config-revision"];
    const initialRevision = await revision();
    expect(initialRevision).toBeTruthy();
    const fixture=schemaV2Fixtures([{name:"Office"},{name:"Library"},{name:"Maps"}]);
    const pages=[{id:"home",name:"Home"},{id:"work",name:"Work"}];
    const tiles=fixture.service_tiles.map((tile,i) => i ? {...tile,page:"work"} : tile);
    const other=await browser.newContext({baseURL});
    const viewer=await other.newPage();
    const credentials = { username: "robin", password: randomUUID() };
    const button=(name:string) => page.getByRole("button",{name,exact:true});
    const confirm=async () => {
      const dialog=page.getByRole("dialog");
      await dialog.getByLabel("Administrator password").fill(ADMIN.password);
      await button("Confirm").click();
      await expect(dialog).toHaveCount(0);
    };
    try {
      expect((await page.request.patch("/api/settings",{data:{...fixture,service_tiles:tiles,pages}})).ok()).toBe(true);
      await page.goto("/account");
      await page.getByLabel("Username").fill(credentials.username);
      await button("Create invitation").click();
      await confirm();
      const link=await page.getByLabel(/Single-use link/).inputValue();
      await viewer.goto(link);
      const overLimit = "ą".repeat(37);
      await viewer.getByLabel("New password").fill(overLimit);
      await viewer.getByLabel("Repeat password").fill(overLimit);
      await viewer.getByRole("button",{name:"Accept invitation"}).click();
      await expect(viewer.locator(".join form").getByRole("alert")).toContainText("72 UTF-8 bytes");
      await viewer.getByLabel("New password").fill(credentials.password);
      await viewer.getByLabel("Repeat password").fill(credentials.password);
      await viewer.getByRole("button",{name:"Accept invitation"}).click();
      await expect(viewer.getByText(/Account created for/)).toBeVisible();
      await expect(viewer).toHaveURL("/join");
      await expect(viewer.getByRole("button",{name:"Sign in"})).toBeDisabled();
      await viewer.getByRole("checkbox",{name:/saved my recovery code/}).check();
      await expect(viewer.getByRole("link",{name:"Sign in"})).toHaveAttribute("href","/login");
      expect((await viewer.request.post("/api/join",{headers,data:{token:new URL(link).hash.slice(1),password:credentials.password}})).status()).toBe(409);
      expect((await login(viewer,credentials)).ok()).toBe(true);
      await viewer.goto("/");
      await expect(viewer.locator(".service-tile")).toContainText("Office");
      await viewer.keyboard.press("Control+e");
      await expect(viewer.locator(".edit-toggle,.edit-bar,.settings-link")).toHaveCount(0);
      await viewer.goto("/settings");
      await expect(viewer).toHaveURL("/account");
      await expect(viewer.getByRole("button",{name:"Users"})).toHaveCount(0);
      for (const path of ["settings","users","settings/backup","icons/search"]) {
        expect((await viewer.request.get("/api/"+path,{headers})).status(),path).toBe(403);
      }
      for (const path of ["users","settings/backup","icons/upload","backgrounds/upload","widget/test","icon/detect"]) {
        expect((await viewer.request.post("/api/"+path,{headers,data:{}})).status(),path).toBe(403);
      }
      expect((await viewer.request.patch("/api/settings",{data:{services:[]}})).status()).toBe(403);
      await viewer.getByRole("button",{name:"Security"}).click();
      await expect(viewer.getByText("Two-Factor Authentication",{exact:true})).toBeVisible();
      await expect(viewer.getByText("Stay signed in",{exact:true})).toHaveCount(0);
      await viewer.getByRole("button",{name:"My layout"}).click();
      await viewer.getByLabel("Start page").selectOption("work");
      await viewer.getByLabel("Maps",{exact:true}).uncheck();
      await viewer.getByRole("button",{name:"Save my layout"}).click();
      await expect(viewer).toHaveURL("/");
      await expect(viewer.locator(".service-tile")).toContainText("Library");
      await viewer.reload();
      await expect(viewer.locator(".service-tile")).toHaveCount(1);
      await page.goto("/");
      await expect(page.locator(".service-tile")).toContainText("Office");
      await page.getByRole("link",{name:"Work"}).click();
      await expect(page.locator(".service-tile")).toHaveCount(2);
      await page.goto("/account");
      const robin=page.getByRole("region",{name:"robin"});
      await robin.locator("summary").click();
      await button("Revoke session").click();
      await confirm();
      expect((await viewer.request.get("/api/auth/me")).status()).toBe(401);
      expect((await login(viewer,credentials)).ok()).toBe(true);
      await button("Make Administrator").click();
      await confirm();
      await expect(robin).toContainText("Administrator");
      expect((await viewer.request.get("/api/auth/me")).status()).toBe(401);
      expect((await login(viewer,credentials)).ok()).toBe(true);
      expect((await viewer.request.get("/api/settings")).status()).toBe(200);
      await viewer.goto("/");
      await viewer.getByRole("button",{name:"Edit dashboard"}).click();
      await expect(viewer.locator(".page-tabs [aria-current]")).toHaveText("Work");
      await expect(viewer.locator(".service-tile")).toHaveCount(2);
      await viewer.locator(".edit-bar").getByText("Discard").click();
      await button("Block").click();
      await confirm();
      await expect(button("Unblock")).toBeVisible();
      expect((await login(viewer,credentials)).status()).toBe(401);
      await button("Unblock").click();
      await confirm();
      expect((await login(viewer,credentials)).ok()).toBe(true);
      await button("Delete user").click();
      await confirm();
      await expect(robin).toHaveCount(0);
      expect((await viewer.request.get("/api/settings")).status()).toBe(401);
    } finally {
      await other.close();
      // Restore the exact startup file, including the absence of explicit
      // pages, for the scheduled-backup byte comparison later in this suite.
      await writeFile(configPath, original);
      await expect.poll(revision).toBe(initialRevision);
    }
  });

  test("authenticated editor loads settings from the production runtime", async ({ page }) => {
    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    const settings = await page.request.get("/api/settings");
    expect(settings.status()).toBe(200);
    expect(settings.headers()["x-config-revision"]).toBeTruthy();
    expect(await settings.json()).toHaveProperty("appearance");

    await page.getByRole("button", { name: "Edit dashboard" }).click();
    await expect(page.locator(".edit-bar")).toBeVisible();
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(page.locator(".edit-bar")).toBeHidden();
  });

  test("backups require a fresh session and password, export exact YAML and restore with a rollback copy", async ({ page, request }) => {
    const endpoint = "/api/settings/backup";
    const trusted = { "X-Kokpit-Request": "1" };
    const exportData = { action: "export", password: ADMIN.password };
    expect((await request.post(endpoint, { headers: trusted, data: exportData })).status()).toBe(401);

    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");
    const api = page.request;
    const revision = async () => (await api.get("/api/settings")).headers()["x-config-revision"];
    const headers = { ...trusted, "If-Match": await revision() };
    expect((await api.post(endpoint, { data: exportData })).status()).toBe(403);
    expect((await api.post(endpoint, { headers: trusted, data: exportData })).status()).toBe(409);
    expect((await api.post(endpoint, { headers, data: { ...exportData, password: "wrong" } })).status()).toBe(401);
    const invalid = await api.post(endpoint, { headers,
      data: { action: "import", confirm: true, source: "services: [sensitive", password: ADMIN.password } });
    expect(invalid.status()).toBe(400);
    expect(await invalid.text()).not.toContain("sensitive");

    const configPath = path.resolve("./e2e/.runtime/auth/settings.yaml");
    const original = await readFile(configPath, "utf8");
    const directory = path.resolve("e2e/.runtime/auth-backups", parse(original).backups.directory);
    async function checkCopy(kind: string) {
      const files = (await readdir(directory)).filter(name => name.startsWith("kokpit-" + kind + "-"));
      expect(files).toHaveLength(1);
      expect(await readFile(path.join(directory, files[0]), "utf8")).toBe(original);
    }
    await checkCopy("scheduled");
    await goto(page, "/settings");
    await page.getByRole("button", { name: "Backups" }).click();
    const card = page.locator(".backup-import");
    expect(await card.evaluate(node => parseFloat(getComputedStyle(node).paddingLeft))).toBeGreaterThan(0);
    await page.setViewportSize({ width: 360, height: 780 });
    expect(await card.evaluate(node => node.getBoundingClientRect().right)).toBeLessThanOrEqual(360);
    await page.setViewportSize({ width: 1280, height: 720 });
    const password = page.getByLabel("Current password", { exact: true });
    await password.fill(ADMIN.password);
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export settings.yaml" }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("settings.yaml");
    expect(await readFile(await download.path(), "utf8")).toBe(original);
    await password.fill(ADMIN.password);
    await page.getByRole("button", { name: "Back up now" }).click();
    await expect(page.getByText(/Backup saved as/)).toBeVisible();
    await checkCopy("manual");

    const other = { ...parse(original), auth: { enabled: false }, appearance: { theme: "oled" }, backups: { enabled: false } };
    await page.getByLabel("Settings YAML file").setInputFiles({
      name: "other.yaml", mimeType: "application/yaml", buffer: Buffer.from(stringify(other)),
    });
    await password.fill(ADMIN.password);
    const restore = page.getByRole("button", { name: "Restore settings" });
    await expect(restore).toBeDisabled();
    await page.getByRole("checkbox", { name: /Replace the current dashboard/ }).check();
    await restore.click();
    await expect(page.getByText(/Settings restored/)).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "oled");
    await expect(page.getByText(/settings.yaml changed on disk/)).toHaveCount(0);
    await checkCopy("before-import");
    expect(parse(await readFile(configPath, "utf8"))).toMatchObject({
      auth: parse(original).auth, backups: expect.objectContaining({ enabled: true }), appearance: { theme: "oled" },
    });
    expect((await api.post(endpoint, { headers, data: exportData })).status()).toBe(409);
    await page.getByRole("button", { name: "Open dashboard" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "oled");
    const rollback = await api.post(endpoint, { headers: { ...trusted, "If-Match": await revision() },
      data: { action: "import", source: original, password: ADMIN.password, confirm: true } });
    expect(rollback.status()).toBe(200);
    expect(parse(await readFile(configPath, "utf8")).appearance.theme).toBe("dark");
  });

  test("automatic backups persist, report storage errors and recover from Settings", async ({ page }) => {
    const file = path.resolve("e2e/.runtime/auth/settings.yaml");
    const original = await readFile(file, "utf8");
    const root = path.resolve("e2e/.runtime/auth-backups");
    const directory = "daily-" + randomUUID();
    const folder = path.join(root, directory);
    const blocked = "blocked-" + randomUUID();
    const open = async () => {
      await goto(page, "/settings");
      await page.getByRole("button", { name: "Backups" }).click();
    };
    const toggle = page.getByRole("switch", { name: "Enable automatic backups" });
    const hours = page.getByLabel("Interval (hours)");
    const keep = page.getByLabel("Copies per type");
    const subfolder = page.getByLabel("Subfolder");
    const password = page.getByLabel("Current password", { exact: true });
    const save = page.getByRole("button", { name: "Save schedule" });
    const status = page.locator(".backup-status");
    const submit = async () => {
      await password.fill(ADMIN.password);
      await save.click();
      await expect(page.getByText("Schedule saved to settings.yaml.")).toBeVisible();
      await expect(password).toHaveValue("");
      await expect(page.getByText(/changed on disk/)).toHaveCount(0);
    };
    const revision = async () => (await page.request.get("/api/settings")).headers()["x-config-revision"];
    let originalRevision: string | undefined;
    try {
      await writeFile(path.join(root, blocked), "not a directory", { flag: "wx" });
      await goto(page, "/login");
      await page.getByPlaceholder("Username").fill(ADMIN.username);
      await page.getByPlaceholder("Password").fill(ADMIN.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL("/");
      originalRevision = await revision();
      expect(originalRevision).toBeTruthy();
      await open();
      await expect(toggle).toBeChecked();
      await expect(status).toContainText("Active");
      await page.setViewportSize({ width: 360, height: 780 });
      expect(await status.evaluate(node => node.getBoundingClientRect().right)).toBeLessThanOrEqual(360);
      await hours.fill("0");
      await keep.fill("366");
      await subfolder.fill("../outside");
      await password.fill(ADMIN.password);
      await expect(save).toBeDisabled();
      await expect(page.locator('.backup-schedule [aria-invalid="true"]')).toHaveCount(3);
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Layout" }).click();
      await page.getByRole("button", { name: "Stay", exact: true }).click();
      await expect(subfolder).toHaveValue("../outside");
      await page.getByRole("button", { name: "Discard changes", exact: true }).click();
      await expect(hours).toHaveValue("24");
      await expect(password).toHaveValue("");
      await hours.fill("6");
      await keep.fill("7");
      await subfolder.fill(blocked);
      await submit();
      await expect(status).toContainText("Needs attention");
      await expect(status).toContainText("0700");
      await expect(status).not.toContainText(root);
      await subfolder.fill(directory);
      await submit();
      await expect(status).toContainText("Active");
      const stored = await readFile(file, "utf8");
      expect(parse(stored).backups).toEqual({ enabled: true, interval_hours: 6, keep: 7, directory });
      const copies = await readdir(folder);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatch(/^kokpit-scheduled-/);
      expect(await readFile(path.join(folder, copies[0]), "utf8")).toBe(stored);
      const last = Number(copies[0].split("-")[2]);
      await expect(status.locator("time").first()).toHaveAttribute("datetime", new Date(last).toISOString());
      await expect(status.locator("time").last()).toHaveAttribute("datetime", new Date(last + 6 * 3600000).toISOString());
      await open();
      await expect(keep).toHaveValue("7");
      await expect(subfolder).toHaveValue(directory);
      await expect(hours).toHaveValue("6");
      await toggle.uncheck();
      await submit();
      await expect(status).toContainText("Not scheduled");
      expect(parse(await readFile(file, "utf8")).backups.enabled).toBe(false);
      await toggle.check();
      await submit();
      await page.getByRole("button", { name: "Refresh status" }).click();
      await expect(status).toContainText("Active");
      expect(await readdir(folder)).toEqual(copies);
      await page.getByRole("button", { name: "Appearance", exact: true }).click();
      await page.getByRole("button", { name: "high-contrast", exact: true }).click();
      await page.getByRole("button", { name: "Backups", exact: true }).click();
      await expect(toggle).toBeDisabled();
      await page.getByRole("button", { name: "Refresh status" }).click();
      await expect(status).toContainText("Active");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "high-contrast");
      const settings = page.locator(".settings-page");
      await expect(settings).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await expect(settings).toHaveCSS("padding-left", "12px");
      await expect(status).toHaveCSS("background-color", "rgb(240, 240, 240)");
      const custom = await page.addStyleTag({ content: `@layer user-custom {
        .settings-page { background-color: rgb(235, 243, 250); padding: 5px }
        .backup-status { background-color: rgb(255, 253, 245) }
      }` });
      await expect(settings).toHaveCSS("background-color", "rgb(235, 243, 250)");
      await expect(settings).toHaveCSS("padding-left", "5px");
      await expect(status).toHaveCSS("background-color", "rgb(255, 253, 245)");
      await custom.evaluate(node => { node.parentNode?.removeChild(node); });
      await expect(settings).toHaveCSS("padding-left", "12px");
    } finally {
      try {
        await writeFile(file, original);
        if (originalRevision) await expect.poll(revision).toBe(originalRevision);
      } finally {
        await Promise.all([
          rm(path.join(root, blocked), { force: true }),
          rm(folder, { recursive: true, force: true, maxRetries: 3 }),
        ]);
      }
    }
  });

  for (const { dataErrors, parityIOErrors, total } of [
    { dataErrors: 0, parityIOErrors: 0, total: 0 },
    { dataErrors: 2, parityIOErrors: 5, total: 7 },
  ]) test(`signed-in Unraid tile sums data and parity I/O counters to ${total}`, async ({ page, request }) => {
    const key = "synthetic-unraid-e2e";
    const upstream = createServer(async (req, res) => {
      if (req.method !== "POST" || req.url !== "/graphql" || req.headers["x-api-key"] !== key) {
        res.writeHead(403).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { query } = JSON.parse(Buffer.concat(chunks).toString());
      if (!query.includes("parityCheckStatus") || !query.includes("numErrors") || !query.includes("parities") || query.includes("parity1")) {
        res.writeHead(400).end();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: {
        array: { state: "STARTED", capacity: { kilobytes: { total: "8388608", used: "4194304" } },
          disks: [1, 2, 3].map(idx => ({ idx, type: "DATA", status: "DISK_OK", numErrors: String(idx === 1 ? dataErrors : 0) })),
          parities: [{ idx: 0, type: "PARITY", status: "DISK_OK", numErrors: parityIOErrors }], parityCheckStatus: { status: "PAUSED", date: null, errors: null } },
        vars: { mdNumDisks: 4, mdNumMissing: 0, mdNumDisabled: 1 },
      } }));
    });
    await checkSignedInWidget(page, request, upstream, "unraid-stats", { api_key: key }, async () => {
      const tile = page.getByLabel("Unraid stats", { exact: true });
      await expect(tile.locator('[data-field="used"]')).toContainText("4.0 GiB");
      await expect(tile.locator('[data-field="parity"]')).toContainText("Paused");
      await expect(tile.locator('[data-field="disks"] .widget-stat__value')).toHaveText("4");
      await expect(tile.locator('[data-field="errors"]')).toContainText("Disk I/O Errors");
      await expect(tile.locator('[data-field="errors"] .widget-stat__value')).toHaveText(String(total));
      await expect(tile.locator('[data-field="parityErrors"] .widget-stat__value')).toHaveText("—");
      await expect(tile.locator('[data-field="array"]')).toHaveClass(/widget-stat--tone-positive/);
    });
  });

  test("signed-in Kopia tile reports current collection and every expected source", async ({ page, request }) => {
    const upstream = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const query = new URLSearchParams(Buffer.concat(chunks).toString()).get("query");
      if (req.method !== "POST" || req.url !== "/api/v1/query" || !query?.includes('source=~"docs|images|absent"')) {
        res.writeHead(400).end();
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const old = now - 49 * 3600;
      const metric = (name: string, value: number, source?: string) => ({
        metric: { __name__: "kopia_" + name, ...(source ? { source } : {}) }, value: [now, String(value)],
      });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ status: "success", data: { resultType: "vector", result: [
        metric("collection_success", 1), metric("collection_timestamp_seconds", now - 15),
        metric("source_present", 1, "docs"), metric("last_snapshot_success", 1, "docs"),
        metric("last_snapshot_timestamp_seconds", old, "docs"), metric("last_success_timestamp_seconds", old, "docs"),
        metric("source_present", 0, "images"),
      ] } }));
    });
    await checkSignedInWidget(page, request, upstream, "kopia-snapshots", { sources: "docs, images, absent" }, async () => {
      const tile = page.getByLabel("Kopia local snapshots", { exact: true });
      await expect(tile).toContainText("Collection current");
      await expect(tile).toContainText("0/3 recent");
      const rows = tile.getByRole("listitem");
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toContainText(/docs.*Over 48 hours old.*Last success: .* UTC/);
      await expect(rows.nth(1)).toContainText(/images.*No catalogued snapshot/);
      await expect(rows.nth(2)).toContainText(/absent.*Snapshot data unavailable/);
    });
  });

  test("authenticated settings can test a Plex connection and report its result", async ({ page, request }) => {
    const reset = await request.post(`${MOCK_PLEX}/__control`, {
      data: DEFAULT_MOCK_STATE,
    });
    expect(reset.ok(), `Mock control endpoint failed: ${reset.status()}`).toBeTruthy();

    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await goto(page, "/settings");
    await selectSettingsTab(page, "Services", "Services");
    await page.click("button:has-text('+ Add Service')");
    await page.selectOption("#sf-tile-type", "plex");
    await page.fill("#sf-widget-url", MOCK_PLEX);
    await page.fill("#sf-widget-token", "test-token");

    const testButton = page.getByRole("button", { name: "Test connection" });
    await expect(testButton).toBeEnabled();

    await testButton.click();
    await expect(page.getByRole("status").filter({ hasText: "Connection OK" })).toBeVisible();

    const fail = await request.post(`${MOCK_PLEX}/__control`, {
      data: { ...DEFAULT_MOCK_STATE, error: 503 },
    });
    expect(fail.ok(), `Mock control endpoint failed: ${fail.status()}`).toBeTruthy();

    await testButton.click();
    await expect(page.getByRole("alert").filter({ hasText: "Connection test failed" })).toBeVisible();

    const restore = await request.post(`${MOCK_PLEX}/__control`, {
      data: DEFAULT_MOCK_STATE,
    });
    expect(restore.ok(), `Mock control endpoint failed: ${restore.status()}`).toBeTruthy();
  });

  test("an open public browser hides drafts during invalid YAML and loses them when authentication becomes required", async ({ page, request }) => {
    const configPath = path.resolve("./e2e/.runtime/auth/settings.yaml");
    const original = await readFile(configPath, "utf8");
    try {
      const publicConfig = parse(original);
      publicConfig.auth.enabled = false;
      Object.assign(publicConfig, schemaV2Fixtures([{ name: "Formerly public service", url: MOCK_PLEX }]));
      publicConfig.service_tiles[0].footprint = { columnSpan: 3, rowSpan: 1 };
      publicConfig.appearance = { theme: "light", custom_css: ".formerly-public-marker { color: red; }", background: { color: "#123456" } };
      await writeFile(configPath, stringify(publicConfig));
      await expect.poll(async () => {
        const response = await request.get("/api/config/revision");
        return { status: response.status(), editable: response.ok() && (await response.json()).editable };
      }).toEqual({ status: 200, editable: true });
      await goto(page, "/settings");
      await selectSettingsTab(page, "Services", "Services");
      await page.getByRole("button", { name: "+ Add Service", exact: true }).click();
      await page.getByLabel("Name *", { exact: true }).fill("Private unsaved name");
      await page.getByLabel("Integration", { exact: true }).selectOption("qbittorrent");
      await page.getByLabel("Password *", { exact: true }).fill("synthetic-inaccessible-draft");
      await writeFile(configPath, "auth: [invalid during policy transition\n");
      await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
      await expect(page.getByLabel("Name *", { exact: true })).not.toBeVisible();
      publicConfig.auth.enabled = true;
      await writeFile(configPath, stringify(publicConfig));
      await expect(page).toHaveURL("/login");
      await expect(page.getByLabel("Name *", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Formerly public service", { exact: true })).toHaveCount(0);
      await expect(page.locator("dialog[open], .kebab-menu")).toHaveCount(0);
      await expect(page.locator("#kokpit-custom-css")).toHaveText("");
      expect(await page.locator("body").evaluate((body) => body.style.getPropertyValue("--app-bg-color"))).toBe("");
    } finally {
      await writeFile(configPath, original);
      await expect.poll(async () => (await request.get("/api/config/revision")).status()).toBe(401);
    }
  });

  // ── Authenticated-state guards ────────────────────────────────────────────────

  test("visiting /login while authenticated redirects to the dashboard", async ({ page }) => {
    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    // The redirect itself is the behavior under test. Waiting for the dashboard's
    // full load can depend on unrelated resources and made this assertion flaky in CI.
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL("/");
  });

  test("logout clears the session and redirects to /login", async ({ page }) => {
    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL("/login");
  });

  // ── API-level login tests ─────────────────────────────────────────────────────

  test("POST /api/auth/login returns user data on success", async ({ page }) => {
    const res = await page.request.post("/api/auth/login", {
      headers: { "X-Kokpit-Request": "1" },
      data: { username: ADMIN.username, password: ADMIN.password },
    });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.username).toBe(ADMIN.username);
    expect(typeof json.id).toBe("string");
  });

  test("POST /api/auth/login returns 401 on wrong password", async ({ page }) => {
    const res = await page.request.post("/api/auth/login", {
      headers: { "X-Kokpit-Request": "1" },
      data: { username: ADMIN.username, password: "wrong-password" },
    });
    expect(res.status()).toBe(401);
  });

  // ── Session persistence ───────────────────────────────────────────────────────

  test("session persists after a page reload", async ({ page }) => {
    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.reload();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("navigation")).toBeVisible();
  });

  // ── /api/auth/me ──────────────────────────────────────────────────────────────

  test("GET /api/auth/me returns user data while authenticated", async ({ page }) => {
    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    const res = await page.request.get("/api/auth/me");
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.username).toBe(ADMIN.username);
    expect(typeof json.id).toBe("string");
  });

  test("GET /api/auth/me returns 401 when not authenticated", async ({ page }) => {
    const res = await page.request.get("/api/auth/me");
    expect(res.status()).toBe(401);
  });

  test("GET /api/status requires authentication", async ({ page }) => {
    const res = await page.request.get("/api/status?ids=10000000-0000-4000-8000-000000000001");
    expect(res.status()).toBe(401);
    expect(res.headers()["cache-control"]).toBe("private, no-store");
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  // ── Post-logout state ─────────────────────────────────────────────────────────

  test("visiting / after logout redirects to /login", async ({ page }) => {
    await goto(page, "/login");
    await page.getByPlaceholder("Username").fill(ADMIN.username);
    await page.getByPlaceholder("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.request.post("/api/auth/logout", { headers: { "X-Kokpit-Request": "1" } });
    await goto(page, "/");
    await expect(page).toHaveURL("/login");
  });

  test("persistent session survives browser restart and several days without activity", async ({ page, browser }) => {
    const login = await page.request.post("/api/auth/login", {
      headers: { "X-Kokpit-Request": "1" }, data: ADMIN,
    });
    expect(login.status()).toBe(200);
    const listing = await (await page.request.get("/api/auth/sessions")).json();
    const current = listing.sessions.find((session: { current: boolean }) => session.current);
    const db = new Database(path.resolve("e2e/fixtures/auth-test-users.db"));
    try {
      db.prepare("UPDATE sessions SET created_at = ?, last_seen_at = ? WHERE id = ?")
        .run(Date.now() - 3 * 86400000, Date.now() - 3 * 86400000, current.id);
    } finally { db.close(); }
    const state = await page.context().storageState();
    const cookie = state.cookies.find((entry) => entry.name === "session")!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("Lax");
    expect(cookie.expires).toBeGreaterThan(Date.now() / 1000 + 300 * 86400);
    expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const restored = await browser.newContext({ storageState: state });
    try {
      const restoredPage = await restored.newPage();
      await goto(restoredPage, "http://localhost:3001/");
      await expect(restoredPage).toHaveURL("http://localhost:3001/");
      expect((await restored.request.get("http://localhost:3001/api/auth/me")).status()).toBe(200);
      expect((await restored.request.post("http://localhost:3001/api/auth/session/refresh", {
        headers: { "X-Kokpit-Request": "1" },
      })).status()).toBe(200);
    } finally { await restored.close(); }
  });

  test("device controls revoke other browsers and renewal cannot restore them", async ({ page, browser }, testInfo) => {
    const headers = { "X-Kokpit-Request": "1" };
    const other = await browser.newContext();
    try {
      expect((await other.request.post("http://localhost:3001/api/auth/login", { headers, data: ADMIN })).status()).toBe(200);
      expect((await page.request.post("/api/auth/login", { headers, data: ADMIN })).status()).toBe(200);
      await goto(page, "/settings");
      await selectSettingsTab(page, "Auth", "Authentication");
      await expect(page.getByRole("heading", { name: "Signed-in devices" })).toBeVisible();
      await expect(page.getByText("(This device)", { exact: false })).toBeVisible();
      await expect(page.getByRole("checkbox", { name: "Stay signed in" })).toBeChecked();
      await page.screenshot({ path: testInfo.outputPath("sessions-settings.png"), fullPage: true });
      await page.getByRole("button", { name: "Sign out all other devices", exact: true }).click();
      await page.locator("#session-manager-password").fill(ADMIN.password);
      // The button is also disabled while submitting; wait for revocation to
      // complete before checking that the other browser has lost access.
      const revoked = page.waitForResponse(response => response.url().endsWith("/api/auth/sessions") && response.request().method() === "POST");
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      expect((await revoked).status()).toBe(200);
      await expect(page.getByRole("button", { name: "Sign out all other devices", exact: true })).toBeDisabled();
      expect((await other.request.get("http://localhost:3001/api/auth/me")).status()).toBe(401);
      expect((await other.request.post("http://localhost:3001/api/auth/session/refresh", { headers })).status()).toBe(401);
      expect((await page.request.get("/api/auth/me")).status()).toBe(200);
      expect((await page.request.post("/api/auth/logout", { headers })).status()).toBe(200);
      expect((await page.request.post("/api/auth/session/refresh", { headers })).status()).toBe(401);
    } finally { await other.close(); }
  });

  test("removing 2FA requires the current password and authenticator code", async ({ page }) => {
    const headers = { "X-Kokpit-Request": "1" };
    expect((await page.request.post("/api/auth/login", { headers, data: ADMIN })).status()).toBe(200);
    const setup = await (await page.request.get("/api/auth/totp/setup")).json();
    expect(setup.enabled).toBe(false);
    expect((await page.request.post("/api/auth/totp/setup", {
      headers, data: { secret: setup.secret, code: generateSync({ secret: setup.secret }), password: ADMIN.password },
    })).status()).toBe(200);

    expect((await page.request.delete("/api/auth/totp/setup", {
      headers, data: { code: generateSync({ secret: setup.secret }) },
    })).status()).toBe(400);
    expect((await page.request.delete("/api/auth/totp/setup", {
      headers, data: { code: generateSync({ secret: setup.secret }), password: "incorrect-password" },
    })).status()).toBe(401);
    expect(await (await page.request.get("/api/auth/totp/setup")).json()).toEqual({ enabled: true });

    await goto(page, "/settings");
    await selectSettingsTab(page, "Auth", "Authentication");
    await page.getByRole("button", { name: "Disable 2FA", exact: true }).click();
    await page.getByLabel("Authenticator code", { exact: true }).fill(generateSync({ secret: setup.secret }));
    await expect(page.getByRole("button", { name: "Confirm Disable", exact: true })).toBeDisabled();
    await page.locator("#totp-disable-password").fill(ADMIN.password);
    const removal = page.waitForResponse(response => response.url().endsWith("/api/auth/totp/setup") && response.request().method() === "DELETE");
    await page.getByRole("button", { name: "Confirm Disable", exact: true }).click();
    expect((await removal).status()).toBe(200);
    await expect(page.getByText("2FA disabled.", { exact: true })).toBeVisible();
    expect((await (await page.request.get("/api/auth/totp/setup")).json()).enabled).toBe(false);
  });

  test("password recovery revokes every device and old cookies cannot be renewed", async ({ page, browser }) => {
    const headers = { "X-Kokpit-Request": "1" };
    const other = await browser.newContext();
    try {
      await other.request.post("http://localhost:3001/api/auth/login", { headers, data: ADMIN });
      await page.request.post("/api/auth/login", { headers, data: ADMIN });
      const recovery = await page.request.post("/api/auth/recovery-code", { headers, data: { password: ADMIN.password } });
      expect(recovery.status()).toBe(200);
      const { recoveryCode } = await recovery.json();
      const reset = await page.request.post("/api/auth/reset-password", {
        headers, data: { username: ADMIN.username, recoveryCode, newPassword: ADMIN.password },
      });
      expect(reset.status()).toBe(200);
      expect((await page.request.get("/api/auth/me")).status()).toBe(401);
      expect((await other.request.get("http://localhost:3001/api/auth/me")).status()).toBe(401);
      expect((await other.request.post("http://localhost:3001/api/auth/session/refresh", { headers })).status()).toBe(401);
      expect((await page.request.post("/api/auth/login", { headers, data: ADMIN })).status()).toBe(200);
    } finally { await other.close(); }
  });

  test("login throttles repeated guesses even when forwarding headers change", async ({ request }) => {
    for (let i = 0; i < 11; i++) {
      const response = await request.post("/api/auth/login", {
        headers: { "X-Kokpit-Request": "1", "X-Forwarded-For": `192.0.2.${i}` },
        data: { username: "unknown-throttling-test", password: "guess" },
      });
      expect(response.status()).toBe(i < 10 ? 401 : 429);
      if (i === 10) {
        expect(Number(response.headers()["retry-after"])).toBeGreaterThan(0);
        expect(await response.json()).toEqual({ error: "Too many attempts. Try again later." });
      }
    }
  });

  test("standalone returns bounded JSON errors and authorizes settings before parsing", async ({ request, baseURL }) => {
    const headers = { "X-Kokpit-Request": "1", "content-type": "application/json" };
    expect((await request.post("/api/auth/totp/verify", { headers, data: "null" })).status()).toBe(400);
    const chunked = await chunkedRequest(`${baseURL}/api/auth/login`, "POST", Buffer.alloc(16 * 1024 + 1, " "), headers);
    expect(chunked.status).toBe(413);
    const oversizedSettings = { appearance: { theme: "dark", custom_css: " ".repeat(2 * 1024 * 1024) } };
    expect((await request.patch("/api/settings", { data: oversizedSettings })).status()).toBe(401);
    expect((await request.post("/api/auth/login", { headers, data: ADMIN })).status()).toBe(200);
    const before = await request.get("/api/settings");
    expect(before.status()).toBe(200);
    const revision = before.headers()["x-config-revision"];
    expect(revision).toBeTruthy();
    expect((await request.patch("/api/settings", { data: oversizedSettings })).status()).toBe(413);
    const after = await request.get("/api/settings");
    expect(after.status()).toBe(200);
    expect(after.headers()["x-config-revision"]).toBe(revision);
  });
});
