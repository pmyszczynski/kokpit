"use client";

import { useMemo, useRef, useState } from "react";
import type { ClientSafeSettings } from "@/widgets/clientSafeSettings";
import { copyPage, pagePatch, pagesOf, pageSlice, removePage, selectPage } from "@/config/pages";
import { generateUuid } from "@/config/uuid";
import { EditModeContext, useEditMode } from "./EditModeProvider";
import { persistLegacyServices } from "./serviceFormProjection";
import EditableServiceGrid from "./EditableServiceGrid";

export default function PageEditor({ draft, requested }: {draft: ClientSafeSettings; requested?: string}) {
  const edit = useEditMode();
  const [selected, select] = useState(requested);
  const [expanded, expand] = useState(false);
  const [notice, report] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const [action, setAction] = useState<"new" | "rename" | "delete">("new");
  const pages = useMemo(() => pagesOf(draft), [draft]);
  const current = selectPage(pages, selected);
  const { id } = current;
  const config = useMemo(() => pageSlice(draft, current), [draft, current]);
  const full = pages.length >= 64;
  const index = pages.indexOf(current);
  const open = (mode: typeof action) => {
    report("");
    dialog.current?.querySelector("form")?.reset();
    setAction(mode);
    dialog.current?.showModal();
  };
  const reorder = (from: number, to: number) => {
    if (from < 0 || from === to || to < 0 || to >= pages.length) return;
    const next = pages.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    edit.updateDraft({ pages: next });
  };
  const updateDraft = (patch: Partial<ClientSafeSettings>) => edit.updateDraft(pagePatch(draft, id, patch));
  const others = pages.filter(p => p.id !== id);
  const moves = [
    ...config.service_tiles.map(t => ({
      name: draft.services.find(s => s.id === t.service_id)!.name,
      key: t.id,
      move: (page: string) => edit.updateDraft({
        service_tiles: draft.service_tiles.map(item => t.id === item.id ? { ...item, page } : item),
      }),
    })),
    ...(config.bookmarks ?? []).map(b => ({
      name: b.name, key: "bookmark-" + b.name,
      move: (page: string) => edit.updateDraft({
        bookmarks: draft.bookmarks?.map(item => b.name === item.name ? { ...item, page } : item),
      }),
    })),
  ];
  return <>
    <section className="page-tools" aria-label="Page editor">
      <nav className="page-tabs" aria-label="Dashboard pages">
        {pages.map((p, i) => <button key={p.id} draggable
          onDragStart={event => event.dataTransfer.setData("application/x-kokpit-page", p.id)}
          onDragOver={event => event.preventDefault()} onDrop={event => {
            event.preventDefault();
            reorder(pages.findIndex(page => page.id === event.dataTransfer.getData("application/x-kokpit-page")), i);
          }}
          aria-current={p.id === id ? "page" : undefined} onClick={() => {select(p.id); report("");}}>
          <span aria-hidden="true">{p.icon}</span>{p.name}
        </button>)}
        <button disabled={full} onClick={() => open("new")}>+ New page</button>
        <button aria-expanded={expanded} onClick={() => expand(!expanded)}>Manage pages</button>
      </nav>
      {expanded && <div className="page-manager">
        <strong>{current.name}</strong>
        <div className="page-row">
          <button aria-label="Move page left" disabled={!index} onClick={() => reorder(index, index - 1)}>←</button>
          <button aria-label="Move page right" disabled={index === pages.length - 1} onClick={() => reorder(index, index + 1)}>→</button>
          <button onClick={() => open("rename")}>Edit page</button>
          <button disabled={full} onClick={() => {
            try {
              const patch = copyPage(draft, current);
              edit.updateDraft(patch);
              select(patch.pages.at(-1)!.id);
              report("");
            } catch (error) { report((error as Error).message); }
          }}>Duplicate page</button>
          <button disabled={selectPage(pages) === current} onClick={() => edit.updateDraft({
            pages: pages.map(p => ({ ...p, default: p.id === id })),
          })}>{selectPage(pages) === current ? "Start page" : "Set as start page"}</button>
          {id !== "home" && <button className="page-danger" onClick={() => open("delete")}>Delete page</button>}
        </div>
        {id !== "home" && <label>Ungrouped tiles
          <select value={current.ungrouped ?? "last"} onChange={event => edit.updateDraft({
            pages: pages.map(p => p.id === id ? { ...p, ungrouped: event.target.value as "first" | "last" } : p),
          })}><option value="first">First</option><option value="last">Last</option></select>
        </label>}
        {others.length > 0 && moves.length > 0 && <details>
          <summary>Move tiles ({moves.length})</summary>
          {moves.map(item => <label key={item.key}>{item.name}
            <select aria-label={"Move " + item.name} value="" onChange={event => item.move(event.target.value)}>
              <option value="" disabled>Move to…</option>
              {others.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>)}
        </details>}
        {notice && <p role="alert">{notice}</p>}
      </div>}
      <dialog ref={dialog} aria-labelledby="page-title" onClose={() => report("")}>
        <form key={action + id} onSubmit={event => {
          event.preventDefault();
          if (action === "delete") {
            edit.updateDraft(removePage(draft, id));
            select("home");
          } else {
            const values = new FormData(event.currentTarget);
            const name = String(values.get("name")).trim();
            const icon = String(values.get("icon")).trim() || undefined;
            if (!name || pages.some(p => (action === "new" || p.id !== id) && p.name.toLowerCase() === name.toLowerCase())) {
              report("Enter a unique page name.");
              return;
            }
            const nextId = action === "new" ? generateUuid() : id;
            edit.updateDraft({ pages: action === "new" ? [...pages, { id: nextId, name, icon }] :
              pages.map(p => p.id === id ? { ...p, name, icon } : p) });
            select(nextId);
          }
          dialog.current?.close();
        }}>
          <h2 id="page-title">{action === "new" ? "New page" : action === "rename" ? "Edit page" : "Delete page?"}</h2>
          {action === "delete" ? <p>Remove {current.name} and its tiles and bookmarks? Saved services stay in the catalog.</p> : <>
            <label>Page name<input name="name" required maxLength={64} defaultValue={action === "new" ? "" : current.name} /></label>
            <label>Icon<input name="icon" maxLength={16} placeholder="Emoji or initials" defaultValue={action === "new" ? "" : current.icon} /></label>
          </>}
          {notice && <p role="alert">{notice}</p>}
          <div className="page-row"><button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="submit">{action === "delete" ? "Confirm deletion" : action === "new" ? "Create page" : "Apply"}</button></div>
        </form>
      </dialog>
    </section>
    <EditModeContext.Provider value={{
      ...edit, updateDraft,
      setServices: services => updateDraft(persistLegacyServices(services, draft.services, config.service_tiles,
        { preservePreviousServiceOrder: true, preserveUnrepresentedCatalogServices: true,
          retainedTiles: draft.service_tiles.filter(tile => (tile.page ?? "home") !== id) })),
      setGroups: groups => updateDraft({ groups: groups ?? [] }),
      setBookmarks: bookmarks => updateDraft({ bookmarks: bookmarks ?? [] }),
    }}>
      <EditableServiceGrid allTiles={draft.service_tiles} allBookmarks={draft.bookmarks} key={id} pageId={id} config={config}/>
    </EditModeContext.Provider>
  </>;
}
