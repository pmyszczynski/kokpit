import { registerIntegration, registerWidget, type WidgetConfigField, type WidgetProps } from "@/widgets";
import { WidgetBody, WidgetList, WidgetListItem, WidgetStaleNotice, WidgetState } from "@/widgets/ui";
import { fetchKopia, KopiaConfigSchema, type KopiaData, type KopiaConfig } from "./api";

const collectorText = { fresh: "Collection current", failed: "Collection failed", stale: "Collection stale", missing: "Collection unknown" };
const snapshotText = { recent: "Recent", overdue: "Over 30 hours old", critical: "Over 48 hours old",
  missing: "No catalogued snapshot", "no-success": "No recorded successful snapshot", unknown: "Snapshot data unavailable" };

function utc(seconds: number) {
  return new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export function KopiaWidget({ data, loading, error }: WidgetProps<KopiaData>) {
  if (!data) return <WidgetBody centered><WidgetState state={loading ? "loading" : error ? "error" : "empty"}>{loading ? undefined : error ?? "No snapshot data"}</WidgetState></WidgetBody>;
  const current = data.collection === "fresh";
  const recent = data.sources.filter(source => source.state === "recent").length;
  return <WidgetBody aria-label="Kopia local snapshots" reserveNotice notice={<WidgetStaleNotice error={error} />}>
    <WidgetList label="Configured snapshot sources" summary={{ primary: collectorText[data.collection],
      secondary: current ? recent + "/" + data.sources.length + " recent" : "Coverage unknown" }}>
      {current ? data.sources.map(source => <WidgetListItem key={source.name} title={source.name} wrapSecondary
        secondary={[snapshotText[source.state], source.lastSuccess !== null && "Last success: " + utc(source.lastSuccess),
          source.latestIncomplete && "Latest saved snapshot incomplete or has errors"].filter(Boolean).join(" · ")} />)
        : <WidgetListItem title={data.collectedAt !== null ? "Last collection: " + utc(data.collectedAt) : "Collection time unavailable"}
          secondary="A current, successful collection is required to assess snapshot coverage." wrapSecondary />}
    </WidgetList>
  </WidgetBody>;
}

const fields: WidgetConfigField[] = [
  { key: "url", type: "url", label: "Monitoring base URL", required: true, description: "Final Prometheus-compatible read endpoint reachable by Kokpit, including any tenant prefix. Kokpit appends /api/v1/query." },
  { key: "sources", type: "text", label: "Expected source labels", required: true, placeholder: "documents, projects", description: "Enter the exact comma-separated source labels from one local snapshot collector." },
  { key: "api_token", type: "password", label: "Monitoring read token", description: "Optional HTTPS bearer token for read-only queries. Leave empty for a private monitoring endpoint without authentication." },
];

registerIntegration<KopiaConfig>({ id: "kopia", connectionSchema: KopiaConfigSchema, connectionFields: fields, credentialScopeFields: ["url"] });
registerWidget<KopiaConfig, KopiaData>({
  id: "kopia-snapshots", name: "Kopia Snapshots", integrationType: "kopia", configSchema: KopiaConfigSchema,
  component: KopiaWidget, fetchData: fetchKopia, refreshInterval: 60_000, preferredSize: "tall",
  minSize: "tall", sharedUI: true, compactHeader: true, configFields: fields, optionFields: [], credentialScopeFields: ["url"],
  supportedFootprints: [{ label: "Default", columnSpan: 3, rowSpan: 4 }],
  footprintDescription: "Default (3×4) shows collection status and a scrolling list of expected sources with their last successful local snapshot time.",
  serviceEditorPreset: { defaultName: "Kopia", defaultIconUrl: "" },
  setupGuide: {
    title: "Connect Kopia snapshot monitoring", summary: "Show recorded successful local snapshots for an explicit list of sources.",
    requirement: "Requires a Prometheus-compatible reader with the six collector gauges documented in the README.",
    steps: [
      { title: "Choose the monitoring endpoint", description: "Enter its base URL and any tenant prefix. Supply a monitoring read token only if required, over HTTPS." },
      { title: "Choose sources", description: "Enter the exact labels expected from one collector. Save the configuration and check collection status and the row for each source." },
    ],
    troubleshooting: [
      { title: "Coverage unknown", description: "Check the collector result and timestamp. A collection older than 20 minutes cannot establish current coverage. Multiple matching collectors require an isolated monitoring view." },
      { title: "A snapshot is missing or old", description: "Compare the source label with the collector and inspect Kopia's job history separately. A failed attempt may leave no snapshot. Off-site replication and restores need separate evidence." },
    ],
    documentationUrl: "https://prometheus.io/docs/prometheus/latest/querying/api/#instant-queries",
  },
});
