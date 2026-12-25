// Populate the widget registry server-side so widget configs can be
// validated (and size hints looked up) before rendering tiles.
import "@/integrations";
import { redirect } from "next/navigation";
import { getAuthorizedRenderSnapshot } from "@/config/authorizedRender";
import { configRevision } from "@/config/revision";
import { ConfigurationSnapshotBoundary } from "./ConfigurationSyncProvider";
import {
  DEFAULT_BOOKMARK_STYLE,
  resolveGroupOrder,
  resolveServiceSize,
} from "@/config/resolve";
import {
  serviceNameUniquenessKey,
  type BookmarkGroup,
  type Service,
  type Size,
} from "@/config/schema";
import { getWidgetSizeHints } from "@/widgets";
import { resolveTileWidget } from "@/widgets/tileWidget";
import BookmarkTile from "./BookmarkTile";
import CollapsibleGroup from "./CollapsibleGroup";
import { personalized, preferencesFor } from "@/auth/preferences";
import { pagesOf, pageSlice, selectPage } from "@/config/pages";
import Link from "./unsaved/GuardedLink";
import ServiceTile from "./ServiceTile";
import DashboardSurface from "./edit/DashboardSurface";
import EmptyDashboard from "./EmptyDashboard";

/**
 * Default tile size for a bookmark group without an explicit
 * `placement.size`:
 * - `list` → `tall` (vertical rows earn the second row)
 * - `icon-grid` → `normal` (icons pack many links into one cell)
 * - `compact` → `normal` (two text columns fit one cell)
 */
function resolveBookmarkSize(bookmark: BookmarkGroup): Size {
  if (bookmark.placement?.size) return bookmark.placement.size;
  const style = bookmark.style ?? DEFAULT_BOOKMARK_STYLE;
  return style === "list" ? "tall" : "normal";
}

function renderServiceTile({ service, tile }: { service: Service; tile: import("@/config/schema").ServiceTile }) {
  const hints = tile.widget
    ? getWidgetSizeHints(tile.widget.type)
    : undefined;
  return (
    <ServiceTile
      key={`tile:${tile.id}`}
      tileId={tile.id}
      serviceId={service.id}
      name={service.name}
      url={service.launch_url}
      statusStyle={service.statusStyle}
      icon={service.icon}
      description={service.description}
      widget={resolveTileWidget(tile.widget, service.integration?.config)}
      footprint={tile.footprint}
      size={resolveServiceSize(tile, hints?.preferredSize, hints?.minSize)}
    />
  );
}

function renderBookmarkTile(bookmark: BookmarkGroup) {
  return (
    <BookmarkTile
      key={`bookmark:${bookmark.name}`}
      name={bookmark.name}
      accent={bookmark.accent}
      variant={bookmark.style ?? DEFAULT_BOOKMARK_STYLE}
      size={resolveBookmarkSize(bookmark)}
      links={bookmark.links}
    />
  );
}

function TileGrid({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="dashboard-tile-grid">
      {children}
    </div>
  );
}

export default async function ServiceGrid({ requested, withEditor }: {requested?: string; withEditor?: boolean} = {}) {
  const access = await getAuthorizedRenderSnapshot();
  if (access.state === "denied") redirect("/login");
  if (access.state !== "allowed") {
    return <ConfigurationSnapshotBoundary revision={null}>{null}</ConfigurationSnapshotBoundary>;
  }
  const { snapshot } = access;
  const pages = pagesOf(snapshot.config);
  const values = access.access.id ? preferencesFor(access.access.id).values : {};
  const page = selectPage(pages, requested ?? values.start);
  const shared = pageSlice(snapshot.config, page);
  const visible = personalized(shared, values);
  const grid = <ConfigurationSnapshotBoundary revision={configRevision(snapshot.source)}>
    {pages.length > 1 && <nav aria-label="Dashboard pages" className="page-tabs">
      {pages.map(p => <Link key={p.id} href={`/?page=${p.id}`} prefetch={false}
        aria-current={page.id === p.id ? "page" : undefined}>
        <span aria-hidden="true">{p.icon}</span>{p.name}
      </Link>)}
    </nav>}
    {visible.service_tiles?.length === 0 && shared.service_tiles?.length > 0 && !visible.bookmarks?.length
      ? <p>All service tiles on this page are hidden. <Link href="/account">Customize my layout</Link></p>
      : renderGrid(visible, page.id)}
  </ConfigurationSnapshotBoundary>;
  // The shared editor must open on the same page even when the administrator
  // has chosen a personal start page. It receives no private tile overrides.
  return withEditor
    ? <DashboardSurface requested={page.id} owner={access.access.id}>{grid}</DashboardSurface>
    : grid;
}

function renderGrid(config: import("@/config/schema").KokpitConfig, pageId: string) {
  const serviceTiles = config.service_tiles ?? config.services.map((service, index) => ({
    id: service.id ?? `legacy-tile-${index}`,
    service_id: service.id ?? `legacy-service-${index}`,
    group: (service as Service).group,
    size: (service as Service).size,
    widget: (service as Service).widget,
  }));
  const normalizedServices = config.service_tiles ? config.services : config.services.map((service, index) => ({
    ...service,
    id: service.id ?? `legacy-service-${index}`,
    launch_url: service.launch_url ?? (service as Service).url,
  }));
  const services = serviceTiles.flatMap((tile) => {
    const service = normalizedServices.find((candidate) => candidate.id === tile.service_id);
    return service ? [{ service, tile }] : [];
  });
  const bookmarks = config.bookmarks ?? [];

  if (services.length === 0 && bookmarks.length === 0) {
    return <EmptyDashboard hasSavedServices={config.services.length > 0} />;
  }

  // Bucket services by normalized group key (matches resolveGroupOrder's
  // case-insensitive group matching).
  const ungrouped: typeof services = [];
  const servicesByGroup = new Map<string, typeof services>();
  for (const entry of services) {
    const groupName = entry.tile.group?.trim() ?? "";
    if (groupName === "") {
      ungrouped.push(entry);
      continue;
    }
    const key = serviceNameUniquenessKey(groupName);
    const existing = servicesByGroup.get(key) ?? [];
    existing.push(entry);
    servicesByGroup.set(key, existing);
  }

  // Bookmark groups: `placement.group` pins the tile into that group
  // (appended after the group's services); without it the tile goes to an
  // implicit "Bookmarks" section rendered after everything else.
  const looseBookmarks: BookmarkGroup[] = [];
  const bookmarksByGroup = new Map<string, BookmarkGroup[]>();
  for (const bookmark of bookmarks) {
    const groupName = bookmark.placement?.group?.trim() ?? "";
    if (groupName === "") {
      looseBookmarks.push(bookmark);
      continue;
    }
    const key = serviceNameUniquenessKey(groupName);
    const existing = bookmarksByGroup.get(key) ?? [];
    existing.push(bookmark);
    bookmarksByGroup.set(key, existing);
  }

  // Declared `groups:` order, auto-appended referenced groups, and the
  // implicit ungrouped section placed per `layout.ungrouped`.
  const sections = resolveGroupOrder({ ...config, service_tiles: serviceTiles });

  return (
    <>
      {sections.map((section) => {
        if (section.name === null) {
          // Implicit ungrouped section: bare tile grid, no header/collapse.
          return (
            <div key="__ungrouped__" className="dashboard-tile-grid">
              {ungrouped.map(renderServiceTile)}
            </div>
          );
        }

        const key = serviceNameUniquenessKey(section.name);
        const sectionServices = servicesByGroup.get(key) ?? [];
        const sectionBookmarks = bookmarksByGroup.get(key) ?? [];
        if (sectionServices.length === 0 && sectionBookmarks.length === 0) {
          // Declared group with no members yet — nothing to render in view mode.
          return null;
        }

        return (
          <CollapsibleGroup
            key={pageId + section.name} pageId={pageId}
            name={section.name}
            defaultCollapsed={section.collapsed}
          >
            <TileGrid>
              {sectionServices.map(renderServiceTile)}
              {sectionBookmarks.map(renderBookmarkTile)}
            </TileGrid>
          </CollapsibleGroup>
        );
      })}
      {looseBookmarks.length > 0 && (
        // Bookmarks without placement.group land in an implicit "Bookmarks"
        // section, always last — after the ungrouped section regardless of
        // layout.ungrouped.
        <CollapsibleGroup name="Bookmarks" pageId={pageId}>
          <TileGrid>{looseBookmarks.map(renderBookmarkTile)}</TileGrid>
        </CollapsibleGroup>
      )}
    </>
  );
}
