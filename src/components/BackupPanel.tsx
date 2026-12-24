"use client";

import { useState } from "react";
import { useUnsavedChanges, useUnsavedSource } from "./unsaved/UnsavedChangesProvider";
import BackupStatus from "./BackupStatus";
import { CONFIG_REVISION_HEADER } from "@/config/revisionHeader";
import { BackupSchema, type KokpitConfig } from "@/config/schema";
import { SETTINGS_BODY_BYTES } from "@/lib/requestBody";

function BackupIcon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

type Operation = "export" | "manual" | "import" | "schedule";
type Policy = NonNullable<KokpitConfig["backups"]>;
type Draft = { enabled: boolean; directory: string; interval_hours: string; keep: string };
const defaults = BackupSchema.parse({});

export default function BackupPanel({ revision, blocked, schedule = defaults, busy, onBusy, onRestore, onSchedule }: {
  revision: string;
  blocked: boolean;
  schedule: KokpitConfig["backups"];
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSchedule: (policy: Policy, revision: string) => void;
  onRestore: (filename: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [file, setFile] = useState<File>();
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState<{ failed?: boolean; text: string }>();
  const unsaved = useUnsavedChanges();

  const [draft, setDraft] = useState<Draft>();
  const saved = { ...schedule, interval_hours: String(schedule.interval_hours), keep: String(schedule.keep) };
  const fields = draft ?? saved;
  const dirty = Boolean(draft);
  const policy = { ...fields, interval_hours: Number(fields.interval_hours), keep: Number(fields.keep) };
  const validDirectory = BackupSchema.shape.directory.safeParse(fields.directory).success;
  const validHours = BackupSchema.shape.interval_hours.safeParse(policy.interval_hours).success;
  const validKeep = BackupSchema.shape.keep.safeParse(policy.keep).success;
  const valid = validDirectory && validHours && validKeep;
  function reset() {
    setDraft(undefined);
    setPassword("");
    setMessage(undefined);
  }
  useUnsavedSource("settings:backups", {
    label: "Automatic backups", scope: "settings", dirty, saving: busy, discard: reset,
    version: JSON.stringify(fields), writeRevision: revision,
  });
  function update(patch: Partial<Draft>) {
    const next = { ...fields, ...patch };
    setMessage(undefined);
    setDraft((Object.keys(saved) as (keyof Draft)[]).every(k => next[k] === saved[k]) ? undefined : next);
  }
  const locked = blocked || Boolean(unsaved?.dirty && !dirty);

  const disabled = busy || locked;

  async function run(action: Operation) {
    if (disabled || !password) return;
    if (action === "schedule" ? !dirty || !valid : dirty) return;
    if (action === "import" && (!confirm || !file)) return;
    const finishWrite = (action === "import" || action === "schedule") ? unsaved?.beginWrite() : undefined;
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
        body: JSON.stringify({ action, password, ...(action === "import" && { source, confirm }),
          ...(action === "schedule" && { schedule: policy }) }),
      });
      if (!response.ok) {
        setMessage({ failed: true, text: (await response.json()).error });
      } else if (action === "schedule") {
        const next = response.headers.get(CONFIG_REVISION_HEADER);
        if (!next) throw new Error();
        const result = await response.json();
        onSchedule(result.schedule, next);
        setDraft(undefined);
        setMessage({ text: "Schedule saved to settings.yaml." });
      } else if (action === "export") {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(await response.blob());
        link.download = "settings.yaml";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        setMessage({ text: "Download started. Store settings.yaml in a private location." });
      } else {
        const { filename } = await response.json();
        if (action === "import") onRestore(filename);
        else setMessage({ text: "Backup saved as " + filename });
      }
    } catch {
      setMessage({ failed: true, text: "Could not complete the request. Check the file encoding and connection, then reload to verify settings." });
    } finally {
      setPassword("");
      setConfirm(false);
      onBusy(false);
      finishWrite?.();
    }
  }

  return (
    <section className="settings-section backup-panel">
      <div>
        <h2 className="settings-section__title">Configuration backups</h2>
        <p>These files contain integration passwords and API keys in plain text. Keep them private.
          Account data, uploaded images and the server secret are stored separately.</p>
      </div>
      {locked && !busy && <p role="alert">Save or discard changes and resolve any conflicts before continuing.</p>}
      {message && <div role={message.failed ? "alert" : "status"} className="backup-result">
        {message.text}
      </div>}
      <div className="settings-section">
        <label>Current password
          <input disabled={disabled} className="settings-input" type="password" autoComplete="current-password"
            value={password} onChange={event => setPassword(event.target.value)} />
        </label>
        <div className="backup-schedule">
          <div className="schedule-row">
            <h3><BackupIcon path="M12 3a9 9 0 1 0 .01 0M12 7v5l3 2" />Automatic backups</h3>
            <label className="schedule-switch">
              <input disabled={disabled} type="checkbox" role="switch" aria-label="Enable automatic backups" checked={fields.enabled}
                onChange={event => update({ enabled: event.target.checked })} />
              {fields.enabled ? "On" : "Off"}
            </label>
          </div>
          <div className="schedule-fields">
            <label>Interval (hours)
              <input disabled={disabled} type="number" className="settings-input" min="1" max="8760" value={fields.interval_hours}
                aria-invalid={!validHours} onChange={event => update({ interval_hours: event.target.value })} />
            </label>
            <label>Copies per type
              <input disabled={disabled} type="number" className="settings-input" min="1" max="365" value={fields.keep}
                aria-invalid={!validKeep} onChange={event => update({ keep: event.target.value })} />
            </label>
            <label>Subfolder
              <input disabled={disabled} className="settings-input" value={fields.directory} autoComplete="off" spellCheck={false}
                aria-invalid={!validDirectory} onChange={event => update({ directory: event.target.value })} />
            </label>
          </div>
          {!validHours && <p role="alert">Enter a whole number of hours from 1 to 8760.</p>}
          {!validKeep && <p role="alert">Keep between 1 and 365 copies per type, in whole numbers.</p>}
          {!validDirectory && <p role="alert">Use 1–64 letters (A–Z), digits, underscores or hyphens. Start with a letter or digit.</p>}
          <p>All backup types use this subfolder and retention limit. Existing files stay in their original folder.</p>
          <BackupStatus key={revision} enabled={schedule.enabled} revision={revision} />
          <div className="schedule-buttons">
            <button type="button" className="settings-save-btn" disabled={disabled || !dirty || !valid || !password}
              onClick={() => run("schedule")}>Save schedule</button>
            {dirty && <button type="button" className="settings-btn" disabled={busy} onClick={reset}>Discard changes</button>}
            {dirty && !password && <small>Enter your current password above to save.</small>}
          </div>
        </div>
        <div className="backup-actions">
          <div>
            <h3><BackupIcon path="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />Download a copy</h3>
            <p>Save the current settings.yaml to this device, including comments.</p>
            <button type="button" className="settings-save-btn" disabled={disabled || dirty || !password} onClick={() => run("export")}>Export settings.yaml</button>
          </div>
          <div>
            <h3><BackupIcon path="M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1" />Back up on this server</h3>
            <p>Save a private copy in {schedule.directory}/ without changing the automatic schedule.</p>
            <button type="button" className="settings-btn" disabled={disabled || dirty || !password} onClick={() => run("manual")}>Back up now</button>
          </div>
        </div>
        <div className="backup-import">
          <h3><BackupIcon path="M4 5v6h6M4 11a8 8 0 1 1 2 7M12 8v5l3 2" />Restore from a file</h3>
          <p>Choose a trusted schema-v2 YAML file up to 2 MiB. Kokpit saves a rollback copy first.
            This server keeps its authentication settings and backup schedule.</p>
          <input disabled={disabled} aria-label="Settings YAML file" type="file" accept=".yaml,.yml" onChange={event => {
            setFile(event.target.files?.[0]); setConfirm(false); setMessage(undefined);
          }} />
          {file && <label><input disabled={disabled} type="checkbox" checked={confirm} onChange={event => setConfirm(event.target.checked)} />
            {" "}Replace the current dashboard with this file</label>}
          <button type="button" className="settings-save-btn" disabled={disabled || dirty || !password || !file || !confirm}
            onClick={() => run("import")}>Restore settings</button>
        </div>
      </div>
    </section>
  );
}
