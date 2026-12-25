"use client";

// Edit-mode dashboard render (Work Package B2): the B1 static mirror of
// ServiceGrid made drag-reorderable with dnd-kit. All mutations flow through
// the B1 setters (setServices/setBookmarks/setGroups) so dirty tracking + save
// keep working; the pure array logic lives in @/config/reorder and is unit
// tested there. View mode (ServiceGrid) is untouched — this is additive.
//
// DnD model (kept deliberately simple + predictable):
//  - Tiles: one SortableContext per section; each section grid is a droppable
//    container. Dragging a tile reorders within its section, or moves it into
//    another section (reassigning service.group / bookmark.placement.group).
//    Dropping in the ungrouped services grid or the implicit Bookmarks section
//    clears the group (null container).
//  - Groups: only DECLARED groups (config.groups) get a header drag handle and
//    reorder among themselves via the groups array. Undeclared/auto-appended
//    groups and the pinned ungrouped/Bookmarks sections are NOT draggable and
//    stay where resolveGroupOrder + layout.ungrouped place them.
//  - Sensors: PointerSensor with an 8px activation distance (taps/scrolls on
//    touch never start a drag) + KeyboardSensor (full keyboard DnD for free).
import "@/integrations";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  DEFAULT_BOOKMARK_STYLE,
  resolveGroupOrder,
  resolveServiceSize,
} from "@/config/resolve";
import {
  BOOKMARKS_CONTAINER_ID,
  BOOKMARK_TILE_PREFIX,
  SERVICE_TILE_PREFIX,
  UNGROUPED_CONTAINER_ID,
  bookmarkTileId,
  groupContainerId,
  groupSortableId,
  moveBookmarkToGroup,
  moveServiceByIdentityToGroup,
  reorderGroups,
  serviceTileId,
} from "@/config/reorder";
import {
  serviceNameUniquenessKey,
  type BookmarkGroup,
  type KokpitConfig,
  type Service,
  type Size,
  widgetIntegrationRequirement,
} from "@/config/schema";
import {
  declareGroup,
  deleteGroupPatch,
  renameGroupPatch,
} from "@/config/groupCascade";
import { duplicateBookmark, duplicateService } from "@/config/duplicate";
import { useEditMode } from "./EditModeProvider";
import { dashboardCollisionDetection, dashboardKeyboardCoordinates } from "./dragCollision";
import { projectLegacyServices } from "./serviceFormProjection";
import { getWidget, getWidgetSizeHints } from "@/widgets";
import { resolveTileWidget } from "@/widgets/tileWidget";
import BookmarkTile from "../BookmarkTile";
import CollapsibleGroup, { migrateGroupCollapseKey, useGroupKeyPrefix } from "../CollapsibleGroup";
import ServiceTile from "../ServiceTile";
import ServiceForm from "../ServiceForm";
import BookmarkGroupForm from "../BookmarkGroupForm";
import { useDraftRecovery } from "../unsaved/UnsavedChangesProvider";
import AddTilePicker, { type AddChoice } from "./AddTilePicker";
import { BookmarkTileMenu, GroupKebab, ServiceTileMenu } from "./tileMenus";

function resolveBookmarkSize(bookmark: BookmarkGroup): Size {
  if (bookmark.placement?.size) return bookmark.placement.size;
  const style = bookmark.style ?? DEFAULT_BOOKMARK_STYLE;
  return style === "list" ? "tall" : "normal";
}

function serviceTileProps(service: Service) {
  const hints = service.widget
    ? getWidgetSizeHints(service.widget.type)
    : undefined;
  return {
    serviceId: service.id,
    tileId: service.tileId,
    name: service.name,
    url: service.url,
    statusStyle: service.statusStyle,
    icon: service.icon,
    description: service.description,
    widget: resolveTileWidget(service.widget, service.integration?.config, {
      normalizeSecretReferences: true,
      normalizeOpaqueConfigReference: true,
    }),
    size: resolveServiceSize(service, hints?.preferredSize, hints?.minSize),
    footprint: service.footprint,
  };
}

// ---- dnd data payloads carried on each draggable/droppable ----

interface TileData {
  type: "tile";
  kind: "service" | "bookmark";
  name: string;
  identity: string;
  containerId: string;
}
interface ContainerData {
  type: "container";
  containerId: string;
}
interface GroupData {
  type: "group";
  name: string;
}

interface ContainerInfo {
  id: string;
  /** Display group name to assign on drop; null = clear group. */
  group: string | null;
  serviceIds: string[];
  bookmarkNames: string[];
}

// ---- sortable/droppable subcomponents ----

function SortableServiceTile({
  service,
  containerId,
  kebab,
}: {
  service: Service;
  containerId: string;
  kebab?: React.ReactNode;
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: serviceTileId(service.tileId ?? service.id ?? service.name),
    data: {
      type: "tile",
      kind: "service",
      name: service.name,
      identity: service.tileId ?? service.id ?? service.name,
      containerId,
    } satisfies TileData,
  });
  return (
    <ServiceTile
      {...serviceTileProps(service)}
      preview
      kebab={kebab}
      drag={{
        nodeRef: setNodeRef,
        handleRef: setActivatorNodeRef,
        style: { transform: CSS.Translate.toString(transform), transition },
        attributes: attributes as unknown as Record<string, unknown>,
        listeners,
        dragging: isDragging,
        label: `Reorder ${service.name}`,
      }}
    />
  );
}

function SortableBookmarkTile({
  bookmark,
  containerId,
  kebab,
}: {
  bookmark: BookmarkGroup;
  containerId: string;
  kebab?: React.ReactNode;
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: bookmarkTileId(bookmark.name),
    data: {
      type: "tile",
      kind: "bookmark",
      name: bookmark.name,
      identity: bookmark.name,
      containerId,
    } satisfies TileData,
  });
  return (
    <BookmarkTile
      name={bookmark.name}
      accent={bookmark.accent}
      variant={bookmark.style ?? DEFAULT_BOOKMARK_STYLE}
      size={resolveBookmarkSize(bookmark)}
      links={bookmark.links}
      kebab={kebab}
      drag={{
        nodeRef: setNodeRef,
        handleRef: setActivatorNodeRef,
        style: { transform: CSS.Translate.toString(transform), transition },
        attributes: attributes as unknown as Record<string, unknown>,
        listeners,
        dragging: isDragging,
        label: `Reorder ${bookmark.name}`,
      }}
    />
  );
}

function DroppableTileGrid({
  containerId,
  itemIds,
  activeIsTile,
  children,
}: {
  containerId: string;
  itemIds: string[];
  activeIsTile: boolean;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: containerId,
    data: { type: "container", containerId } satisfies ContainerData,
  });
  const className =
    "dashboard-tile-grid" +
    (isOver && activeIsTile ? " dashboard-tile-grid--drop-active" : "");
  return (
    <SortableContext items={itemIds} strategy={rectSortingStrategy}>
      <div ref={setNodeRef} className={className}>
        {children}
      </div>
    </SortableContext>
  );
}

function AddTileButton({
  group,
  empty,
  onClick,
}: {
  group: string | null;
  empty: boolean;
  onClick: () => void;
}) {
  const descriptionId = useId();
  return (
    <button
      type="button"
      className={`dashboard-add-tile${empty ? " dashboard-add-tile--empty" : ""}`}
      aria-label={group ? `Add tile to ${group}` : "Add tile"}
      aria-describedby={empty ? descriptionId : undefined}
      onClick={onClick}
    >
      <span className="dashboard-add-tile__plus" aria-hidden="true">+</span>
      <span className="dashboard-add-tile__copy">
        <span className="dashboard-add-tile__label">Add tile</span>
        {empty && <span id={descriptionId} className="dashboard-add-tile__hint">This group is empty</span>}
      </span>
    </button>
  );
}

function SortableGroupSection({
  name,
  collapsed,
  pageId,
  headerActions,
  children,
}: {
  name: string;
  collapsed?: boolean;
  pageId?: string;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: groupSortableId(name),
    data: { type: "group", name } satisfies GroupData,
  });
  return (
    <CollapsibleGroup
      name={name} pageId={pageId}
      defaultCollapsed={collapsed}
      headerActions={headerActions}
      drag={{
        nodeRef: setNodeRef,
        handleRef: setActivatorNodeRef,
        style: { transform: CSS.Translate.toString(transform), transition },
        attributes: attributes as unknown as Record<string, unknown>,
        listeners,
        dragging: isDragging,
      }}
    >
      {children}
    </CollapsibleGroup>
  );
}

// ---- target-index resolution from a drop (kept in the component; the pure
// array mutation lives in @/config/reorder) ----

function keyEq(a: string, b: string): boolean {
  return serviceNameUniquenessKey(a) === serviceNameUniquenessKey(b);
}

/**
 * 0-based position among the target container's same-kind tiles where the
 * moving tile should land, expressed WITHOUT the moving item (moveX ToGroup's
 * contract). Handles: append (dropped on container background or a
 * different-kind tile), same-container reorder (arrayMove, direction-safe),
 * and cross-container insert-before-over.
 */
function computeTargetIndex(
  list: string[],
  movingIdentity: string,
  overData: TileData | ContainerData | undefined,
  sameContainer: boolean,
  kind: "service" | "bookmark"
): number {
  const sameItem = (value: string, identity: string) =>
    kind === "service" ? value === identity : keyEq(value, identity);
  const withoutMoving = list.filter((value) => !sameItem(value, movingIdentity));
  if (!overData || overData.type === "container") return withoutMoving.length;
  if (overData.kind !== kind) return withoutMoving.length;

  if (sameContainer) {
    const oldIdx = list.findIndex((value) => sameItem(value, movingIdentity));
    const newIdx = list.findIndex((value) => sameItem(value, overData.identity));
    if (oldIdx === -1 || newIdx === -1) return withoutMoving.length;
    const reordered = arrayMove(list, oldIdx, newIdx);
    return reordered.findIndex((value) => sameItem(value, movingIdentity));
  }
  const overIdx = withoutMoving.findIndex((value) => sameItem(value, overData.identity));
  return overIdx === -1 ? withoutMoving.length : overIdx;
}

// Which edit dialog (if any) is mounted. `group` is the target section an
// add-flow was launched from (null = ungrouped / no placement).
type ActiveDialog =
  | { kind: "service-edit"; id: string; focusWidget?: boolean }
  | { kind: "service-add"; group: string | null; preset?: string }
  | { kind: "bookmark-edit"; name: string }
  | { kind: "bookmark-add"; group: string | null }
  | { kind: "add-picker"; group: string | null }
  | null;

export default function EditableServiceGrid({
  config, pageId = "home", allBookmarks, allTiles,
}: {
  allBookmarks?: BookmarkGroup[];
  allTiles?: KokpitConfig["service_tiles"];
  pageId?: string;
  config: KokpitConfig;
}) {
  const {
    setServices,
    setGroups,
    setBookmarks,
    updateDraft,
    pendingEditService,
    clearPendingEditService,
    pendingAddTile,
    clearPendingTileAdd,
    baseRevision,
    recoveryResetVersion,
  } = useEditMode();
  const groupPrefix = useGroupKeyPrefix(pageId);
  const services = useMemo(
    () => projectLegacyServices(config.services, config.service_tiles),
    [config.services, config.service_tiles]
  );
  const bookmarks = useMemo(() => config.bookmarks ?? [], [config.bookmarks]);
  const declaredGroups = useMemo(() => config.groups ?? [], [config.groups]);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ActiveDialog>(null);
  const recovery = useDraftRecovery("dashboard-dialog", baseRevision, dialog,
    dialog !== null && dialog.kind !== "add-picker", (saved) => setDialog(saved), false);
  const lastRecoveryReset = useRef(recoveryResetVersion);
  useLayoutEffect(() => {
    if (lastRecoveryReset.current === recoveryResetVersion) return;
    lastRecoveryReset.current = recoveryResetVersion;
    recovery.dismiss();
    setDialog(null);
  }, [recoveryResetVersion, recovery]);

  // A view-mode affordance (the broken-widget badge) can ask for a service's
  // edit dialog before this grid exists; the request waits in the provider
  // until we mount. Honour it once, then clear it — including when it names a
  // service that is no longer in the draft, so it can't linger.
  useEffect(() => {
    if (!pendingEditService) return;
    const pending = typeof pendingEditService === "string"
      ? { name: pendingEditService }
      : pendingEditService;
    const service =
      (pending.tileId != null
        ? services.find((candidate) => candidate.tileId === pending.tileId)
        : undefined) ??
      (pending.serviceId != null
        ? services.find((candidate) => candidate.id === pending.serviceId)
        : undefined) ??
      (pending.tileId == null && pending.serviceId == null
        ? services.find((candidate) => keyEq(candidate.name, pending.name))
        : undefined);
    // Seeded from the broken-widget badge (not the kebab's Edit item): focus
    // the Widget section so the Zod error is right where the user lands.
    if (service)
      setDialog({ kind: "service-edit", id: service.tileId ?? service.id!, focusWidget: true });
    clearPendingEditService();
  }, [pendingEditService, services, clearPendingEditService]);

  useEffect(() => {
    if (!pendingAddTile) return;
    setDialog({ kind: pendingAddTile === "service" ? "service-add" : "add-picker", group: null });
    clearPendingTileAdd();
  }, [pendingAddTile, clearPendingTileAdd]);

  // Group names (declared + auto-appended), de-duped, for the forms' pickers.
  const knownGroupNames = useMemo(() => {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const g of resolveGroupOrder(config)) {
      if (g.name === null) continue;
      const k = serviceNameUniquenessKey(g.name);
      if (seen.has(k)) continue;
      seen.add(k);
      names.push(g.name);
    }
    return names;
  }, [config]);

  // ---- B3 staged mutations (all via the B1 setters / updateDraft) ----

  const handleServiceEditSave = useCallback(
    (id: string, tileId: string | undefined, updated: Service) =>
      setServices(
        services.map((s) => s.id !== id ? s : {
          ...updated,
          id: s.id,
          tileId: s.tileId,
          editorIntegrationConfig: s.editorIntegrationConfig,
          editorTileWidgetConfig: s.editorTileWidgetConfig,
          ...(s.tileId !== tileId ? { group: s.group, size: s.size, footprint: s.footprint, widget: s.widget } : {}),
        })
      ),
    [services, setServices]
  );

  const handleServiceAddSave = useCallback(
    // The form seeds the launch section via `initialGroup` and returns the
    // user's final choice as `created.group` (undefined when they cleared it),
    // so append as-is — never re-impose the launch group over a cleared field.
    (created: Service) => setServices([...services, created]),
    [services, setServices]
  );

  const handleServiceDuplicate = useCallback(
    (id: string) => setServices(duplicateService(services, id)),
    [services, setServices]
  );

  const handleServiceRemove = useCallback(
    (identity: string) => {
      const target = services.find((service) => (service.tileId ?? service.id) === identity);
      if (!target?.tileId) {
        setServices(services.filter((service) => service.id !== identity));
        return;
      }
      const serviceTiles = config.service_tiles.filter((tile) => tile.id !== target.tileId);
      updateDraft({
        service_tiles: serviceTiles,
      });
    },
    [services, config.service_tiles, setServices, updateDraft]
  );

  const handleServiceFootprint = useCallback(
    (id: string, footprint: { columnSpan: number; rowSpan: number }) =>
      setServices(
        services.map((s) => ((s.tileId ?? s.id) === id ? { ...s, footprint } : s))
      ),
    [services, setServices]
  );

  const handleBookmarkEditSave = useCallback(
    (originalName: string, updated: BookmarkGroup) =>
      setBookmarks(
        bookmarks.map((b) => (keyEq(b.name, originalName) ? updated : b))
      ),
    [bookmarks, setBookmarks]
  );

  const handleBookmarkAddSave = useCallback(
    // Same contract as handleServiceAddSave: respect the form's returned
    // `placement.group` (including a cleared/undefined one), don't re-impose
    // the launch group.
    (created: BookmarkGroup) => setBookmarks([...bookmarks, created]),
    [bookmarks, setBookmarks]
  );

  const handleBookmarkDuplicate = useCallback(
    (name: string) => setBookmarks(duplicateBookmark(bookmarks, name, allBookmarks)),
    [bookmarks, setBookmarks, allBookmarks]
  );

  const handleBookmarkRemove = useCallback(
    (name: string) => setBookmarks(bookmarks.filter((b) => !keyEq(b.name, name))),
    [bookmarks, setBookmarks]
  );

  const handleGroupRename = useCallback(
    (oldName: string, newName: string): boolean => {
      const oldKey = serviceNameUniquenessKey(oldName);
      const newKey = serviceNameUniquenessKey(newName);
      if (newKey === "") return false;
      // Reject a collision with ANOTHER declared group (case-insensitive).
      if (
        newKey !== oldKey &&
        declaredGroups.some((g) => serviceNameUniquenessKey(g.name) === newKey)
      ) {
        return false;
      }
      const patch = renameGroupPatch(
        { groups: declaredGroups, service_tiles: config.service_tiles, bookmarks },
        oldName,
        newName
      );
      if (Object.keys(patch).length > 0) updateDraft(patch);
      migrateGroupCollapseKey(oldName, newName, groupPrefix);
      return true;
    },
    [declaredGroups, config.service_tiles, bookmarks, updateDraft, groupPrefix]
  );

  const handleGroupDelete = useCallback(
    (name: string) => {
      const patch = deleteGroupPatch(
        { groups: declaredGroups, service_tiles: config.service_tiles, bookmarks },
        name
      );
      if (Object.keys(patch).length > 0) updateDraft(patch);
    },
    [declaredGroups, config.service_tiles, bookmarks, updateDraft]
  );

  const handleGroupDeclare = useCallback(
    (name: string) => setGroups(declareGroup(declaredGroups, name)),
    [declaredGroups, setGroups]
  );

  const buildGroupKebab = useCallback(
    (name: string, declared: boolean) => (
      <GroupKebab
        name={name}
        declared={declared}
        onRename={handleGroupRename}
        onDelete={() => handleGroupDelete(name)}
        onAddService={() => setDialog({ kind: "service-add", group: name })}
        onDeclare={() => handleGroupDeclare(name)}
      />
    ),
    [handleGroupRename, handleGroupDelete, handleGroupDeclare]
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: dashboardKeyboardCoordinates,
    })
  );

  // Bucket services + bookmarks by normalized group key (matches ServiceGrid).
  const layout = useMemo(() => {
    const ungrouped: Service[] = [];
    const servicesByGroup = new Map<string, Service[]>();
    for (const service of services) {
      const groupName = (service as Service).group?.trim() ?? "";
      if (groupName === "") {
        ungrouped.push(service);
        continue;
      }
      const key = serviceNameUniquenessKey(groupName);
      const bucket = servicesByGroup.get(key) ?? [];
      bucket.push(service);
      servicesByGroup.set(key, bucket);
    }

    const looseBookmarks: BookmarkGroup[] = [];
    const bookmarksByGroup = new Map<string, BookmarkGroup[]>();
    for (const bookmark of bookmarks) {
      const groupName = bookmark.placement?.group?.trim() ?? "";
      if (groupName === "") {
        looseBookmarks.push(bookmark);
        continue;
      }
      const key = serviceNameUniquenessKey(groupName);
      const bucket = bookmarksByGroup.get(key) ?? [];
      bucket.push(bookmark);
      bookmarksByGroup.set(key, bucket);
    }

    const sections = resolveGroupOrder(config);
    const declaredKeys = new Set(
      declaredGroups.map((g) => serviceNameUniquenessKey(g.name))
    );

    // containerId -> what to assign on drop + current same-kind ordering.
    const containerById = new Map<string, ContainerInfo>();
    const register = (
      id: string,
      group: string | null,
      svc: Service[],
      bms: BookmarkGroup[]
    ) => {
      containerById.set(id, {
        id,
        group,
        serviceIds: svc.map((s) => s.tileId ?? s.id ?? s.name),
        bookmarkNames: bms.map((b) => b.name),
      });
    };
    register(UNGROUPED_CONTAINER_ID, null, ungrouped, []);
    register(BOOKMARKS_CONTAINER_ID, null, [], looseBookmarks);
    for (const section of sections) {
      if (section.name === null) continue;
      const key = serviceNameUniquenessKey(section.name);
      register(
        groupContainerId(section.name),
        section.name,
        servicesByGroup.get(key) ?? [],
        bookmarksByGroup.get(key) ?? []
      );
    }

    return {
      ungrouped,
      servicesByGroup,
      looseBookmarks,
      bookmarksByGroup,
      sections,
      declaredKeys,
      containerById,
      declaredSortableIds: sections
        .filter((s) => s.name !== null && declaredKeys.has(serviceNameUniquenessKey(s.name)))
        .map((s) => groupSortableId(s.name as string)),
    };
  }, [config, services, bookmarks, declaredGroups]);

  const activeIsTile =
    activeId != null &&
    (activeId.startsWith(SERVICE_TILE_PREFIX) ||
      activeId.startsWith(BOOKMARK_TILE_PREFIX));

  const onDragStart = useCallback((event: DragStartEvent) => {
    setActiveId(String(event.active.id));
  }, []);

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveId(null);
      const { active, over } = event;
      if (!over) return;
      const activeData = active.data.current as
        | TileData
        | GroupData
        | undefined;
      if (!activeData) return;

      if (activeData.type === "group") {
        const overData = over.data.current as GroupData | undefined;
        if (!overData || overData.type !== "group") return;
        if (keyEq(activeData.name, overData.name)) return;
        setGroups(reorderGroups(declaredGroups, activeData.name, overData.name));
        return;
      }

      const overData = over.data.current as
        | TileData
        | ContainerData
        | undefined;
      const targetContainerId =
        overData?.type === "container"
          ? overData.containerId
          : overData?.type === "tile"
            ? overData.containerId
            : undefined;
      if (!targetContainerId) return;
      const target = layout.containerById.get(targetContainerId);
      if (!target) return;

      const sameContainer = activeData.containerId === targetContainerId;

      if (activeData.kind === "service") {
        const idx = computeTargetIndex(
          target.serviceIds,
          activeData.identity,
          overData,
          sameContainer,
          "service"
        );
        const next = moveServiceByIdentityToGroup(
          services,
          activeData.identity,
          target.group,
          idx
        );
        if (next !== services) setServices(next);
      } else {
        const idx = computeTargetIndex(
          target.bookmarkNames,
          activeData.name,
          overData,
          sameContainer,
          "bookmark"
        );
        const next = moveBookmarkToGroup(
          bookmarks,
          activeData.name,
          target.group,
          idx
        );
        if (next !== bookmarks) setBookmarks(next);
      }
    },
    [layout, services, bookmarks, declaredGroups, setServices, setBookmarks, setGroups]
  );

  const onDragCancel = useCallback(() => setActiveId(null), []);

  // Overlay ghost for the active tile (groups reorder in place, no overlay).
  const overlay = useMemo(() => {
    if (!activeId) return null;
    if (activeId.startsWith(SERVICE_TILE_PREFIX)) {
      const id = activeId.slice(SERVICE_TILE_PREFIX.length);
      const service = services.find((s) => (s.tileId ?? s.id) === id);
      if (!service) return null;
      return <ServiceTile {...serviceTileProps(service)} preview />;
    }
    if (activeId.startsWith(BOOKMARK_TILE_PREFIX)) {
      const name = activeId.slice(BOOKMARK_TILE_PREFIX.length);
      const bookmark = bookmarks.find((b) => keyEq(b.name, name));
      if (!bookmark) return null;
      return (
        <BookmarkTile
          name={bookmark.name}
          accent={bookmark.accent}
          variant={bookmark.style ?? DEFAULT_BOOKMARK_STYLE}
          size={resolveBookmarkSize(bookmark)}
          links={bookmark.links}
        />
      );
    }
    return null;
  }, [activeId, services, bookmarks]);

  const serviceKebab = (service: Service) => {
    const supportedFootprints = service.widget
      ? getWidget(service.widget.type)?.supportedFootprints
      : undefined;
    return (
      <ServiceTileMenu
        name={service.name}
        footprint={service.footprint}
        supportedFootprints={supportedFootprints}
        onEdit={() => setDialog({ kind: "service-edit", id: service.tileId ?? service.id! })}
        onFootprint={(footprint) =>
          handleServiceFootprint(service.tileId ?? service.id!, footprint)
        }
        onDuplicate={() => handleServiceDuplicate(service.tileId ?? service.id!)}
        onRemove={() => handleServiceRemove(service.tileId ?? service.id!)}
      />
    );
  };

  const bookmarkKebab = (bookmark: BookmarkGroup) => (
    <BookmarkTileMenu
      name={bookmark.name}
      onEdit={() => setDialog({ kind: "bookmark-edit", name: bookmark.name })}
      onDuplicate={() => handleBookmarkDuplicate(bookmark.name)}
      onRemove={() => handleBookmarkRemove(bookmark.name)}
    />
  );

  const renderSectionTiles = (
    containerId: string,
    sectionServices: Service[],
    sectionBookmarks: BookmarkGroup[],
    addTarget: string | null
  ) => (
    <>
      {sectionServices.map((service) => (
        <SortableServiceTile
          key={`service:${service.tileId ?? service.id}`}
          service={service}
          containerId={containerId}
          kebab={serviceKebab(service)}
        />
      ))}
      {sectionBookmarks.map((bookmark) => (
        <SortableBookmarkTile
          key={`bookmark:${bookmark.name}`}
          bookmark={bookmark}
          containerId={containerId}
          kebab={bookmarkKebab(bookmark)}
        />
      ))}
      <AddTileButton
        group={addTarget}
        empty={addTarget !== null && sectionServices.length === 0 && sectionBookmarks.length === 0}
        onClick={() => setDialog({ kind: "add-picker", group: addTarget })}
      />
    </>
  );

  const sectionItemIds = (
    sectionServices: Service[],
    sectionBookmarks: BookmarkGroup[]
  ) => [
    ...sectionServices.map((s) => serviceTileId(s.tileId ?? s.id ?? s.name)),
    ...sectionBookmarks.map((b) => bookmarkTileId(b.name)),
  ];

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={dashboardCollisionDetection}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <SortableContext
        items={layout.declaredSortableIds}
        strategy={verticalListSortingStrategy}
      >
        {layout.sections.map((section) => {
          if (section.name === null) {
            return (
              <DroppableTileGrid
                key="__ungrouped__"
                containerId={UNGROUPED_CONTAINER_ID}
                itemIds={sectionItemIds(layout.ungrouped, [])}
                activeIsTile={activeIsTile}
              >
                {renderSectionTiles(
                  UNGROUPED_CONTAINER_ID,
                  layout.ungrouped,
                  [],
                  null
                )}
              </DroppableTileGrid>
            );
          }

          const key = serviceNameUniquenessKey(section.name);
          const sectionServices = layout.servicesByGroup.get(key) ?? [];
          const sectionBookmarks = layout.bookmarksByGroup.get(key) ?? [];
          const containerId = groupContainerId(section.name);
          const declared = layout.declaredKeys.has(key);
          const grid = (
            <DroppableTileGrid
              containerId={containerId}
              itemIds={sectionItemIds(sectionServices, sectionBookmarks)}
              activeIsTile={activeIsTile}
            >
              {renderSectionTiles(
                containerId,
                sectionServices,
                sectionBookmarks,
                section.name
              )}
            </DroppableTileGrid>
          );

          const kebab = buildGroupKebab(section.name, declared);

          // Only declared groups are drag-reorderable; auto-appended groups
          // render as pinned (non-draggable) sections. Both get a group kebab.
          if (declared) {
            return (
              <SortableGroupSection
                key={section.name} pageId={pageId}
                name={section.name}
                collapsed={section.collapsed}
                headerActions={kebab}
              >
                {grid}
              </SortableGroupSection>
            );
          }
          return (
            <CollapsibleGroup
              key={section.name} pageId={pageId}
              name={section.name}
              defaultCollapsed={section.collapsed}
              headerActions={kebab}
            >
              {grid}
            </CollapsibleGroup>
          );
        })}

        {layout.looseBookmarks.length > 0 && (
          <CollapsibleGroup name="Bookmarks" pageId={pageId}>
            <DroppableTileGrid
              containerId={BOOKMARKS_CONTAINER_ID}
              itemIds={sectionItemIds([], layout.looseBookmarks)}
              activeIsTile={activeIsTile}
            >
              {renderSectionTiles(
                BOOKMARKS_CONTAINER_ID,
                [],
                layout.looseBookmarks,
                null
              )}
            </DroppableTileGrid>
          </CollapsibleGroup>
        )}

        {/* Always-available add affordance (also covers an empty dashboard). */}
        <div className="dashboard-tile-grid dashboard-tile-grid--add-row">
          <button
            type="button"
            className="dashboard-add-tile dashboard-add-tile--standalone"
            onClick={() => setDialog({ kind: "add-picker", group: null })}
          >
            <span className="dashboard-add-tile__plus" aria-hidden="true">
              +
            </span>
            <span className="dashboard-add-tile__label">Add tile</span>
          </button>
        </div>
      </SortableContext>

      <DragOverlay className="tile-drag-overlay">{overlay}</DragOverlay>

      {renderDialog()}
    </DndContext>
  );

  function renderDialog() {
    if (!dialog) return null;
    const close = () => setDialog(null);

    if (dialog.kind === "add-picker") {
      return (
        <AddTilePicker
          targetGroup={dialog.group}
          onClose={close}
          onPick={(choice: AddChoice) => {
            if (choice.kind === "service") {
              setDialog({ kind: "service-add", group: dialog.group });
            } else if (choice.kind === "preset") {
              setDialog({
                kind: "service-add",
                group: dialog.group,
                preset: choice.preset,
              });
            } else {
              setDialog({ kind: "bookmark-add", group: dialog.group });
            }
          }}
        />
      );
    }

    if (dialog.kind === "service-edit") {
      const service = services.find((s) => (s.tileId ?? s.id) === dialog.id);
      if (!service) return null;
      return (
        <ServiceForm
          service={service}
          draftScope="dashboard"
          baselineRevision={baseRevision}
          existingGroups={knownGroupNames}
          focusWidget={dialog.focusWidget}
          siblingIntegrationTypes={(allTiles ?? config.service_tiles)
            .filter((candidate) => candidate.service_id === service.id && candidate.id !== service.tileId)
            .flatMap((candidate) => candidate.widget ? [widgetIntegrationRequirement(candidate.widget.type)] : [])
            .filter((type): type is string => type !== null)}
          onSave={(updated) => {
            handleServiceEditSave(service.id!, service.tileId, updated);
            close();
          }}
          onClose={close}
        />
      );
    }

    if (dialog.kind === "service-add") {
      return (
        <ServiceForm
          service={null}
          draftScope="dashboard"
          baselineRevision={baseRevision}
          existingGroups={knownGroupNames}
          initialGroup={dialog.group ?? undefined}
          initialPreset={dialog.preset}
          onSave={(created) => {
            handleServiceAddSave(created);
            close();
          }}
          onClose={close}
        />
      );
    }

    if (dialog.kind === "bookmark-edit") {
      const bookmark = bookmarks.find((b) => keyEq(b.name, dialog.name));
      if (!bookmark) return null;
      return (
        <BookmarkGroupForm
          bookmark={bookmark}
          draftScope="dashboard"
          baselineRevision={baseRevision}
          knownGroups={knownGroupNames}
          takenNames={(allBookmarks ?? bookmarks)
            .filter((b) => !keyEq(b.name, dialog.name))
            .map((b) => b.name)}
          onSave={(updated) => {
            handleBookmarkEditSave(dialog.name, updated);
            close();
          }}
          onClose={close}
        />
      );
    }

    if (dialog.kind === "bookmark-add") {
      return (
        <BookmarkGroupForm
          bookmark={null}
          draftScope="dashboard"
          baselineRevision={baseRevision}
          knownGroups={knownGroupNames}
          takenNames={(allBookmarks ?? bookmarks).map((b) => b.name)}
          initialGroup={dialog.group ?? undefined}
          onSave={(created) => {
            handleBookmarkAddSave(created);
            close();
          }}
          onClose={close}
        />
      );
    }

    return null;
  }
}
