// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { KopiaConfigSchema } from "@/integrations/kopia/api";
import { querySnapshots, snapshotCoverage } from "@/integrations/kopia/server";

const now = 1_800_000_000;
const config = { url: "https://monitor.test/tenant", sources: "docs.1, images", api_token: "fixture-read-token" };
function sample(metric: string, value: number | string, source?: string, instance = "fixture") {
  return { metric: { __name__: "kopia_" + metric, instance, ...(source ? { source } : {}) }, value: [now, String(value)] };
}
const vector = (result: ReturnType<typeof sample>[]) => ({ status: "success", data: { resultType: "vector", result } });
function collection(age = 10, success = 1) {
  return [sample("collection_timestamp_seconds", now - age), sample("collection_success", success)];
}
function snapshot(source: string, last: number, success: number | null, complete = 1) {
  return [sample("source_present", 1, source), sample("last_snapshot_timestamp_seconds", last, source),
    sample("last_snapshot_success", complete, source), ...(success === null ? [] : [sample("last_success_timestamp_seconds", success, source)])];
}
const recent = now - 7200;
afterEach(() => vi.unstubAllGlobals());

describe("Kopia local catalogue coverage", () => {
  it("keeps the complete expected denominator and separates missing, absent and old successes", () => {
    const names = ["fresh", "overdue", "old", "empty", "absent", "incomplete", "never"];
    const old = now - 50 * 3600;
    const overdue = now - 31 * 3600;
    const rows = [...collection(), ...snapshot("fresh", recent, recent), ...snapshot("old", old, old),
      ...snapshot("overdue", overdue, overdue), sample("source_present", 0, "empty"),
      ...snapshot("incomplete", recent, old, 0), ...snapshot("never", recent, null, 0)];
    const result = snapshotCoverage(vector(rows), names, now);
    expect(result.collection).toBe("fresh");
    expect(result.sources.map(s => [s.name, s.state])).toEqual([
      ["fresh", "recent"], ["overdue", "overdue"], ["old", "critical"], ["empty", "missing"],
      ["absent", "unknown"], ["incomplete", "critical"], ["never", "no-success"],
    ]);
    expect(result.sources[5]).toMatchObject({ lastSuccess: old, latestIncomplete: true });
  });
  it.each([
    [collection(5, 0), "failed"], [collection(1201), "stale"], [[], "missing"],
    [collection(-1), "missing"], [[sample("collection_timestamp_seconds", recent)], "missing"],
  ] as const)("suppresses historical successes without a current measurement (%s)", (collector, state) => {
    const data = snapshotCoverage(vector([...collector, ...snapshot("docs", recent, recent)]), ["docs"], now);
    expect(data.collection).toBe(state);
    expect(data.sources[0]).toEqual({ name: "docs", state: "unknown", lastSuccess: null, latestIncomplete: false });
  });
  it("retains unknown when a supposedly successful entry lacks a matching success timestamp", () => {
    for (const bad of [null, recent - 5, now + 1]) {
      expect(snapshotCoverage(vector([...collection(), ...snapshot("docs", recent, bad)]), ["docs"], now).sources[0].state).toBe("unknown");
    }
  });
  it("rejects duplicate series, mixed collectors, invalid values and partial results", () => {
    for (const data of [
      vector([...collection(), ...collection()]),
      vector([...collection(), sample("source_present", 0, "docs", "other")]),
      vector([...collection(), sample("source_present", "NaN", "docs")]),
      { ...vector([]), warnings: ["partial"] }, { ...vector([]), isPartial: true },
      { status: "error", error: "private diagnostic" },
    ]) expect(() => snapshotCoverage(data, ["docs"], now)).toThrow();
  });
  it("validates the fixed-query inputs", () => {
    for (const sources of ["", "docs,,images", "docs,docs", ".*", 'x"} or up', Array(34).fill("x").join(",")]) {
      expect(KopiaConfigSchema.safeParse({ ...config, sources }).success).toBe(false);
    }
    for (const url of ["ftp://host", "https://user@host", "https://host?x", "https://host/#x", "https://host/#"]) {
      expect(KopiaConfigSchema.safeParse({ ...config, url }).success).toBe(false);
    }
  });
  it("queries a fixed endpoint and only the configured sources with origin-bound credentials", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(vector([])));
    vi.stubGlobal("fetch", fetch);
    await querySnapshots(config);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://monitor.test/tenant/api/v1/query");
    expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { Authorization: "Bearer fixture-read-token" } });
    expect([...init.body.keys()]).toEqual(["query"]);
    expect(init.body.get("query")).toBe('{__name__=~"kopia_collection_timestamp_seconds|kopia_collection_success"} or ' +
      '{__name__=~"kopia_source_present|kopia_last_snapshot_timestamp_seconds|kopia_last_snapshot_success|kopia_last_success_timestamp_seconds",source=~' + JSON.stringify("docs\\.1|images") + "}");
    expect(init.body.get("query")).not.toContain(config.api_token);
  });
  it("blocks plaintext tokens and never replays a redirected query", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 307, headers: { Location: "https://elsewhere.test/" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(querySnapshots({ ...config, url: "http://monitor.test" })).rejects.toMatchObject({ code: "widget_upstream_access_blocked" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(querySnapshots(config)).rejects.toMatchObject({ code: "widget_upstream_redirect_blocked" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("preserves Unix epoch timestamps for old snapshots and stale collections", () => {
    expect(snapshotCoverage(vector([...collection(), ...snapshot("docs", 0, 0)]), ["docs"], now).sources[0])
      .toMatchObject({ lastSuccess: 0, state: "critical" });
    expect(snapshotCoverage(vector(collection(now)), ["docs"], now)).toMatchObject({ collection: "stale", collectedAt: 0 });
  });
  it("marks rate limits and interrupted streams as retryable", async () => {
    const broken = new ReadableStream({ start(controller) { controller.error(new Error("synthetic reset")); } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 429 })).mockResolvedValueOnce(new Response(broken)));
    for (const code of ["widget_upstream_error", "widget_upstream_unreachable"]) {
      await expect(querySnapshots(config)).rejects.toMatchObject({ code, diagnostic: { retryable: true } });
    }
  });
  it("rejects oversized bodies, auth errors and unreachable monitoring", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response("z".repeat(512 * 1024 + 1)))
      .mockResolvedValueOnce(new Response("private diagnostic", { status: 403 })).mockRejectedValueOnce(new Error("private URL"));
    vi.stubGlobal("fetch", fetch);
    for (const code of ["widget_invalid_response", "widget_upstream_auth_failed", "widget_upstream_unreachable"]) {
      await expect(querySnapshots(config)).rejects.toMatchObject({ code });
    }
  });
});
