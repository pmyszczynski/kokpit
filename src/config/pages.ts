import type { DashboardPage, KokpitConfig } from "./schema";
import { generateUuid } from "./uuid";
import { uniqueCopyName } from "./duplicate";
import { isWidgetConfigReference, isWidgetSecretReference } from "@/widgets/secretReference";
import type { ClientSafeSettings } from "@/widgets/clientSafeSettings";

export function pagesOf(config: Pick<KokpitConfig, "pages">): DashboardPage[] {
  return config.pages ?? [{ id: "home", name: "Home" }];
}

export function selectPage(pages: DashboardPage[], id?: string) {
  return pages.find(p => p.id === id) ?? pages.find(p => p.default) ?? pages.find(p => p.id === "home")!;
}

const belongs = (id: string) => (item: {page?: string}) => (item.page ?? "home") === id;
function local<T extends {page?: string}>({page: _page, ...rest}: T) {
  return rest;
}

/** Present the existing grid with just its own groups and placements. */
export function pageSlice(config: ClientSafeSettings, page: DashboardPage): KokpitConfig {
  if (!config.pages) return config;
  return {
    ...config,
    layout: page.id === "home" ? config.layout : { ungrouped: page.ungrouped },
    groups: page.id === "home" ? config.groups : page.groups,
    service_tiles: config.service_tiles.filter(belongs(page.id)).map(local),
    bookmarks: config.bookmarks?.filter(belongs(page.id)).map(local),
  };
}

/** Merge an editor patch without replacing any sibling page's placements. */
export function pagePatch(config: ClientSafeSettings, id: string, patch: Partial<ClientSafeSettings>) {
  if (!config.pages) return patch;
  const merged = { ...patch };
  const keep = (item: {page?: string}) => !belongs(id)(item);
  const place = <T,>(item: T) => id === "home" ? item : { ...item, page: id };
  if (patch.service_tiles) merged.service_tiles = [...config.service_tiles.filter(keep), ...patch.service_tiles.map(place)];
  if (patch.bookmarks) merged.bookmarks = [...(config.bookmarks ?? []).filter(keep), ...patch.bookmarks.map(place)];
  if (patch.groups && id !== "home") {
    delete merged.groups;
    merged.pages = config.pages.map(p => p.id === id ? { ...p, groups: patch.groups } : p);
  }
  return merged;
}

function opaque(value: unknown): boolean {
  return isWidgetConfigReference(value) || isWidgetSecretReference(value) ||
    (!!value && typeof value === "object" && Object.values(value).some(opaque));
}

export function copyPage(config: ClientSafeSettings, source: DashboardPage) {
  const pages = pagesOf(config);
  const slice = pageSlice(config, source);
  if (slice.service_tiles.some(tile => opaque(tile.widget?.config))) {
    throw new Error("Cannot duplicate a protected tile configuration. Move the tile instead.");
  }
  const id = generateUuid();
  const copy = {
    id, name: uniqueCopyName(source.name.slice(0, 54), pages.map(p => p.name)),
    icon: source.icon, groups: slice.groups, ungrouped: slice.layout.ungrouped,
  };
  const bookmarks = [...config.bookmarks ?? []];
  for (const bookmark of slice.bookmarks ?? []) {
    bookmarks.push({ ...bookmark, page: id, name: uniqueCopyName(bookmark.name, bookmarks.map(b => b.name)) });
  }
  return {
    pages: [...pages, copy], bookmarks,
    service_tiles: [...config.service_tiles, ...slice.service_tiles.map(tile => ({
      ...tile, page: id, id: generateUuid(),
    }))],
  };
}

export function removePage(config: ClientSafeSettings, id: string) {
  if (id === "home") throw new Error("The base page is required.");
  return {
    pages: pagesOf(config).filter(p => p.id !== id),
    service_tiles: config.service_tiles.filter(t => t.page !== id),
    bookmarks: (config.bookmarks ?? []).filter(b => b.page !== id),
  };
}
