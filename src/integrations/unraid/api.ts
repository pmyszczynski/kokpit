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
  parityStatus: string | null;
  parityErrors: number | null;
  parityDate: string | null;
}

const count = z.number().int().nonnegative();
// Unraid serializes its Long capacity scalars as decimal strings. Older
// responses also use JSON numbers. Keep the resulting byte count exact.
const kilobytes = z.union([count, z.string().regex(/^[0-9]+$/).transform(Number)])
  .refine(value => Number.isSafeInteger(value * 1024), "Invalid kilobyte count");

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
      disks: z.array(
        z.object({
          type: z.string(),
          status: z.string().nullable(),
        })
      ),
    }),
    vars: z.object({
      mdNumDisks: count.nullish(),
      mdNumInvalid: count.nullish(),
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
    disks {
      type
      status
    }
  }
  vars {
    mdNumDisks
    mdNumInvalid
  }
}
`.trim();
}

const missingParityField = z.object({
  errors: z.array(z.object({
    message: z.string().regex(/^Cannot query field "parityCheckStatus" on type "Array"\./),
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
  // A partial inventory cannot establish an exact error count.
  const diskErrors = vars.mdNumInvalid ?? (!dataDisks.length || dataDisks.some(disk => !disk.status)
    ? null
    : dataDisks.filter(disk => disk.status !== "DISK_OK" && disk.status !== "DISK_NP").length);
  const parity = array.parityCheckStatus;

  return {
    arrayState: array.state,
    totalBytes: array.capacity.kilobytes.total * 1024,
    usedBytes: array.capacity.kilobytes.used * 1024,
    diskCount: vars.mdNumDisks ?? dataDisks.length,
    diskErrors,
    parityStatus: parity?.status ?? null,
    parityErrors: parity?.errors ?? null,
    parityDate: parity?.date ?? null,
  };
}
