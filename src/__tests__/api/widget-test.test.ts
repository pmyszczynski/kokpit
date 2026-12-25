// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("proper-lockfile", () => ({ lockSync: vi.fn(() => () => undefined) }));

const authState = vi.hoisted(() => ({ enabled: true, authenticated: true, role:"admin" }));

vi.mock("@/auth", () => ({
  isAuthenticationEnabled: vi.fn(() => authState.enabled),
  getRequestAccess: vi.fn(async () => authState.authenticated ? {role:authState.role} : null),
}));

const settingsFile = vi.hoisted(() => ({
  source: "",
  displacedSource: undefined as string | undefined,
  temporarySources: new Map<string, string>(),
  serverSecret: "widget-test-server-secret",
}));

vi.mock("node:fs", () => {
  const isSettingsPath = (target: unknown) => String(target).includes("settings.yaml");
  const isServerSecretPath = (target: unknown) => String(target).endsWith(".session_secret");
  const readFileSync = vi.fn((target: unknown) => {
    const filename = String(target);
    if (isServerSecretPath(filename)) return settingsFile.serverSecret;
    if (!isSettingsPath(filename)) return undefined;
    if (filename.includes("settings.yaml.displaced")) return settingsFile.displacedSource;
    if (filename.includes("settings.yaml.tmp-")) return settingsFile.temporarySources.get(filename);
    return settingsFile.source;
  });
  const writeFileSync = vi.fn((target: unknown, contents: unknown) => {
    const filename = String(target);
    if (isServerSecretPath(filename)) {
      settingsFile.serverSecret = String(contents);
      return;
    }
    if (filename.includes("settings.yaml.tmp-")) {
      settingsFile.temporarySources.set(filename, String(contents));
    }
  });
  const linkSync = vi.fn((source: unknown, target: unknown) => {
    const sourcePath = String(source);
    const targetPath = String(target);
    if (sourcePath.includes("settings.yaml.tmp-") && targetPath.endsWith("settings.yaml")) {
      settingsFile.source = settingsFile.temporarySources.get(sourcePath) ?? "";
    }
  });
  const unlinkSync = vi.fn((target: unknown) => {
    const filename = String(target);
    if (filename.includes("settings.yaml.displaced")) settingsFile.displacedSource = undefined;
    if (filename.includes("settings.yaml.tmp-")) settingsFile.temporarySources.delete(filename);
  });
  const existsSync = vi.fn((target?: unknown) => {
    const filename = String(target ?? "");
    if (!isSettingsPath(filename)) return true;
    if (filename.includes("settings.yaml.displaced")) return settingsFile.displacedSource !== undefined;
    if (filename.includes("settings.yaml.tmp-")) return settingsFile.temporarySources.has(filename);
    return filename.endsWith("settings.yaml");
  });
  const mkdirSync = vi.fn();
  const renameSync = vi.fn((source: unknown, target: unknown) => {
    if (String(source).endsWith("settings.yaml") && String(target).includes("settings.yaml.displaced")) {
      settingsFile.displacedSource = settingsFile.source;
    }
  });
  const statSync = vi.fn().mockReturnValue({ mode: 0o100644 });
  const chmodSync = vi.fn();
  return {
    default: { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, statSync, chmodSync },
    readFileSync,
    writeFileSync,
    linkSync,
    unlinkSync,
    existsSync,
    mkdirSync,
    renameSync,
    statSync,
    chmodSync,
  };
});
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined }),
}));
import { WIDGET_SECRET_REFERENCE_KEY } from "@/widgets/secretReference";
import { isAuthenticationEnabled, getRequestAccess } from "@/auth";
import "@/integrations";
import { getAllWidgets } from "@/widgets";

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

// Every registered widget type, with what its schema says about an empty
// config. Collected once at module load; the tests re-import the route (and
// a fresh registry) after vi.resetModules(), but the ids are stable.
const allWidgets = getAllWidgets().map((w) => ({
  id: w.id,
  emptyConfigValid: w.configSchema.safeParse({}).success,
}));

const BASE_YAML = `
schema_version: 1
auth:
  enabled: false
  session_ttl_hours: 24
appearance:
  theme: dark
layout:
  columns: 4
  row_height: 120
services: []
`.trim();

const TAUTULLI_SECRET_YAML = BASE_YAML.replace(
  "services: []",
  `services:
  - name: Tautulli
    url: http://tautulli.local:8181
    widget:
      type: tautulli-activity
      config:
        url: http://tautulli.local:8181
        api_key: saved-tautulli-secret
        sections:
          - summary`
);

const UNRAID_SECRET_YAML = BASE_YAML.replace(
  "services: []",
  `services:
  - name: Unraid
    widget:
      type: unraid-stats
      config:
        url: http://unraid.local
        api_key: saved-unraid-secret`
);

function setSettingsYaml(source: string): void {
  settingsFile.source = source;
  settingsFile.displacedSource = undefined;
  settingsFile.temporarySources.clear();
  settingsFile.serverSecret = "widget-test-server-secret";
}

function post(body: unknown) {
  return new Request("http://localhost/api/widget/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  authState.enabled = true;
  authState.authenticated = true;
  authState.role = "admin";
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  setSettingsYaml(BASE_YAML);
  const { invalidateCache } = await import("@/config/loader");
  invalidateCache();
});

afterEach(async () => {
  consoleErrorSpy.mockRestore();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  // The "uses widget.fetchTimeoutMs" test below registers a permanent
  // `__slow-sidecar__` widget via registerWidget, which throws on a
  // duplicate id. vi.resetModules() in the next beforeEach gives a fresh
  // registry anyway, but clearing it here too means this doesn't depend on
  // that ordering — a real fragility under different module-import orders.
  const { clearRegistry } = await import("../../widgets");
  clearRegistry();
});

describe("POST /api/widget/test", () => {
  it.each([
    { footprint: { columnSpan: 3, rowSpan: 2 }, diskExists: false, status: 200 },
    { footprint: { columnSpan: 6, rowSpan: 2 }, diskExists: false, status: 500 },
    { footprint: { columnSpan: 3, rowSpan: 4 }, diskExists: false, status: 500 },
    { footprint: { columnSpan: 6, rowSpan: 2 }, diskExists: true, status: 200 },
    { footprint: { columnSpan: 3, rowSpan: 4 }, diskExists: true, status: 500 },
  ])("tests the actual requested System Stats footprint ($footprint) before reporting success", async ({ footprint, diskExists, status }) => {
    const fs = process.getBuiltinModule("node:fs");
    const os = process.getBuiltinModule("node:os");
    const dir = fs.mkdtempSync(`${os.tmpdir()}/kokpit-system-test-`);
    try {
      fs.mkdirSync(`${dir}/net`);
      fs.writeFileSync(`${dir}/stat`, "cpu 100 0 100 800 0 0 0 0 0 0\ncpu0 100 0 100 800 0 0 0 0 0 0\n");
      fs.writeFileSync(`${dir}/meminfo`, "MemTotal: 16000 kB\nMemAvailable: 8000 kB\n");
      fs.writeFileSync(`${dir}/net/dev`, "eth0: 1000 0 0 0 0 0 0 0 500 0 0 0 0 0 0 0\n");
      const { POST } = await import("../../app/api/widget/test/route");
      const response = await POST(post({ type: "system-stats", footprint, config: { size_defaults: true, proc_path: dir, disk_path: diskExists ? dir : `${dir}/missing-disk` } }));
      expect(response.status).toBe(status);
      expect((await response.json()).ok).toBe(status === 200);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it.each([{ columnSpan: 3, rowSpan: 1 }, { columnSpan: "3", rowSpan: 2 }])("rejects an unsupported or malformed footprint (%j)", async footprint => {
    const { POST } = await import("../../app/api/widget/test/route");
    const response = await POST(post({ type: "system-stats", footprint, config: { fields: [] } }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("Invalid widget footprint");
  });
  it("returns 401 without revealing dirty settings to an unauthenticated caller", async () => {
    const { getConfigSnapshot, markConfigDirty } = await import("@/config/loader");
    expect(getConfigSnapshot().state).toBe("ready");
    settingsFile.source = "auth: [";
    markConfigDirty();
    authState.authenticated = false;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const json = vi.fn();
    const { POST } = await import("../../app/api/widget/test/route");

    const res = await POST({ json } as unknown as Request);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "Unauthorized" });
    expect(json).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(isAuthenticationEnabled).not.toHaveBeenCalled();
    expect(getRequestAccess).toHaveBeenCalledWith(undefined);
  });

  it("returns config_unavailable before parsing or fetching for an authorized dirty-state request", async () => {
    const { getConfigSnapshot, markConfigDirty } = await import("@/config/loader");
    expect(getConfigSnapshot().state).toBe("ready");
    settingsFile.source = "auth: [";
    markConfigDirty();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const json = vi.fn();
    const { POST } = await import("../../app/api/widget/test/route");

    const res = await POST({ json } as unknown as Request);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      error: "settings.yaml is being updated; retry once the change is complete",
      code: "config_unavailable",
    });
    expect(json).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(isAuthenticationEnabled).not.toHaveBeenCalled();
    expect(getRequestAccess).toHaveBeenCalledWith(undefined);
  });

  it("rejects connection tests when authentication is disabled before parsing or fetching", async () => {
    authState.enabled = false;
    vi.resetModules();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(post({ type: "plex", config: { url: "http://attacker.invalid", token: "secret" } }));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "Connection tests require authentication" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("returns a bounded 500 when secret resolution fails unexpectedly", async () => {
    vi.doMock("@/widgets/configSecrets", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/widgets/configSecrets")>()),
      resolveWidgetConfigSecrets: () => {
        throw new Error("leaked internal secret resolver detail");
      },
    }));
    try {
      const { POST } = await import("../../app/api/widget/test/route");
      const res = await POST(post({ type: "plex", config: {} }));
      const body = await res.json();

      expect(res.status).toBe(500);
      expect(body).toMatchObject({
        ok: false,
        error: "Connection test failed",
        code: "widget_internal_error",
        retryable: false,
        incidentId: expect.any(String),
      });
      expect(JSON.stringify(body)).not.toContain("leaked");
      expect(consoleErrorSpy).toHaveBeenCalledWith({
        incidentId: body.incidentId,
        widgetType: "plex",
        operation: "connection-test",
        code: "widget_internal_error",
        retryable: false,
        integration: "unknown",
        stage: "internal",
      });
    } finally {
      vi.doUnmock("@/widgets/configSecrets");
    }
  });

  it("denies viewers before testing a connection", async () => {
    authState.role = "viewer";
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(post({type:"plex",config:{}}));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({error:"Administrator access required"});
  });

  it("returns 401 when auth is enabled and no session cookie is present", async () => {
    authState.authenticated = false;
    vi.resetModules();
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(post({ type: "plex", config: {} }));
    expect(res.status).toBe(401);
  });

  it("returns 400 for malformed JSON", async () => {
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(post("not json"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/invalid json/i);
  });

  it("returns 400 when type is missing", async () => {
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(post({ config: {} }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/missing type/i);
  });

  it("returns 404 for an unknown widget type", async () => {
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(post({ type: "does-not-exist", config: {} }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/unknown widget type/i);
  });

  it.each(allWidgets)(
    "$id: validates an empty config according to its schema",
    async ({ id, emptyConfigValid }) => {
      // The docker widget doesn't use global fetch — it speaks node:http over
      // a unix socket. Point it at a guaranteed-missing socket so its attempt
      // fails deterministically regardless of the host running the tests.
      vi.stubEnv("KOKPIT_DOCKER_SOCKET", "/nonexistent/docker.sock");
      // Likewise, system-stats reads real /proc via process.getBuiltinModule,
      // which bypasses this file's vi.mock("node:fs"). On a Linux CI host an
      // empty config would happily read the real /proc and succeed (200),
      // breaking the 500 assertion below. Point it at a guaranteed-missing
      // proc dir so every read fails deterministically instead.
      vi.stubEnv("KOKPIT_PROC_PATH", "/nonexistent/proc");
      const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
      vi.stubGlobal("fetch", fetchMock);
      const { POST } = await import("../../app/api/widget/test/route");
      const res = await POST(post({ type: id, config: {} }));
      if (id === "search") {
        // Search resolves local options; it never probes the engine.
        expect(emptyConfigValid).toBe(true);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true });
        expect(fetchMock).not.toHaveBeenCalled();
      } else if (emptyConfigValid) {
        // Schema accepts an empty config — the endpoint attempts the fetch.
        expect(res.status).toBe(500);
        if (id !== "docker" && id !== "system-stats") {
          expect(fetchMock).toHaveBeenCalled();
        }
      } else {
        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatch(/invalid widget config/i);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    }
  );

  it("returns 400 with issue details when the config fails the widget schema", async () => {
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(post({ type: "plex", config: {} }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.error).toMatch(/invalid widget config/i);
    expect(json.error).toMatch(/url/);
    expect(json.error).toMatch(/token/);
  });

  it("returns { ok: true } when the widget fetch succeeds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({ MediaContainer: { size: 2, Metadata: [] } }),
      } as Response)
    );
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(
      post({
        type: "plex",
        config: { url: "http://plex.test:32400", token: "t" },
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true });
    const authorizedConfig = vi.mocked(isAuthenticationEnabled).mock.calls[0]?.[0];
    expect(authorizedConfig).toBeDefined();
    expect(getRequestAccess).toHaveBeenCalledWith(authorizedConfig);
  });

  it("returns a generic qBittorrent diagnostic without reflecting network details", async () => {
    const leaked = "http://admin:qbit-test-secret@qbt.local:8080/api/v2/auth/login";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(`fetch failed: ${leaked}`)));
    const { POST } = await import("../../app/api/widget/test/route");

    const res = await POST(post({
      type: "qbittorrent-stats",
      config: { url: "http://qbt.local:8080", username: "admin", password: "qbit-test-secret" },
    }));
    const responseText = await res.text();

    expect(res.status).toBe(502);
    expect(responseText).toContain("The integration could not be reached");
    expect(responseText).toContain('"code":"widget_upstream_unreachable"');
    expect(responseText).toContain('"retryable":true');
    expect(responseText).not.toContain(leaked);
    expect(responseText).not.toContain("qbit-test-secret");
  });

  it("resolves a redacted saved password server-side for a connection test", async () => {
    setSettingsYaml(TAUTULLI_SECRET_YAML);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.searchParams.get("apikey") !== "saved-tautulli-secret") {
          return Promise.reject(new Error("saved secret was not resolved"));
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              response: {
                result: "success",
                message: null,
                data: { stream_count: 0, sessions: [] },
              },
            }),
        } as Response);
      })
    );
    const { GET } = await import("../../app/api/settings/route");
    const settings = await (await GET()).json();
    const redactedConfig = settings.services[0].integration.config;
    expect(JSON.stringify(redactedConfig)).not.toContain(
      "saved-tautulli-secret"
    );

    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(
      post({ type: "tautulli-activity", config: redactedConfig })
    );
    const responseText = await res.text();

    expect(res.status).toBe(200);
    expect(responseText).toBe('{"ok":true}');
    expect(responseText).not.toContain("saved-tautulli-secret");
  });

  it("rejects an endpoint-changed saved reference before fetch with a safe code", async () => {
    setSettingsYaml(TAUTULLI_SECRET_YAML);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await import("../../app/api/settings/route");
    const settings = await (await GET()).json();
    const redactedConfig = settings.services[0].integration.config;
    redactedConfig.url = "http://attacker.invalid:8181";

    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(
      post({ type: "tautulli-activity", config: redactedConfig })
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body).toMatchObject({
      ok: false,
      code: "widget_secret_scope_changed",
    });
    expect(JSON.stringify(body)).not.toContain("attacker.invalid");
    expect(JSON.stringify(body)).not.toContain("saved-tautulli-secret");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects forged and cross-widget references before fetch", async () => {
    setSettingsYaml(TAUTULLI_SECRET_YAML);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await import("../../app/api/settings/route");
    const settings = await (await GET()).json();
    const reference = settings.services[0].integration.config.api_key as Record<
      string,
      string
    >;
    const token = reference[WIDGET_SECRET_REFERENCE_KEY];
    const [tokenPrefix, signature] = token.split(".");
    const forgedSignature = Buffer.from(signature, "base64url");
    forgedSignature[0] ^= 1;
    const forged = {
      [WIDGET_SECRET_REFERENCE_KEY]: `${tokenPrefix}.${forgedSignature.toString("base64url")}`,
    };

    const { POST } = await import("../../app/api/widget/test/route");
    for (const [type, config] of [
      [
        "tautulli-activity",
        { ...settings.services[0].integration.config, api_key: forged },
      ],
      [
        "plex",
        {
          url: "http://tautulli.local:8181",
          token: reference,
        },
      ],
    ] as const) {
      const res = await POST(post({ type, config }));
      const body = await res.json();
      expect(res.status).toBe(400);
      expect(body.code).toBe("widget_secret_reference_invalid");
      expect(JSON.stringify(body)).not.toContain("saved-tautulli-secret");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 504 when the connection test exceeds the 5s timeout", async () => {
    vi.useFakeTimers();
    // A fetch that never settles until its signal aborts — the route's
    // AbortController is the only thing that can end this request.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (_url: string, opts?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted"))
            );
          })
      )
    );
    const { POST } = await import("../../app/api/widget/test/route");
    const resPromise = POST(
      post({
        type: "plex",
        config: { url: "http://plex.test:32400", token: "t" },
      })
    );
    await vi.advanceTimersByTimeAsync(5001);
    const res = await resPromise;
    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({ code: "widget_timeout", retryable: true, incidentId: expect.any(String) });
  });

  it("returns 504 even when the widget ignores its abort signal", async () => {
    vi.useFakeTimers();
    // A fetch that never settles, abort or not — the hard timeout race is
    // the only thing that can end this request.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => new Promise(() => {}))
    );
    const { POST } = await import("../../app/api/widget/test/route");
    const resPromise = POST(
      post({
        type: "plex",
        config: { url: "http://plex.test:32400", token: "t" },
      })
    );
    await vi.advanceTimersByTimeAsync(5001);
    const res = await resPromise;
    expect(res.status).toBe(504);
    expect((await res.json()).error).toMatch(/timed out/i);
  });

  it("keeps the hard-timeout response for an aborted Tautulli request", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (_url: string, opts?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener("abort", () =>
              reject(
                new Error(
                  "aborted http://tautulli.test/api/v2?apikey=tautulli-secret"
                )
              )
            );
          })
      )
    );
    const { POST } = await import("../../app/api/widget/test/route");
    const resPromise = POST(
      post({
        type: "tautulli-activity",
        config: {
          url: "http://tautulli.test",
          api_key: "tautulli-secret",
        },
      })
    );

    await vi.advanceTimersByTimeAsync(5001);
    const res = await resPromise;
    const responseText = await res.text();

    expect(res.status).toBe(504);
    expect(responseText).toContain("Connection test timed out");
    expect(responseText).not.toContain("tautulli-secret");
    expect(responseText).not.toContain("apikey=");
  });

  it("returns a bounded 500 when the widget fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 503 } as Response)
    );
    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(
      post({
        type: "plex",
        config: { url: "http://plex.test:32400", token: "t" },
      })
    );
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.error).toBe("Connection test failed");
  });

  it("does not reflect a saved secret from an upstream connection-test error", async () => {
    setSettingsYaml(UNRAID_SECRET_YAML);
    const rawMessage =
      "upstream rejected Authorization: Bearer saved-unraid-secret";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({ errors: [{ message: rawMessage }] }),
      } as Response)
    );
    const { GET } = await import("../../app/api/settings/route");
    const settings = await (await GET()).json();
    const redactedConfig = settings.services[0].integration.config;
    expect(JSON.stringify(redactedConfig)).not.toContain(
      "saved-unraid-secret"
    );

    const { POST } = await import("../../app/api/widget/test/route");
    const res = await POST(
      post({ type: "unraid-stats", config: redactedConfig })
    );
    const responseText = await res.text();

    expect(res.status).toBe(500);
    expect(responseText).toContain("Connection test failed");
    expect(responseText).not.toContain(rawMessage);
    expect(responseText).not.toContain("saved-unraid-secret");
  });

  // The two "returns 504" tests above already prove that a widget with no
  // fetchTimeoutMs (plex) times out at the global 5s default. This test
  // proves the opposite side: a widget that sets fetchTimeoutMs overrides
  // that default rather than merely extending it — the request must still
  // be in flight once the global 5s default has passed, and only end once
  // the widget's own timeout elapses.
  it("uses widget.fetchTimeoutMs instead of the 5s default when set", async () => {
    vi.useFakeTimers();
    const { registerWidget } = await import("../../widgets");
    const { z } = await import("zod");
    registerWidget({
      id: "__slow-sidecar__",
      name: "Slow Sidecar (test only)",
      configSchema: z.object({}),
      // Never resolves — only the hard timeout can end this request.
      fetchData: () => new Promise(() => {}),
      component: () => null,
      fetchTimeoutMs: 9000,
    });
    const { POST } = await import("../../app/api/widget/test/route");
    const resPromise = POST(post({ type: "__slow-sidecar__", config: {} }));

    let settled = false;
    resPromise.then(() => {
      settled = true;
    });

    // Past the global 5s default but still under the widget's own 9s
    // override — must still be in flight.
    await vi.advanceTimersByTimeAsync(5001);
    expect(settled).toBe(false);

    // Now past the 9s override.
    await vi.advanceTimersByTimeAsync(4000);
    const res = await resPromise;
    expect(res.status).toBe(504);
    expect((await res.json()).error).toMatch(/timed out/i);
  });
});
