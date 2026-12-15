// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { clearRegistry } from "@/widgets";
import { fetchStats } from "@/integrations/unraid/api";

const BASE_CONFIG = {
  url: "http://unraid.local",
  api_key: "abc123secret",
};

function makeGraphqlResponse(data: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ data }),
  };
}

function makeErrorResponse(status: number) {
  return { ok: false, status };
}

const BASE_ARRAY = {
  state: "STARTED",
  capacity: {
    kilobytes: { total: 10_000_000, used: 4_000_000 },
  },
  parityCheckStatus: { status: "COMPLETED", errors: 0, date: "2026-06-01" },
  disks: [
    { idx: 1, type: "Data", status: "DISK_OK", numErrors: 0 },
    { idx: 2, type: "Data", status: "DISK_OK", numErrors: "0" },
  ],
  parities: [{ idx: 0, type: "PARITY", status: "DISK_OK", numErrors: 0 }],
};

const BASE_VARS = {
  mdNumDisks: 3,
  mdNumMissing: 0, mdNumDisabled: 1, mdNumInvalid: 1,
};

// ---------------------------------------------------------------------------
// fetchStats
// ---------------------------------------------------------------------------

describe("fetchStats", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("computes correct stats from a well-formed response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        makeGraphqlResponse({ array: BASE_ARRAY, vars: BASE_VARS })
      )
    );

    const result = await fetchStats(BASE_CONFIG);

    expect(result.arrayState).toBe("STARTED");
    expect(result.totalBytes).toBe(10_000_000 * 1024);
    expect(result.usedBytes).toBe(4_000_000 * 1024);
    expect(result.diskCount).toBe(3);
    expect(result.diskErrors).toBe(0);
    expect(result.parityStatus).toBe("COMPLETED");
    expect(result.parityErrors).toBe(0);
    expect(result.parityDate).toBe("2026-06-01");
  });

  it("POSTs to the graphql endpoint with the query and auth header", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(makeGraphqlResponse({ array: BASE_ARRAY, vars: BASE_VARS }));
    vi.stubGlobal("fetch", mockFetch);

    await fetchStats(BASE_CONFIG);

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toContain("/graphql");
    expect(options.method).toBe("POST");
    expect(options.headers["x-api-key"]).toBe(BASE_CONFIG.api_key);
    expect(options.headers).not.toHaveProperty("Authorization");
    expect(options.redirect).toBe("manual");
    expect(options.headers["Content-Type"]).toBe("application/json");
    const body = JSON.parse(options.body);
    expect(body.query).toContain("parityCheckStatus");
    expect(body.query).not.toContain("parity1");
    expect(body.query).toContain("parities { idx type status numErrors }");
    expect(body.query).not.toContain("mdNumInvalid");
  });

  it("falls back to counting Data disks when vars.mdNumDisks is null", async () => {
    const vars = { ...BASE_VARS, mdNumDisks: null };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeGraphqlResponse({ array: BASE_ARRAY, vars }))
    );

    const result = await fetchStats(BASE_CONFIG);

    // BASE_ARRAY has 2 disks with type "Data"
    expect(result.diskCount).toBe(2);
  });

  async function readMembers(array: unknown, vars: unknown = BASE_VARS) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeGraphqlResponse({ array, vars })));
    return fetchStats(BASE_CONFIG);
  }

  it("counts both disjoint roles once and ignores the global invalid-slot count", async () => {
    expect(await readMembers(BASE_ARRAY)).toMatchObject({ diskErrors: 0, memberHealth: "ok" });
    const parity = { ...BASE_ARRAY.parities[0], numErrors: "3" };
    const disks = [{ ...BASE_ARRAY.disks[0], numErrors: 4 }, BASE_ARRAY.disks[1], parity];
    expect(await readMembers({ ...BASE_ARRAY, disks, parities: [parity] }))
      .toMatchObject({ diskErrors: 7, memberHealth: "ok" });
  });

  it.each([null, undefined, -1, 1.1, "1e2", "9007199254740992", true])(
    "preserves other stats when a member counter is unusable (%j)", async numErrors => {
      const parities = [{ ...BASE_ARRAY.parities[0], numErrors }];
      expect(await readMembers({ ...BASE_ARRAY, parities })).toMatchObject({ diskErrors: null, memberHealth: "ok" });
    });

  it("never reports an unsafe sum or a partial inventory as zero", async () => {
    const disks = BASE_ARRAY.disks.map(d => ({ ...d, numErrors: Number.MAX_SAFE_INTEGER }));
    for (const array of [{ ...BASE_ARRAY, disks }, { ...BASE_ARRAY, parities: undefined },
      { ...BASE_ARRAY, disks: [BASE_ARRAY.disks[0], BASE_ARRAY.disks[0]] },
      { ...BASE_ARRAY, disks: [], parities: [] }]) {
      expect((await readMembers(array)).diskErrors).toBeNull();
    }
  });

  it.each([0, null])("keeps disabled assigned parity visible with counter %j", async numErrors => {
    const parities = [{ ...BASE_ARRAY.parities[0], status: "DISK_DSBL", numErrors }];
    expect(await readMembers({ ...BASE_ARRAY, parities })).toMatchObject({ diskErrors: numErrors, memberHealth: "attention" });
  });

  it("preserves missing-member warnings when upstream filters out devices", async () => {
    const partial = { ...BASE_ARRAY, parities: [] };
    const vars = { ...BASE_VARS, mdNumDisabled: 0 };
    expect(await readMembers(partial, vars)).toMatchObject({ diskErrors: null, memberHealth: "unknown" });
    expect(await readMembers(partial, { ...vars, mdNumMissing: 1 }))
      .toMatchObject({ diskErrors: null, memberHealth: "attention" });
    expect(await readMembers(partial, { ...vars, mdNumDisabled: 1 }))
      .toMatchObject({ diskErrors: null, memberHealth: "attention" });
  });

  it("recognizes standby and keeps unknown member status neutral", async () => {
    const standby = [{ ...BASE_ARRAY.parities[0], status: "DISK_OK_STANDBY" }];
    expect((await readMembers({ ...BASE_ARRAY, parities: standby })).memberHealth).toBe("ok");
    expect((await readMembers({ ...BASE_ARRAY, parities: [{ ...standby[0], status: null }] })).memberHealth).toBe("unknown");
  });

  it("reads Long strings, uppercase disk types and nullable measurements from the current API", async () => {
    const array = { ...BASE_ARRAY, capacity: { kilobytes: { total: "4096", used: "0" } },
      parityCheckStatus: { status: "NEVER_RUN", date: null, errors: null },
      disks: [{ type: "DATA", status: null }, { type: "PARITY", status: "DISK_OK" }] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeGraphqlResponse({
      array, vars: { mdNumInvalid: null, mdNumDisks: null },
    })));
    expect(await fetchStats(BASE_CONFIG)).toMatchObject({ totalBytes: 4194304, usedBytes: 0,
      diskCount: 1, diskErrors: null, parityStatus: "NEVER_RUN", parityErrors: null, parityDate: null });
  });

  it.each(["", " ", "-1", "1.2", "1e6", "9007199254740992", null])(
    "rejects invalid or unsafe capacity %j", async total => {
      const array = { ...BASE_ARRAY, capacity: { kilobytes: { total, used: 0 } } };
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeGraphqlResponse({ array, vars: BASE_VARS })));
      await expect(fetchStats(BASE_CONFIG)).rejects.toThrow();
    });

  it("preserves the reported disk count independently of counter coverage", async () => {
    const vars = { ...BASE_VARS, mdNumDisks: 5, mdNumInvalid: 2 };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeGraphqlResponse({ array: BASE_ARRAY, vars }))
    );

    const result = await fetchStats(BASE_CONFIG);

    expect(result.diskCount).toBe(5);
    expect(result.diskErrors).toBeNull();
  });

  it("keeps basic stats on older schemas that specifically reject the parity field", async () => {
    const array = { ...BASE_ARRAY, parityCheckStatus: undefined };
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ errors: [{
        message: 'Cannot query field "parityCheckStatus" on type "Array".',
        extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
      }] }) })
      .mockResolvedValueOnce(makeGraphqlResponse({ array, vars: BASE_VARS }));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchStats(BASE_CONFIG)).toMatchObject({ diskCount: 3, parityStatus: null, parityErrors: null });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1].body).query).not.toContain("parityCheckStatus");
  });

  it("throws when the HTTP response is non-ok", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeErrorResponse(401)));

    await expect(fetchStats(BASE_CONFIG)).rejects.toThrow("Unraid responded with 401");
  });

  it("throws when the response body contains GraphQL errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          errors: [{ message: "not authorized" }, { message: "bad query" }],
        }),
      })
    );

    await expect(fetchStats(BASE_CONFIG)).rejects.toThrow(
      "Unraid returned GraphQL errors: not authorized; bad query"
    );
  });

  it("throws a descriptive error when the JSON body cannot be parsed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error("Unexpected token");
        },
      })
    );

    await expect(fetchStats(BASE_CONFIG)).rejects.toThrow(
      "Unraid returned invalid JSON from the GraphQL endpoint."
    );
  });

  it("throws a zod validation error on structurally-invalid data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        makeGraphqlResponse({
          array: { state: "STARTED" }, // missing capacity/disks
          vars: BASE_VARS,
        })
      )
    );

    await expect(fetchStats(BASE_CONFIG)).rejects.toThrow();
  });

  it("forwards AbortSignal", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(makeGraphqlResponse({ array: BASE_ARRAY, vars: BASE_VARS }));
    vi.stubGlobal("fetch", mockFetch);

    const controller = new AbortController();
    await fetchStats(BASE_CONFIG, controller.signal);

    const [, options] = mockFetch.mock.calls[0];
    expect(options.signal).toBe(controller.signal);
  });

  it("sets parityStatus/parityErrors/parityDate to null when no check is reported", async () => {
    const vars = {
      mdNumDisks: 2,
      mdNumInvalid: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeGraphqlResponse({ array: { ...BASE_ARRAY, parityCheckStatus: null }, vars }))
    );

    const result = await fetchStats(BASE_CONFIG);

    expect(result.parityStatus).toBeNull();
    expect(result.parityErrors).toBeNull();
    expect(result.parityDate).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Widget registration
// ---------------------------------------------------------------------------

describe("unraid-stats widget registration", () => {
  beforeEach(() => {
    clearRegistry();
    vi.resetModules();
  });

  it("registers a widget with id 'unraid-stats' on import", async () => {
    await import("@/integrations/unraid/statsWidget");
    const { getWidget } = await import("@/widgets");
    expect(getWidget("unraid-stats")).toBeDefined();
  });

  it("widget name is 'Unraid Stats'", async () => {
    await import("@/integrations/unraid/statsWidget");
    const { getWidget } = await import("@/widgets");
    expect(getWidget("unraid-stats")?.name).toBe("Unraid Stats");
  });

  it("offers a compact new tile and retains the historical large footprint", async () => {
    await import("@/integrations/unraid/statsWidget");
    const { getWidget } = await import("@/widgets");
    const widget = getWidget("unraid-stats")!;
    expect(widget).toMatchObject({ preferredSize: "large", compactHeader: true, sharedUI: true });
    expect(widget.supportedFootprints?.[0]).toMatchObject({ columnSpan: 3, rowSpan: 2 });
    expect(widget.supportedFootprints).toContainEqual({ label: "Legacy", columnSpan: 6, rowSpan: 4 });
  });

  it("refreshInterval is 30000", async () => {
    await import("@/integrations/unraid/statsWidget");
    const { getWidget } = await import("@/widgets");
    expect(getWidget("unraid-stats")?.refreshInterval).toBe(30_000);
  });

  it("configSchema accepts valid config", async () => {
    await import("@/integrations/unraid/statsWidget");
    const { getWidget } = await import("@/widgets");
    const result = getWidget("unraid-stats")!.configSchema.safeParse({
      url: "http://192.168.1.10",
      api_key: "myapikey",
    });
    expect(result.success).toBe(true);
  });

  it("configSchema rejects invalid URL", async () => {
    await import("@/integrations/unraid/statsWidget");
    const { getWidget } = await import("@/widgets");
    const result = getWidget("unraid-stats")!.configSchema.safeParse({
      url: "not-a-url",
      api_key: "myapikey",
    });
    expect(result.success).toBe(false);
  });

  it("configSchema rejects empty api_key", async () => {
    await import("@/integrations/unraid/statsWidget");
    const { getWidget } = await import("@/widgets");
    const result = getWidget("unraid-stats")!.configSchema.safeParse({
      url: "http://192.168.1.10",
      api_key: "",
    });
    expect(result.success).toBe(false);
  });

  it("configFields contains url and api_key keys", async () => {
    await import("@/integrations/unraid/statsWidget");
    const { getWidget } = await import("@/widgets");
    const fields = getWidget("unraid-stats")?.configFields ?? [];
    const keys = fields.map((f) => f.key);
    expect(keys).toContain("url");
    expect(keys).toContain("api_key");
  });
});
