"use client";

import { NEW_PASSWORD_BYTE_LIMIT_MESSAGE, newPasswordExceedsByteLimit } from "@/auth/passwordPolicy";
import { useEffect, useRef, useState } from "react";

export default function Join() {
  const token = useRef("");
  const [saved,acknowledge] = useState(false);
  const [busy,wait] = useState(false);
  const [result,accepted] = useState<{username:string; recoveryCode:string}>();
  const [error,report] = useState("");
  useEffect(() => {
    if (window.location.hash) {
      token.current = window.location.hash.slice(1);
      window.history.replaceState(null,"",window.location.pathname);
    }
    if (!token.current) report("Open the full invitation link from your administrator.");
  },[]);
  return <main className="account join">
    <section className="settings-section">
      <h1>Join Kokpit</h1>
      {result ? <>
        <p>Account created for <strong>{result.username}</strong>. Save your recovery code privately. It is shown only once.</p>
        <code>{result.recoveryCode}</code>
        <label className="account-actions"><input type="checkbox" checked={saved}
          onChange={event => acknowledge(event.target.checked)} />I’ve saved my recovery code</label>
        {saved ? <a className="settings-save-btn" href="/login">Sign in</a>
          : <button className="settings-save-btn" disabled>Sign in</button>}
      </> : <form onSubmit={async event => {
        event.preventDefault();
        if (busy) return;
        const form = new FormData(event.currentTarget);
        const password = form.get("password");
        if (typeof password !== "string" || newPasswordExceedsByteLimit(password)) {
          report(NEW_PASSWORD_BYTE_LIMIT_MESSAGE);
          return;
        }
        if (password !== form.get("repeat")) {report("Passwords do not match.");return;}
        wait(true); report("");
        try {
          const response = await fetch("/api/join",{method:"POST",
            headers:{"Content-Type":"application/json","X-Kokpit-Request":"1"},body:JSON.stringify({token:token.current,password})});
          const data = await response.json();
          if (!response.ok) {report(data.error); return;}
          token.current = "";
          accepted(data);
        } catch {report("Could not accept this invitation.");}
        finally {wait(false);}
      }}>
        <p>Choose a password with at least 8 characters and at most 72 UTF-8 bytes.</p>
        <label>New password<input className="settings-input" type="password" name="password" autoComplete="new-password" minLength={8} required/></label>
        <label>Repeat password<input className="settings-input" type="password" name="repeat" autoComplete="new-password" minLength={8} required/></label>
        {error && <p role="alert">{error}</p>}
        <button className="settings-save-btn" disabled={busy}>Accept invitation</button>
      </form>}
    </section>
  </main>;
}
