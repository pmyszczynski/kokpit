import { z } from "zod";
import { parseHttpUrl } from "@/integrations/shared/httpUrl";

export function sourceNames(value: string): string[] {
  return value.split(",").map(name => name.trim());
}

export const KopiaConfigSchema = z.object({
  url: z.string().trim().max(2048).refine(value =>
    !!parseHttpUrl(value) && !/[?#]/.test(value), "Enter a monitoring HTTP(S) base URL without credentials, query or fragment"),
  sources: z.string().max(2048).refine(value => {
    const names = sourceNames(value);
    return names.length <= 32 && names.every(name => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(name))
      && new Set(names).size === names.length;
  }, "Enter 1–32 unique, comma-separated source labels"),
  api_token: z.string().trim().max(4096).regex(/^[\x21-\x7e]*$/).optional(),
});

export type KopiaConfig = z.infer<typeof KopiaConfigSchema>;
export type Collection = "fresh" | "failed" | "stale" | "missing";
export type Snapshot = "recent" | "overdue" | "critical" | "missing" | "no-success" | "unknown";
export interface KopiaData {
  collection: Collection;
  collectedAt: number | null;
  sources: { name: string; state: Snapshot; lastSuccess: number | null; latestIncomplete: boolean }[];
}

export async function fetchKopia(config: KopiaConfig, signal?: AbortSignal): Promise<KopiaData> {
  if (typeof window === "undefined") {
    const { querySnapshots } = await import("./server");
    return querySnapshots(config, signal);
  }
  throw new Error("Snapshot metadata is fetched server-side");
}
