import { z } from "zod";
import { credentialFetch } from "../shared/credentialFetch";

export interface UnraidConfig {
  url: string;
  api_key: string;
}

export const UnraidConfigSchema = z.object({
  url: z.string().url(),
  api_key: z.string().min(1),
});

export interface UnraidStats {
  arrayState: string;
  totalBytes: number;
  usedBytes: number;
  diskCount: number;
  diskErrors: number | null;
  memberHealth: "ok" | "attention" | "unknown";
  parityStatus: string | null;
  parityErrors: number | null;
  parityDate: string | null;
}

const count = z.number().int().nonnegative();
// Unraid serializes its Long capacity scalars as decimal strings. Older
// responses also use JSON numbers. Keep the resulting byte count exact.
const kilobytes = z.union([count, z.string().regex(/^[0-9]+$/).transform(Number)])
  .refine(value => Number.isSafeInteger(value * 1024), "Invalid kilobyte count");

// GraphQL BigInt may arrive as a decimal string or JSON number. Unusable
// counters must not suppress the independent array and member status.
const ioCounter = z.union([count, z.string().regex(/^[0-9]+$/).transform(Number)])
  .refine(Number.isSafeInteger).nullable().catch(null);

const member = z.object({
  type: z.string(),
  idx: count.nullish(),
  status: z.string().nullable(),
  numErrors: ioCounter,
});

const UnraidResponseSchema = z.object({
  data: z.object({
    array: z.object({
      state: z.string(),
      capacity: z.object({
        kilobytes: z.object({
          total: kilobytes,
          used: kilobytes,
        }),
      }),
      parityCheckStatus: z.object({
        status: z.string().min(1),
        errors: count.nullable(),
        date: z.string().nullable(),
      }).nullish(),
      disks: z.array(member),
      parities: z.array(member).nullish(),
    }),
    vars: z.object({
      mdNumDisks: count.nullish(),
      mdNumMissing: count.nullish(),
      mdNumDisabled: count.nullish(),
    }),
  }),
});

function statsQuery(includeParity: boolean) {
  return `
query KokpitStats {
  array {
    state
    capacity {
      kilobytes { total used }
    }
    ${includeParity ? "parityCheckStatus { status errors date }" : ""}
    disks { idx type status numErrors }
    parities { idx type status numErrors }
  }
  vars {
    mdNumDisks
    mdNumMissing
    mdNumDisabled
  }
}
`.trim();
}

const missingParityField = z.object({
  errors: z.array(z.object({
    message: z.string().regex(/^Cannot query field "parityCheckStatus" on type "(?:Array|UnraidArray)"\./),
    extensions: z.object({ code: z.literal("GRAPHQL_VALIDATION_FAILED") }),
  })).length(1),
});

async function requestStats(
  config: UnraidConfig,
  includeParity: boolean,
  signal?: AbortSignal
) {
  const base = config.url.endsWith("/") ? config.url : `${config.url}/`;
  const url = new URL("graphql", base).toString();

  const response = await credentialFetch(config.url, url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.api_key,
    },
    body: JSON.stringify({ query: statsQuery(includeParity) }),
    signal,
  });

  if (!response.ok && response.status !== 400) {
    throw new Error(`Unraid responded with ${response.status}`);
  }

  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    if (!response.ok) throw new Error(`Unraid responded with ${response.status}`);
    throw new Error("Unraid returned invalid JSON from the GraphQL endpoint.");
  }

  return { raw, response };
}

export async function fetchStats(config: UnraidConfig, signal?: AbortSignal): Promise<UnraidStats> {
  let { raw, response } = await requestStats(config, true, signal);
  // Older schemas can still supply storage statistics. Retry only when
  // validation rejected that one optional selection before execution.
  if (missingParityField.safeParse(raw).success) {
    ({ raw, response } = await requestStats(config, false, signal));
  }
  if (!response.ok) throw new Error(`Unraid responded with ${response.status}`);

  if (
    raw !== null &&
    typeof raw === "object" &&
    "errors" in raw &&
    Array.isArray((raw as { errors: unknown }).errors) &&
    (raw as { errors: unknown[] }).errors.length > 0
  ) {
    const messages = (raw as { errors: Array<{ message?: string }> }).errors
      .map((e) => e.message ?? "unknown error")
      .join("; ");
    throw new Error(`Unraid returned GraphQL errors: ${messages}`);
  }

  const parsed = UnraidResponseSchema.parse(raw);
  const { array, vars } = parsed.data;

  const dataDisks = array.disks.filter(disk => disk.type.toUpperCase() === "DATA");
  // Unraid returns device-backed DATA and PARITY in separate lists. Empty
  // optional slots do not belong to either list; missing assigned devices
  // can also be omitted by the resolver.
  const parityDisks = array.parities?.filter(disk => disk.type.toUpperCase() === "PARITY") ?? [];
  const members = [...dataDisks, ...parityDisks];
  const missing = (vars.mdNumMissing ?? 0) > 0;
  const incomplete = !array.parities || !members.length || missing ||
    vars.mdNumDisks !== members.length ||
    members.some(disk => disk.idx == null) ||
    new Set(members.map(disk => disk.idx)).size !== members.length;

  const unhealthy = members.some(({ status }) =>
    status != null && !["DISK_OK", "DISK_OK_STANDBY", "STANDBY"].includes(status));
  const absentDisabled = vars.mdNumDisks != null && vars.mdNumDisks > members.length &&
    (vars.mdNumDisabled ?? 0) > 0;
  const memberHealth = missing || absentDisabled || unhealthy ? "attention"
    : incomplete || members.some(disk => !disk.status) ? "unknown" : "ok";
  let diskErrors: number | null = incomplete ? null : 0;
  for (const member of members) {
    if (diskErrors === null || member.numErrors == null ||
        !Number.isSafeInteger(diskErrors + member.numErrors)) {
      diskErrors = null;
      break;
    }
    diskErrors += member.numErrors;
  }
  const parity = array.parityCheckStatus;

  return {
    arrayState: array.state,
    totalBytes: array.capacity.kilobytes.total * 1024,
    usedBytes: array.capacity.kilobytes.used * 1024,
    diskCount: vars.mdNumDisks ?? dataDisks.length,
    diskErrors,
    memberHealth,
    parityStatus: parity?.status ?? null,
    parityErrors: parity?.errors ?? null,
    parityDate: parity?.date ?? null,
  };
}
