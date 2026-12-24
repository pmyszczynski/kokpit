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
  isRequestAuthenticated: signedIn,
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
    verify.mockResolvedValue({ auth: {} });
    (await import("@/config/server")).loadConfig();
    post = (await import("@/app/api/settings/backup/route")).POST;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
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

  it("rechecks the disk after awaiting password verification", async () => {
    verify.mockImplementation(async () => {
      writeFileSync(file, saved + "# concurrent");
      return { auth: {} };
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
