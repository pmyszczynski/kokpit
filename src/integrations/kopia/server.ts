import { z } from "zod";
import { credentialFetch } from "@/integrations/shared/credentialFetch";
import { readBoundedBody, RequestBodyError } from "@/lib/requestBody";
import { WidgetFetchError } from "@/widgets/publicFetchError";
import { KopiaConfigSchema, sourceNames, type KopiaConfig, type KopiaData } from "./api";

const COLLECTED = "kopia_collection_timestamp_seconds";
const OK = "kopia_collection_success";
const PRESENT = "kopia_source_present";
const LAST = "kopia_last_snapshot_timestamp_seconds";
const COMPLETE = "kopia_last_snapshot_success";
const SUCCESS = "kopia_last_success_timestamp_seconds";
const vector = z.object({
  status: z.literal("success"),
  warnings: z.array(z.string()).max(0).optional(),
  isPartial: z.literal(false).optional(),
  data: z.object({ resultType: z.literal("vector"), result: z.array(z.object({
    metric: z.record(z.string(), z.string()), value: z.tuple([z.number(), z.string()]),
  })).max(8192) }),
});

function invalid() {
  return new WidgetFetchError("widget_invalid_response", { integration: "kopia", stage: "metrics", retryable: false });
}

export function snapshotCoverage(payload: unknown, names: string[], now: number): KopiaData {
  const parsed = vector.safeParse(payload);
  if (!parsed.success) throw invalid();
  const sources = new Map(names.map(name => [name, new Map<string, number>()]));
  const collector = new Map<string, number>();
  let identity: string | undefined;
  for (const { metric, value } of parsed.data.data.result) {
    const { __name__: name, source, ...labels } = metric;
    const global = name === COLLECTED || name === OK;
    const target = global ? collector : sources.get(source);
    if (!target || (!global && ![PRESENT, LAST, COMPLETE, SUCCESS].includes(name))) continue;
    const id = JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
    if ((identity !== undefined && identity !== id) || target.has(name) || (global && source !== undefined)) throw invalid();
    identity = id;
    const n = Number(value[1]);
    if (!/^\d+$/.test(value[1]) || !Number.isSafeInteger(n) ||
        ([OK, PRESENT, COMPLETE].includes(name) && n > 1)) throw invalid();
    target.set(name, n);
  }

  const at = collector.get(COLLECTED);
  const collectedAt = at !== undefined && at <= now ? at : null;
  const ok = collector.get(OK);
  const collection = collectedAt === null || ok === undefined ? "missing"
    : now - collectedAt > 1200 ? "stale" : ok === 0 ? "failed" : "fresh";
  return { collection, collectedAt, sources: names.map(name => {
    const row = sources.get(name)!;
    const empty = { name, lastSuccess: null, latestIncomplete: false };
    if (collection !== "fresh" || collectedAt === null) return { ...empty, state: "unknown" };
    if (row.get(PRESENT) === 0) return { ...empty, state: "missing" };
    const last = row.get(LAST);
    const complete = row.get(COMPLETE);
    if (row.get(PRESENT) !== 1 || last === undefined || last > collectedAt || complete === undefined) return { ...empty, state: "unknown" };
    const success = row.get(SUCCESS);
    if (success === undefined && complete === 0) return { ...empty, state: "no-success", latestIncomplete: true };
    if (success === undefined || success > last || (complete === 1 && success !== last)) return { ...empty, state: "unknown" };
    const age = now - success;
    return { name, lastSuccess: success, latestIncomplete: complete === 0,
      state: age > 48 * 3600 ? "critical" : age > 30 * 3600 ? "overdue" : "recent" };
  }) };
}

export async function querySnapshots(config: KopiaConfig, signal?: AbortSignal): Promise<KopiaData> {
  const { url, api_token, sources } = KopiaConfigSchema.parse(config);
  const base = url.endsWith("/") ? url : url + "/";
  const endpoint = new URL("api/v1/query", base);
  if (api_token && endpoint.protocol !== "https:") {
    throw new WidgetFetchError("widget_upstream_access_blocked", { integration: "kopia", stage: "transport", retryable: false });
  }
  // Restrict both metric names and source labels. Dots in source names are literal.
  const names = sourceNames(sources);
  const sourcePattern = names.map(name => name.replaceAll(".", "\\.")).join("|");
  const query = '{__name__=~"' + [COLLECTED, OK].join("|") + '"} or {__name__=~"' +
    [PRESENT, LAST, COMPLETE, SUCCESS].join("|") + '",source=~' + JSON.stringify(sourcePattern) + '}';
  let response: Response;
  try {
    response = await credentialFetch(base, endpoint, { method: "POST", signal, cache: "no-store",
      headers: { Accept: "application/json", ...(api_token ? { Authorization: "Bearer " + api_token } : {}) },
      body: new URLSearchParams({ query }),
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof WidgetFetchError) throw error;
    throw new WidgetFetchError("widget_upstream_unreachable", { integration: "kopia", stage: "connect", retryable: true });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new WidgetFetchError([401, 403].includes(response.status) ? "widget_upstream_auth_failed" : "widget_upstream_error",
      { integration: "kopia", stage: "query", upstreamStatus: response.status, retryable: response.status === 429 || response.status >= 500 });
  }
  let payload: unknown;
  try {
    const bytes = await readBoundedBody({ headers: response.headers, body: response.body,
      signal: signal ?? new AbortController().signal }, 512 * 1024);
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof RequestBodyError && error.status === 400) {
      throw new WidgetFetchError("widget_upstream_unreachable", { integration: "kopia", stage: "read", retryable: true });
    }
    throw invalid();
  }
  return snapshotCoverage(payload, names, Math.floor(Date.now() / 1000));
}
