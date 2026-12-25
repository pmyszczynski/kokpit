// @vitest-environment node
// Transform the full integration registry during module collection, outside per-test setup.
import "@/integrations";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configRevision } from "@/config/revision";
import { SETTINGS_BODY_BYTES } from "@/lib/requestBody";

const { signedIn, verify } = vi.hoisted(() => ({ signedIn: vi.fn(), verify: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "test-session" }) }) }));
vi.mock("@/auth", async () => ({
  SESSION_COOKIE_NAME: "session",
  isAuthenticationEnabled: (await import("@/auth/policy")).isAuthenticationEnabled,
  getRequestAccess: async () => await signedIn() ? {role:"admin"} : null,
  verifySessionPassword: verify,
}));

const saved = "# sensitive comment\nschema_version: 2\nauth: { enabled: true }\nservices: []\n";
const data = { action: "export", password: "example" };
let root: string, file: string;
let post: typeof import("@/app/api/settings/backup/route").POST;

function send(body: object, headers = {}) {
  return post(new Request("http://localhost/api/settings/backup", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Kokpit-Request": "1", "If-Match": configRevision(saved), ...headers },
    body: JSON.stringify(body),
  }));
}

describe("backup API with real settings and storage", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    root = mkdtempSync(join(tmpdir(), "kokpit-backup-api-"));
    file = join(root, "settings.yaml");
    vi.stubEnv("KOKPIT_CONFIG_PATH", file);
    vi.stubEnv("KOKPIT_BACKUP_ROOT", join(root, "private"));
    vi.stubEnv("KOKPIT_SESSION_SECRET", "test-session-secret-32-chars-minimum-length");
    vi.stubEnv("KOKPIT_AUTH_DISABLED", "false");
    writeFileSync(file, saved);
    signedIn.mockResolvedValue(true);
    verify.mockResolvedValue({ auth: {user:{role:"admin"}} });
    (await import("@/config/server")).loadConfig();
    post = (await import("@/app/api/settings/backup/route")).POST;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  const schedule = { enabled: true, directory: "private_1", keep: 3, interval_hours: 6 };
  const change = { ...data, action: "schedule", schedule };
  async function status(source = saved, extra = {}) {
    const { GET } = await import("@/app/api/settings/backup/route");
    return GET(new Request("http://localhost/api/settings/backup", {
      headers: { "X-Kokpit-Request": "1", "If-Match": configRevision(source), ...extra },
    }));
  }

  it("only exposes status to the authorized current revision, without creating files", async () => {
    const response = await status();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ last: null, next: null, due: false, error: null });
    expect(readdirSync(root)).toEqual(["settings.yaml"]);
    expect((await status(saved, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await status(saved, { "If-Match": "old" })).status).toBe(409);
    signedIn.mockResolvedValue(false);
    expect((await status()).status).toBe(401);
    expect((await send(change)).status).toBe(401);
    vi.stubEnv("KOKPIT_AUTH_DISABLED", "true");
    expect((await status()).status).toBe(403);
    expect((await send(change)).status).toBe(403);
  });

  it("persists only the schedule, returns its revision and checks immediately without duplicating copies", async () => {
    const response = await send(change);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ schedule });
    const text = readFileSync(file, "utf8");
    expect(text).toContain("# sensitive comment");
    expect(text).not.toContain("example");
    const revision = response.headers.get("X-Config-Revision")!;
    expect(revision).toBe(configRevision(text));
    const directory = join(root, "private", schedule.directory);
    const files = readdirSync(directory);
    expect(files).toHaveLength(1);
    expect(readFileSync(join(directory, files[0]), "utf8")).toBe(text);
    const last = Number(files[0].split("-")[2]);
    expect(await (await status(text)).json()).toEqual({ last, next: last + 21600000, due: false, error: null });
    expect((await send(change)).status).toBe(409);
    const off = await send({ ...change, schedule: { ...schedule, enabled: false } }, { "If-Match": revision });
    expect(off.status).toBe(200);
    expect(await (await status(readFileSync(file, "utf8"))).json()).toEqual({ last, next: null, due: false, error: null });
    expect(readdirSync(directory)).toEqual(files);
  });

  it("reports an unsupported shared YAML alias without overwriting the file", async () => {
    const aliased = saved + "policy: &shared { enabled: false }\nbackups: *shared\n";
    writeFileSync(file, aliased);
    const { refreshConfigCache } = await import("@/config/server");
    expect(refreshConfigCache()).toBe("dirty");
    expect(refreshConfigCache()).toBe("ready");
    const res = await send(change, { "If-Match": configRevision(aliased) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "unsupported_yaml_update", error: expect.stringContaining("expand shared aliases"),
    });
    expect(readFileSync(file, "utf8")).toBe(aliased);
  });

  it("returns safe storage diagnostics separately from the successful policy write", async () => {
    mkdirSync(join(root, "private"), { mode: 0o700 });
    writeFileSync(join(root, "private", schedule.directory), "blocked");
    expect((await send(change)).status).toBe(200);
    const issue = await (await status(readFileSync(file, "utf8"))).json();
    expect(issue.error).toContain("0700");
    expect(JSON.stringify(issue)).not.toContain(root);
    expect(JSON.stringify(issue)).not.toContain("sensitive");
  });

  it("requires complete bounded fields and a valid password before changing policy", async () => {
    for (const patch of [{ directory: "../escape" }, { interval_hours: 0 }, { interval_hours: 1.5 },
      { keep: 366 }, { enabled: undefined }, { root: "/other" }]) {
      expect((await send({ ...change, schedule: { ...schedule, ...patch } })).status).toBe(400);
    }
    expect(verify).not.toHaveBeenCalled();
    verify.mockResolvedValue({ error: "Invalid password", status: 401 });
    expect((await send(change)).status).toBe(401);
    expect(readFileSync(file, "utf8")).toBe(saved);
  });

  it("only sends the saved bytes as an attachment after password verification", async () => {
    const res = await send(data);
    expect(verify).toHaveBeenCalledWith("test-session", "example");
    expect(res.headers.get("content-disposition")).toContain("settings.yaml");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.text()).toBe(saved);
  });

  it("denies public mode, unsigned requests and cross-site reads", async () => {
    expect((await send(data, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await send(data, { "If-Match": "stale" })).status).toBe(409);
    signedIn.mockResolvedValue(false);
    expect((await send(data)).status).toBe(401);
    vi.stubEnv("KOKPIT_AUTH_DISABLED", "true");
    expect((await send(data)).status).toBe(403);
    expect(verify).not.toHaveBeenCalled();
  });

  it("checks confirmation, password and envelope before writing anything", async () => {
    expect((await send({ ...data, action: "import", source: saved })).status).toBe(400);
    expect((await send(data, { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await send({ ...data, source: "x".repeat(SETTINGS_BODY_BYTES * 3) })).status).toBe(413);
    verify.mockResolvedValue({ error: "Invalid password", status: 401 });
    expect((await send({ ...data, action: "manual" })).status).toBe(401);
    expect(readdirSync(root)).toEqual(["settings.yaml"]);
  });

  it("rejects a non-admin identity after password verification", async () => {
    verify.mockResolvedValue({auth:{user:{role:"viewer"}}});
    expect((await send(data)).status).toBe(403);
    expect(readFileSync(file,"utf8")).toBe(saved);
  });

  it("rechecks the disk after awaiting password verification", async () => {
    verify.mockImplementation(async () => {
      writeFileSync(file, saved + "# concurrent");
      return { auth: {user:{role:"admin"}} };
    });
    const res = await send(data);
    expect(res.status).toBe(409);
    expect(await res.text()).not.toContain("sensitive");
  });

  it("does not echo invalid YAML or paths on failed restore", async () => {
    const restore = { ...data, action: "import", confirm: true };
    const invalid = await send({ ...restore, source: "sensitive: [" });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain("sensitive");
    mkdirSync(join(root, "private"), { mode: 0o700 });
    writeFileSync(join(root, "private", "settings"), "blocked");
    const unavailable = await send({ ...restore, source: saved });
    expect(unavailable.status).toBe(500);
    expect(await unavailable.text()).not.toContain(root);
    expect(readFileSync(file, "utf8")).toBe(saved);
  });
});
