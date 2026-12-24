"use client";

import { useEffect, useState } from "react";
import type { backupStatus } from "@/config/backupScheduler";

type Status = ReturnType<typeof backupStatus>;

function localTime(timestamp: number) {
  const date = new Date(timestamp);
  return <time dateTime={date.toISOString()}>{date.toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  })}</time>;
}

export default function BackupStatus({ enabled, revision }: { enabled: boolean; revision: string }) {
  const [status, setStatus] = useState<Status>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const response = await fetch("/api/settings/backup", {
          method: "GET", headers: { "X-Kokpit-Request": "1", "If-Match": revision },
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const result: Status = await response.json();
        if (!controller.signal.aborted) setStatus(result);
      } catch {
        if (!controller.signal.aborted) setStatus({
          last: null, next: null, due: false, error: "Could not read the schedule. Check your connection and reload settings.",
        });
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(read, 30_000);
      }
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [revision, refresh]);

  const state = !status ? "Checking…" : status.error ? "Needs attention" : !enabled ? "Off" : status.due ? "Due" : "Active";
  return (
    <div className="backup-status">
      <dl aria-live="polite">
        <div><dt>Saved schedule</dt><dd data-state={state}>{state}</dd></div>
        <div><dt>Last automatic backup</dt><dd>{status?.last != null ? localTime(status.last)
          : !status || status.error ? "—" : "No copies yet"}</dd></div>
        <div><dt>Next automatic backup</dt><dd>{!enabled ? "Not scheduled"
          : !status ? "—" : status.due ? "Next scheduler check" : status.next != null ? localTime(status.next) : "Unavailable"}</dd></div>
      </dl>
      {status?.error && <p role="alert">{status.error}</p>}
      <div className="schedule-row">
        <small>Local time · Checked every minute</small>
        <button type="button" className="settings-btn" onClick={() => setRefresh(n => n + 1)}>Refresh status</button>
      </div>
    </div>
  );
}
