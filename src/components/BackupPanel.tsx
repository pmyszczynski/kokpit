"use client";

import { useState } from "react";
import type { KokpitConfig } from "@/config/schema";
import { SETTINGS_BODY_BYTES } from "@/lib/requestBody";

function BackupIcon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

type Operation = "export" | "manual" | "import";

export default function BackupPanel({ revision, blocked, schedule, busy, onBusy }: {
  revision: string;
  blocked: boolean;
  schedule: KokpitConfig["backups"];
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const [password, setPassword] = useState("");
  const [file, setFile] = useState<File>();
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState<{ failed?: boolean; text: string }>();
  const [restored, setRestored] = useState(false);

  async function run(action: Operation) {
    if (busy || blocked || !password || restored) return;
    if (action === "import" && (!confirm || !file)) return;
    onBusy(true);
    setMessage(undefined);
    try {
      let source;
      if (action === "import" && file) {
        if (file.size > SETTINGS_BODY_BYTES) {
          setMessage({ failed: true, text: "Choose a YAML file no larger than 2 MiB." });
          return;
        }
        source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      }
      const response = await fetch("/api/settings/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Kokpit-Request": "1", "If-Match": revision },
        body: JSON.stringify({ action, password, ...(action === "import" && { source, confirm }) }),
      });
      if (!response.ok) {
        setMessage({ failed: true, text: (await response.json()).error });
      } else if (action === "export") {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(await response.blob());
        link.download = "settings.yaml";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        setMessage({ text: "Download started. Store settings.yaml in a private location." });
      } else {
        const { filename } = await response.json();
        if (action === "import") setRestored(true);
        setMessage({ text: (action === "import" ? "Settings restored. Previous settings saved as " : "Backup saved as ") + filename });
      }
    } catch {
      setMessage({ failed: true, text: "Could not complete the request. Check the file encoding and connection, then reload to verify settings." });
    } finally {
      setPassword("");
      setConfirm(false);
      onBusy(false);
    }
  }

  return (
    <section className="settings-section backup-panel">
      <div>
        <h2 className="settings-section__title">Configuration backups</h2>
        <p>These files contain integration passwords and API keys in plain text. Keep them private.
          Account data, uploaded images and the server secret are stored separately.</p>
      </div>
      {blocked && !restored && <p role="alert">Save or discard changes and resolve any conflicts before continuing.</p>}
      {message && <div role={message.failed ? "alert" : "status"} className="backup-result">
        {message.text}
        {restored && (
          <button type="button" className="settings-save-btn" onClick={() => window.location.assign("/")}>
            Open dashboard
          </button>
        )}
      </div>}
      <fieldset disabled={busy || blocked || restored} className="settings-fieldset settings-section">
        <label>Current password
          <input className="settings-input" type="password" autoComplete="current-password"
            value={password} onChange={event => setPassword(event.target.value)} />
        </label>
        <div className="backup-actions">
          <div>
            <h3><BackupIcon path="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />Download a copy</h3>
            <p>Save the current settings.yaml to this device, including comments.</p>
            <button type="button" className="settings-save-btn" disabled={!password} onClick={() => run("export")}>Export settings.yaml</button>
          </div>
          <div>
            <h3><BackupIcon path="M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1" />Back up on this server</h3>
            <p>{schedule?.enabled
              ? `Every ${schedule.interval_hours} h in ${schedule.directory}/. Keep ${schedule.keep} per backup type.`
              : "Automatic backups are off. Set backups.enabled in settings.yaml to schedule them."}</p>
            <button type="button" className="settings-btn" disabled={!password} onClick={() => run("manual")}>Back up now</button>
          </div>
        </div>
        <div className="backup-import">
          <h3><BackupIcon path="M4 5v6h6M4 11a8 8 0 1 1 2 7M12 8v5l3 2" />Restore from a file</h3>
          <p>Choose a trusted schema-v2 YAML file up to 2 MiB. Kokpit saves a rollback copy first.
            This server keeps its authentication settings and backup schedule.</p>
          <input aria-label="Settings YAML file" type="file" accept=".yaml,.yml" onChange={event => {
            setFile(event.target.files?.[0]); setConfirm(false); setMessage(undefined);
          }} />
          {file && <label><input type="checkbox" checked={confirm} onChange={event => setConfirm(event.target.checked)} />
            {" "}Replace the current dashboard with this file</label>}
          <button type="button" className="settings-save-btn" disabled={!password || !file || !confirm}
            onClick={() => run("import")}>Restore settings</button>
        </div>
      </fieldset>
    </section>
  );
}
