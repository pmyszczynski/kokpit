"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Preferences, preferenceGroups } from "@/auth/preferences";
import type { Role } from "@/auth/users";
import { useUnsavedChanges, useUnsavedSource } from "./unsaved/UnsavedChangesProvider";
import MembersPanel from "./MembersPanel";

type Props = {
  username:string; role:Role; pages:{id:string;name:string}[];
  groups:ReturnType<typeof preferenceGroups>; values:Preferences; revision:string; children:React.ReactNode;
};

export default function AccountPanel(props: Props) {
  const [tab, select] = useState(props.role === "admin" ? "Users" : "My layout");
  const unsaved = useUnsavedChanges();
  const tabs = ["My layout","Security",...(props.role === "admin" ? ["Users"] : [])];
  return <div className="settings-page account">
    <h1 className="settings-page__title">Account · {props.username} <small>{props.role === "admin" ? "Administrator" : "Viewer"}</small></h1>
    <div className="settings-panel">
      <nav className="settings-tabs" aria-label="Account sections">
        {tabs.map(name => <button key={name} className={"settings-tab" + (tab === name ? " settings-tab--active" : "")}
          aria-pressed={tab === name} onClick={async () => {
            if (name !== tab && (!unsaved || await unsaved.confirm({navigation:true}))) select(name);
          }}>{name}</button>)}
      </nav>
      {tab === "Security" ? props.children : tab === "Users" ? <MembersPanel/> : <PersonalLayout {...props}/>}
    </div>
  </div>;
}

function PersonalLayout({pages,groups,values,revision}:Props) {
  const router = useRouter();
  const [start, setStart] = useState(pages.find(p => p.id === values.start)?.id ?? "");
  // Keep the draft across shared YAML refreshes. Apply the local order to
  // current membership so deleted tiles disappear and new labels remain live.
  const [orderDraft,reorder] = useState<string[] | null>(null);
  const position = new Map(orderDraft?.map((id,i) => [id,i]));
  const items = !orderDraft ? groups : groups.map(group => ({
    ...group, tiles: [...group.tiles].sort((a,b) =>
      (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity)),
  }));
  const selectedStart = pages.some(p => p.id === start) ? start : "";
  const [hidden,hide] = useState(new Set(values.hidden));
  const [dirty,change] = useState(false);
  const [saving,setSaving] = useState(false);
  const [status,message] = useState("");
  useUnsavedSource("account-layout",{label:"Personal layout",dirty,saving,
    discard:() => { setStart(values.start ?? ""); reorder(null); hide(new Set(values.hidden)); change(false); }});
  async function save(reset=false) {
    setSaving(true);
    const order = items.flatMap(g => g.tiles.map(t => t.id));
    try {
      const response = await fetch("/api/preferences", {method:"POST",
        headers:{"Content-Type":"application/json","X-Kokpit-Request":"1","If-Match":revision},
        body: JSON.stringify(reset ? {} : {start:selectedStart || undefined, order, hidden:order.filter(id => hidden.has(id))})});
      if (!response.ok) { message((await response.json()).error); return; }
      change(false);
      if (reset) { setStart(""); reorder(null); hide(new Set()); }
      message("Layout saved.");
      router.push("/"); router.refresh();
    } catch { message("Could not save your layout."); }
    finally { setSaving(false); }
  }
  return <fieldset className="settings-section settings-fieldset" disabled={saving}>
    <h2 className="settings-section__title">My layout</h2>
    <p>Choose your start page and show or reorder service tiles within each group. Only your view changes.</p>
    <label className="account-row">Start page
      <select className="settings-input" value={selectedStart} onChange={event => {setStart(event.target.value);change(true);}}>
        <option value="">Dashboard default</option>
        {pages.map(page => <option key={page.id} value={page.id}>{page.name}</option>)}
      </select>
    </label>
    {items.map((group,i) => <section key={i} className="account-card">
      <h3>{group.name}</h3>
      {group.tiles.map((tile,j) => {
        function move(step:number) {
          const tiles = group.tiles.slice();
          tiles.splice(j+step,0,...tiles.splice(j,1));
          reorder(items.flatMap((g,index) => (index === i ? tiles : g.tiles).map(t => t.id)));
          change(true);
        }
        return <div className="account-row" key={tile.id}>
          <label><input checked={!hidden.has(tile.id)} type="checkbox" onChange={event => {
            const next = new Set(hidden);
            if (event.target.checked) next.delete(tile.id); else next.add(tile.id);
            hide(next); change(true);
          }}/> {tile.name}</label>
          <div className="account-actions">
            <button disabled={!j} aria-label={"Move " + tile.name + " up"} onClick={() => move(-1)}>↑</button>
            <button disabled={j === group.tiles.length-1} aria-label={"Move " + tile.name + " down"} onClick={() => move(1)}>↓</button>
          </div>
        </div>;
      })}
    </section>)}
    <div className="account-actions">
      <button className="settings-save-btn" disabled={!dirty} onClick={() => void save()}>Save my layout</button>
      <button onClick={() => void save(true)}>Use shared layout</button>
    </div>
    {status && <p role="status">{status}</p>}
  </fieldset>;
}
