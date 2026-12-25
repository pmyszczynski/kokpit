"use client";

import { useEffect, useRef, useState } from "react";
import type { Role } from "@/auth/users";
import { useUnsavedSource } from "./unsaved/UnsavedChangesProvider";

type Session = {id:string;device:string;lastSeenAt:number};
type Member = {id:string;username:string;role:Role;blocked:boolean;self:boolean;sessions:Session[]};
type List = {users:Member[];invitations:{id:string;username:string;role:Role;expires:number}[]};
type Operation = {title:string;data:Record<string,string>};
const label = (role:Role) => role === "admin" ? "Administrator" : "Viewer";
const when = (time:number) => new Date(time).toLocaleString();

export default function MembersPanel() {
  const [list,setList] = useState<List>();
  const [link,setLink] = useState("");
  const [status,message] = useState("");
  const [operation,prepare] = useState<Operation>();
  const [failure,report] = useState("");
  const [busy,wait] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const serial = useRef(0);
  useUnsavedSource("member-action",{label:"User management",dirty:Boolean(operation),saving:busy,
    discard:() => { dialog.current?.close(); prepare(undefined); }});
  async function load() {
    const current = ++serial.current;
    try {
      const response = await fetch("/api/users",{cache:"no-store"});
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (current === serial.current) setList(data);
    } catch {
      if (current === serial.current) { setList(undefined); message("Could not load users. Refresh or sign in again."); }
    }
  }
  useEffect(() => { void load(); },[]);
  function ask(title:string,data:Record<string,string>) {
    report(""); message(""); prepare({title,data});
    dialog.current?.showModal();
  }
  async function submit(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!operation || busy) return;
    const password = new FormData(event.currentTarget).get("password");
    event.currentTarget.reset();
    wait(true); report("");
    try {
      const response = await fetch("/api/users",{method:"POST",headers:{"Content-Type":"application/json","X-Kokpit-Request":"1"},
        body:JSON.stringify({...operation.data,password})});
      const data = await response.json();
      if (!response.ok) {report(data.error); return;}
      setLink(data.token ? window.location.origin + "/join#" + data.token : "");
      if (data.token) form.current?.reset();
      message(data.token ? "Invitation created. Copy this private link now." : "Changes saved.");
      dialog.current?.close();
      await load();
    } catch { report("Could not complete the request."); }
    finally { wait(false); }
  }
  return <section className="settings-section">
    <div className="account-row"><h2 className="settings-section__title">Users</h2>
      <button disabled={busy} onClick={() => void load()}>Refresh</button></div>
    <p>Viewers can read all dashboards and personalize their own view. Administrators can also manage settings, connections, backups and accounts.</p>
    <form ref={form} className="account-actions" onSubmit={event => {
      event.preventDefault();
      const input = new FormData(event.currentTarget);
      const username = String(input.get("username"));
      const role = String(input.get("role")) as Role;
      ask("Invite " + username + " as " + label(role) + "?",{action:"invite",username,role});
    }}>
      <label>Username<input className="settings-input" name="username" required maxLength={64}
        pattern="[A-Za-z0-9._\-]+" placeholder="Username" title="Use letters, numbers, dot, underscore or hyphen"/></label>
      <label>Role<select className="settings-input" name="role"><option value="viewer">Viewer</option><option value="admin">Administrator</option></select></label>
      <button className="settings-save-btn" disabled={busy}>Create invitation</button>
    </form>
    {status && <p role="status">{status}</p>}
    {link && <div className="account-card">
      <label>Single-use link · expires in 24 hours<input type="text" readOnly className="settings-input" value={link} onFocus={e => e.target.select()}/></label>
      <div className="account-actions"><button onClick={async () => {
        try { await navigator.clipboard.writeText(link); message("Link copied."); }
        catch { message("Select the link and copy it manually."); }
      }}>Copy link</button><button onClick={() => {setLink("");message("");}}>Hide link</button></div>
    </div>}
    {list?.invitations.map(invite => <div key={invite.id} className="account-row">
      <span>{invite.username} · {label(invite.role)} · Pending until {when(invite.expires)}</span>
      <button onClick={() => ask("Cancel invitation for " + invite.username + "?",{action:"cancel",id:invite.id})}>Cancel invitation</button>
    </div>)}
    {list?.users.map(({username,id,blocked,role,self,sessions}) => {
      const other = role === "admin" ? "viewer" : "admin";
      return <section key={id} className="account-card" aria-label={username}>
        <div className="account-row"><strong>{username}{self && " (you)"}</strong>
          <small>{label(role)} · {blocked ? "Blocked" : "Active"}</small></div>
        {!self && <div className="account-actions">
          <button onClick={() => ask("Change " + username + " to " + label(other) + "?",{action:"role",role:other,id})}>Make {label(other)}</button>
          <button onClick={() => ask((blocked ? "Unblock " : "Block ") + username + "?",{action:blocked?"unblock":"block",id})}>{blocked?"Unblock":"Block"}</button>
          <button className="account-danger" onClick={() => ask("Permanently delete " + username + " and their preferences?",{action:"delete",id})}>Delete user</button>
        </div>}
        <details><summary>Active sessions ({sessions.length})</summary>
          {self && <p>Manage your own devices under Security.</p>}
          {sessions.map(s => <div className="account-row" key={s.id}>
            <span>{s.device} · {when(s.lastSeenAt)}</span>
            {!self && <button onClick={() => ask("Sign " + username + " out of " + s.device + "?",{action:"revoke",id,sessionId:s.id})}>Revoke session</button>}
          </div>)}
          {!self && sessions.length > 0 && <button onClick={() => ask("Sign out " + username + " everywhere?",{action:"revoke",id})}>Revoke all sessions</button>}
        </details>
      </section>;
    })}
    <dialog ref={dialog} aria-labelledby="confirm-title" onCancel={e => { if (busy) e.preventDefault(); }}
      onClose={() => {prepare(undefined);dialog.current?.querySelector("form")?.reset();}}>
      <form onSubmit={submit}>
        <h2 id="confirm-title">{operation?.title}</h2>
        {["role","block","unblock","delete"].includes(operation?.data.action ?? "") &&
          <p>All sessions and pending invitations issued by this user will be revoked.</p>}
        <label>Administrator password<input type="password" className="settings-input" name="password" required autoComplete="current-password"/></label>
        {failure && <p role="alert">{failure}</p>}
        <div className="account-actions"><button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="settings-save-btn" disabled={busy}>Confirm</button></div>
      </form>
    </dialog>
  </section>;
}
