import { z } from "zod";
import type { KokpitConfig } from "@/config/schema";
import { pagesOf } from "@/config/pages";
import { getDb } from "./db";
import { createHash } from "node:crypto";

const ids = z.array(z.uuid()).refine(a => new Set(a).size === a.length);
export const preferencesSchema = z.strictObject({
  start: z.string().max(64).optional(),
  hidden: ids.optional(),
  order: ids.optional(),
});
export type Preferences = z.infer<typeof preferencesSchema>;

export function preferencesFor(id: string) {
  const row = getDb().prepare("SELECT preferences FROM users WHERE id=? AND blocked=0").get(id) as {preferences:string|null} | undefined;
  const source = row?.preferences ?? "{}";
  const revision = createHash("sha256").update(id).update("\0").update(source).digest("hex");
  return { values: preferencesSchema.parse(JSON.parse(source)), revision };
}

export function savePreferences(id: string, session: string, revision: string | null, input: Preferences, config: KokpitConfig) {
  const tileIds = new Set(config.service_tiles.map(t => t.id));
  if ((input.start !== undefined && !pagesOf(config).some(p => p.id === input.start))
    || [...input.hidden ?? [], ...input.order ?? []].some(key => !tileIds.has(key))) return false;
  const db = getDb();
  return db.transaction(() => {
    if (preferencesFor(id).revision !== revision) return false;
    return db.prepare(`UPDATE users SET preferences=? WHERE id=? AND blocked=0
      AND EXISTS (SELECT 1 FROM sessions WHERE user_id=? AND id=?)`).run(JSON.stringify(input),id,id,session).changes === 1;
  }).immediate();
}

export function personalized(config: KokpitConfig, values: Preferences) {
  if (!values.hidden?.length && !values.order?.length) return config;
  const hidden = new Set(values.hidden);
  const position = new Map(values.order?.map((id,i) => [id,i]));
  const service_tiles = config.service_tiles.filter(t => !hidden.has(t.id)).sort((a,b) =>
    (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity));
  return {...config, service_tiles};
}

export function preferenceGroups(config: KokpitConfig, values: Preferences) {
  const ordered = personalized(config, {order:values.order});
  const services = new Map(config.services.map(s => [s.id,s.name]));
  const groups = new Map<string,{name:string; tiles:{id:string;name:string}[]}>();
  for (const page of pagesOf(config)) {
    for (const tile of ordered.service_tiles) {
      if ((tile.page ?? "home") !== page.id) continue;
      const group = tile.group?.trim();
      const key = JSON.stringify([page.id,group?.toLowerCase() || ""]);
      const entry = groups.get(key) ?? {name:group ? page.name + " / " + group : page.name,tiles:[]};
      entry.tiles.push({id:tile.id,name:services.get(tile.service_id)!});
      groups.set(key,entry);
    }
  }
  return Array.from(groups.values());
}
