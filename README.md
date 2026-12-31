# kokpit

A self-hosted homelab dashboard built with Next.js. Kokpit gives you a single place to access all your self-hosted services, with live status indicators, system widgets, and a fully YAML-driven configuration — no database config required.

## What it does

Kokpit is a personal dashboard for homelab and self-hosted setups. You define your services, widgets, and layout in a single `settings.yaml` file, and Kokpit renders a clean, themeable dashboard accessible from any browser.

See [docs/Roadmap.md](docs/Roadmap.md) for full details on roadmap and priority levels.

## Installation

### Docker (recommended)

#### Quick start with pre-built image

If you just want to run Kokpit, use the pre-built image from GitHub Container Registry.

**1. Create a working directory:**

```bash
mkdir kokpit && cd kokpit
```

**2. Create a `docker-compose.yml`:**

```yaml
services:
  kokpit:
    image: ghcr.io/pmyszczynski/kokpit:latest
    container_name: kokpit
    ports:
      - "3000:3000"          # Change the left side to expose on a different host port
    environment:
      # Optional — a stable random string for short-lived 2FA challenges and
      # other server secrets. If omitted, Kokpit persists a generated secret
      # in /data. Login sessions are opaque tokens stored (hashed) in SQLite.
      # KOKPIT_SESSION_SECRET: <generate with `openssl rand -hex 32`>

      # Optional — set to "true" to skip authentication entirely.
      # Only use this on a trusted local network behind a firewall.
      # KOKPIT_AUTH_DISABLED: "false"

      # Optional — set to "true" to let the service editor's icon-detect
      # feature fetch icons from LAN/loopback addresses. Off by default:
      # icon detection only reaches ordinary public hosts, since anyone who
      # can trigger it could otherwise probe your private network. Cloud
      # metadata addresses stay blocked either way.
      # KOKPIT_ICON_DETECT_ALLOW_PRIVATE_NETWORKS: "false"
    volumes:
      # All persistent state (settings.yaml + SQLite DB) lives here.
      # The image defaults both paths to /data — no extra config needed.
      - ./data:/data
    restart: unless-stopped
    healthcheck:
      # Probe 127.0.0.1 rather than "localhost" — inside the container
      # "localhost" also resolves to ::1, which nothing listens on.
      test: ["CMD-SHELL", "wget -qO- \"http://127.0.0.1:$${PORT:-3000}/api/health\" || exit 1"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 30s
```

**3. Start it:**

```bash
docker compose up -d
```

Kokpit will be available at `http://localhost:3000`. On first run, a setup wizard will prompt you to create the initial admin account.

To pin to a specific version instead of `latest`, replace `<version>` with a
published release version:

```yaml
    image: ghcr.io/pmyszczynski/kokpit:<version>
```

#### Building from source

If you want to build the image yourself or need the latest unreleased features:

1. Clone the repo:

```bash
git clone https://github.com/pmyszczynski/kokpit.git
cd kokpit
```

1. Keep the `./data:/data` volume. Kokpit generates its own private server key in `/data/.session_secret` and reuses it after restarts. If you manage this key yourself, generate a random value with `openssl rand -hex 32` and set the optional `KOKPIT_SESSION_SECRET` override in Compose.
2. Start the production container:

```bash
docker compose up kokpit --build
```

**For Docker image releases, versioning, and GHCR publishing, see [docs/DOCKER_RELEASES.md](docs/DOCKER_RELEASES.md).**

#### Replacing the old Compose secret placeholder

Older copies of the repository's Compose file supplied a public placeholder for `KOKPIT_SESSION_SECRET`. Kokpit now rejects that exact value during startup. Stop the container, remove the override to use the generated key, or replace it with a random value from `openssl rand -hex 32`, retain the data volume, and restart.

Without an override, an existing valid `/data/.session_secret` is reused; it is never automatically rotated. If that file contains the old placeholder, stop Kokpit and deliberately replace the file with a generated random value while preserving its private permissions (`0600`), then restart. Do not delete or replace a valid persisted key merely to adopt the new Compose default. Local source installations store this file beside their SQLite database (by default `data/.session_secret`).

Changing the effective key invalidates in-flight two-factor login challenges and existing widget-secret references/configuration revisions. Retry two-factor login and reload open editors before saving. Existing opaque login sessions remain valid because SQLite backs them; revoke those separately through session management when needed. A valid explicit override keeps its current precedence and exact bytes, so keep that value stable across restarts and use the same key for processes sharing one data volume.

### Verify an upgrade

Keep the existing data volume mounted. With the quick-start Compose file, run
`docker compose pull kokpit` and `docker compose up -d kokpit`. To pin a release,
replace `:latest` with its exact tag (for example `:0.36.2`) before pulling.
Check [readiness](#liveness-and-readiness-probes) and compare the reported
`version` with the tag you chose. Open the dashboard and check that your tiles
are still present. The 0.36.2 dependency update requires no YAML changes.

### Local development

**Prerequisites:** Node.js 22.22.2+ (22.x) or 24.15.0+ (24.x)

```bash
npm install
npm run dev
```

The dev server starts at `http://localhost:3000` with hot reload enabled.

**Or with Docker:**

```bash
docker compose up kokpit-dev
```

### Liveness and readiness probes

`GET /api/health` is public liveness: it returns 200 when the HTTP process can
answer, with the artifact's build version and current timestamp. Docker and
Compose keep using this endpoint by default. `GET /api/ready` is a separate,
public, non-cacheable readiness check returning 200 or 503 with fixed state
labels for configuration and SQLite. Neither endpoint exposes settings, paths,
accounts, upstream URLs or error details, and neither depends on an external
integration being online.

Readiness requires the published configuration to still match disk exactly.
Cold initialization and dirty, missing or unreadable YAML return 503. A stable
legacy configuration needing migration reports `restart_required` and remains
503 until deliberate restart/migration, even if some read-only pages still work.
The application startup/watcher lifecycle owns initialization and recovery;
probes do not create or migrate settings, acquire config write locks, open a
database, or repair schema. SQLite is required only when authentication is
enabled, consistently with the explicit `KOKPIT_AUTH_DISABLED=true` override.
An empty first-run user table is ready once its schema is usable. Enabling auth
initializes its database through the application lifecycle before readiness
succeeds.

An initialized database must be open, writable in connection policy, and able
to complete a minimal schema-aware read. Each read waits at most 50ms for SQLite
locks, then restores the application's previous busy timeout. This read probe
cannot guarantee a later write succeeds if storage fills or filesystem
permissions change. Initialization failures need repair through normal
application startup/lifecycle activity; a readiness poll does not retry them.
Both endpoints report the version compiled from `package.json`, including when
the standalone server starts with `node server.js`; runtime npm environment
variables cannot change that artifact identity.

To make Compose health describe readiness explicitly, override only its probe:

```yaml
services:
  kokpit:
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- \"http://127.0.0.1:$${PORT:-3000}/api/ready\" || exit 1"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 30s
```

For an image-level override, the equivalent Dockerfile instruction is:

```dockerfile
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/ready" || exit 1
```

Readiness can delay dependent startup via `depends_on: condition:
service_healthy`, or remove an instance from a separately configured load
balancer. Docker/Compose marks failed checks `unhealthy`; `restart:
unless-stopped` does not restart a still-running unhealthy container, and
Compose does not provide dynamic load-balancer routing or automatic recovery
after startup. Keep liveness and restart decisions separate from temporary
configuration/database problems.

## Usage

Configuration is stored in `settings.yaml`. Source and local development default
to `<project-root>/settings.yaml`; the published Docker image defaults to
`/data/settings.yaml`, so the quick-start volume persists it on the host at
`./data/settings.yaml`. Set `KOKPIT_CONFIG_PATH` to use another location.

The shared settings panel (⚙ in the navbar, available to administrators when sign-in is enabled) has
Appearance, Layout, Groups, Services, Bookmarks, and Authentication tabs. Signed-in administrators also have [Backups](#configuration-backups). It
reads from and writes back to the same file, and changes take effect without a
restart. You can also edit the YAML directly.

UI saves preserve comments on surviving settings and records, including nested
fields and UUID-identified services/tiles. Comments belonging only to deleted
values are removed. Serialization may normalize indentation or quoting. Ambiguous
changed arrays do not inherit another item's annotations; alias edits that cannot
keep safe ownership are rejected with guidance to edit YAML directly or expand
the aliases before retrying.

The Docker image also defaults `KOKPIT_DB_PATH` to `/data/users.db` and
`KOKPIT_UPLOADS_PATH` to `/data/uploads`; override these only when you need a
different persistent layout. `auth.session_idle_timeout_hours` controls the
server-side inactivity timeout: `0` keeps a session valid until it is revoked.
`KOKPIT_INSECURE_COOKIE=true` disables the secure-cookie flag in production
mode for local HTTP testing; do not use it on an internet-exposed deployment.

On first load after the schema-v2 upgrade, Kokpit detects the legacy service shape even when the file has no `schema_version`, migrates it, and keeps the exact original as `settings.yaml.pre-v2.bak`. Configuration writes fail closed under an inter-process lock. If Kokpit is forcibly terminated and a later startup reports a settings-lock timeout, first verify that no Kokpit process or container is using the config volume, then remove only the `settings.yaml.lock` directory; an interrupted `settings.yaml.displaced` transaction is recovered automatically on the next start.

**Add a service tile:**

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000001
    name: Jellyfin
    launch_url: http://192.168.1.10:8096
    icon: jellyfin
    description: Media server
service_tiles:
  - id: 20000000-0000-4000-8000-000000000001
    service_id: 10000000-0000-4000-8000-000000000001
    group: Media
```

**Set the canonical generic tile footprint:**

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000002
    name: Plex
    launch_url: http://192.168.1.10:32400
service_tiles:
  - id: 20000000-0000-4000-8000-000000000002
    service_id: 10000000-0000-4000-8000-000000000002
    footprint:
      columnSpan: 3
      rowSpan: 1
```

The dashboard uses non-configurable 108×60px units with an 8px gap and automatically exposes 3, 6, 9, 12, or 15 columns as the viewport grows. A footprint is the exact number of those units a tile occupies. Generic service cards are always 3×1; compact cards deliberately omit secondary content that does not fit. Widgets use their declared exact canvases. Legacy `size`, `position`, `layout.columns`, `layout.row_height`, and per-group `columns` values are migrated to fixed footprints or removed on load.

**Group services into ordered sections:**

```yaml
groups:
  - name: Media
    collapsed: false  # default expanded; live state is saved per-browser
  - name: Downloads

services:
  - id: 10000000-0000-4000-8000-000000000003
    name: Jellyfin
service_tiles:
  - id: 20000000-0000-4000-8000-000000000003
    service_id: 10000000-0000-4000-8000-000000000003
    group: Media
```

Array order in `groups:` is display order. A group referenced by a service tile but not listed here is auto-appended (today's alphabetical behavior), so this block is optional. Ungrouped tiles render as their own section, placed first or last via `layout.ungrouped: first | last` (default `last`). Groups are collapsible on the dashboard; the `collapsed` key only sets the default — collapse state itself is remembered per device. The Groups tab in the settings panel covers reordering, renaming (cascades to member tiles), declaring, deleting, and setting these options.

**Add a bookmarks tile:**

```yaml
bookmarks:
  - name: Dev
    accent: "#7aa2f7"    # group accent (header + link markers)
    style: list          # list | icon-grid | compact (default: list)
    placement:
      group: Infrastructure  # optional: render inside this group
      size: tall              # optional: tile size preset
    links:
      - name: GitHub
        url: https://github.com
        icon: sh-github        # optional; falls back to favicon, then abbr
      - name: Grafana docs
        url: https://grafana.com/docs
        abbr: GD                # 2-letter fallback when there is no icon
        description: Panels & alerting reference  # shown in list style only
```

A bookmark group renders as a single grid tile holding plain links — useful for links that don't warrant a full service tile. Without `placement`, bookmarks render in an implicit "Bookmarks" section at the end. The Bookmarks tab in the settings panel covers full CRUD, including link ordering.

**Set a tile icon:**

The `icon:` field on a service or bookmark link accepts a full image URL, or a shorthand that resolves to an icon from a public set at render time:

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000004
    name: Sonarr
    icon: di-sonarr        # dashboard-icons
  - id: 10000000-0000-4000-8000-000000000005
    name: GitHub
    icon: sh-github        # selfh.st icons
  - id: 10000000-0000-4000-8000-000000000006
    name: Home
    icon: mdi-home         # Material Design Icons
service_tiles:
  - id: 20000000-0000-4000-8000-000000000004
    service_id: 10000000-0000-4000-8000-000000000004
  - id: 20000000-0000-4000-8000-000000000005
    service_id: 10000000-0000-4000-8000-000000000005
  - id: 20000000-0000-4000-8000-000000000006
    service_id: 10000000-0000-4000-8000-000000000006
```

- `di-<name>` → [dashboard-icons](https://github.com/homarr-labs/dashboard-icons), `sh-<name>` → [selfh.st](https://selfh.st/icons/), `mdi-<name>` → Material Design Icons.
- Anything else (a `http(s)://` URL or an uploaded path) is used as-is. When no icon resolves, tiles fall back to the site favicon, then a letter abbreviation.
- In the service editor, **Browse icons** searches these sets, and **Upload icon** stores a custom image (PNG/JPG/WebP/SVG, up to 2 MB; SVGs are sanitized) in the persisted `data/uploads/` volume.

**External YAML updates:**

Already-open dashboards check the authorized source revision every five seconds
while visible and online. Stable changes refresh services, ordering, bookmarks
and appearance automatically, including removal of old CSS/background values.
Comment-only edits also change the revision. One observer serves each protected
browser surface; it does not fetch the full settings document just to check for
changes, and polling never migrates or rewrites the YAML file.

Unsaved settings, dashboard drafts and form input keep their original baseline.
An external change shows a conflict and blocks stale saves until explicit
reload/discard; a clean idle settings panel adopts the new server snapshot.
Theme previews remain while their appearance draft is active. Successful saves
acknowledge their own revision so they do not produce an external-change notice.

Hidden/offline surfaces are masked and widget/status requests pause. Returning
checks access before revealing content or resuming requests. A failed or invalid
configuration check masks the surface and retries with bounded backoff (up to five
minutes); it retains drafts in inaccessible memory. A confirmed authorization
failure clears drafts and follows the existing login/setup flow. Under normal
connectivity, active-tab authorization changes are detected within the five-second
polling interval plus request/render time. This cannot recall content already
delivered to a public browser. Migration-required configuration remains readable
to allowed viewers, with editing blocked until the operator updates the file.

Initial startup still validates the YAML and deployment key before serving. If
startup rejects invalid YAML, repair the file and restart Kokpit. Automatic
recovery here applies to external edits after a successful startup; revision
polling does not bypass startup validation.

**Unsaved changes and navigation:**

The dashboard, settings sections, and service/bookmark forms track unsaved changes.
App-owned exits offer **Stay**, **Discard and continue**, and **Save & continue**
when a valid save is available. A failed save keeps the draft. Settings tabs retain
their work, and a dashboard draft remains available while navigating within the app.
Reloading or closing a page with unsaved work uses the browser's generic warning;
user activation and platform support determine whether it appears.

Same-document browser Back/Forward cannot be universally cancelled by Next.js.
Kokpit instead retains non-secret draft projections in memory for the lifetime of
the protected layout, shows a recovery notice, and rechecks the authorized server
revision before recovered settings can be saved. Recovery stores at most 32 drafts
of 256 KiB each; oversized drafts show a warning. Save before using history when
that warning appears. Passwords, API keys, raw connection/widget configuration,
TOTP/recovery material and URL credentials/query/fragment values are not retained;
re-enter those edits. Untouched sections and form fields use their saved server
values, so recovering another edit does not strip existing URL parameters.
Explicit URL edits retain only their sanitized values. CSS recovery uses a limited
profile and omits a field if it contains quoted strings, escapes, slashes, `?`,
`#`, `@`, `url()` or custom-property
declarations. Numeric/keyword declarations, variable references and color
functions within that profile remain recoverable; hex colors within CSS, ID
selectors, at-rules and other omitted syntax need re-entry. Separate color
settings retain hex values. Recovery uses no localStorage, sessionStorage, or disk
and is cleared by discard, successful save, sign-out, session loss, or
protected-layout teardown. Full reload, browser/app
termination, or memory eviction can still lose unsaved work.

**Change the theme:**

```yaml
appearance:
  theme: light  # dark | light | oled | high-contrast
```

**Customize the background:**

```yaml
appearance:
  card_blur: 8             # frosted-glass blur (px) on tiles; opaque when unset
  background:
    image: /api/backgrounds/user/abc123.jpg  # uploaded path, or any image URL
    blur: 12               # blur-behind radius (px)
    brightness: 0.7        # 0–1, dims the image
    opacity: 0.4           # 0–1, theme-tinted overlay on top
```

Use `color:` or `gradient:` instead of `image:` for a solid or CSS-gradient background (if more than one is set, `image` wins over `gradient` over `color`). Setting `card_blur` above `0` makes tiles translucent, so the background shows through — otherwise cards stay fully opaque, exactly as before. All of this is also editable from the Appearance tab in the settings panel, including background image upload.

**Inject custom CSS:**

```yaml
appearance:
  custom_css: |
    :root { --color-accent: #f97316; }
```

**Disable authentication** (for trusted local networks):

```yaml
auth:
  enabled: false
```

Or set the environment variable `KOKPIT_AUTH_DISABLED=true`.

Authentication defaults to enabled, including when an `auth` section configures
only the session timeout. Disabling it requires an explicit `enabled: false` or
the environment override above.

Service status checks use saved service URLs, including LAN and Tailscale
addresses. Browser requests identify a saved service rather than supplying a
destination URL. Link-local addresses and known cloud metadata endpoints are
blocked. Redirect responses count as reachable, but Kokpit does not follow them.

## Configuration backups

Sign in as an administrator, save any drafts and open **Settings → Backups**. Confirm your current
password for each operation. The tab and API require authentication even on a
trusted network. When authentication is off, use the host filesystem or enable
scheduled backups in YAML.

**Keep every copy private.** It contains the original integration passwords,
tokens and API keys in plain text. Use HTTPS, restrict filesystem access and
keep a protected off-host copy. Never attach a real backup to an issue.

- **Export settings.yaml** downloads the saved YAML including its comments.
- **Back up now** writes a private copy on the server and displays the filename.
- **Restore settings** replaces the dashboard configuration. Select a trusted
  UTF-8 YAML file, confirm replacement and enter your password. Kokpit validates
  the file and saves the previous YAML before writing. Open the dashboard to
  verify the result. A conflicting edit or failed rollback copy stops the restore.

To move between instances, set up the destination account first. Export on
the old instance and restore on the new one. The destination keeps its own
authentication policy and backup schedule. Check integration addresses, mounted
paths and credentials before importing. A file can change service connections
and custom CSS. Uploaded icons and backgrounds must be copied separately.

The browser accepts current schema-v2 files up to 2 MiB. Expand aliases first.
For older layouts, start an isolated instance with a copy of the old YAML so
Kokpit can migrate it. If login is disabled, copy the migrated YAML directly
from the isolated host. Otherwise sign in and export the migrated file.
To recover without the UI, stop
Kokpit, preserve the current file, copy the desired backup over the configured
settings file, restore permissions and restart. A host-level replacement also
restores the file's authentication policy and schedule. Review both first.

### Automatic local copies

In **Settings → Backups → Automatic backups**, switch the schedule on or off.
Set **Interval (hours)**, **Copies per type** and **Subfolder**, enter your
current password above the panel and select **Save schedule**. Use **Discard
changes** to return to the saved policy. Editing the schedule pauses the other
buttons in this panel. The server continues following the saved schedule until
you save your changes.

The status area shows the **saved** schedule. It displays the latest automatic
copy in the selected folder and the next due time in your browser's local time.
Manual and pre-import copies do not reset this clock. When a copy is due, saving
checks the schedule immediately. Switching off leaves existing copies intact.
Re-enabling with the same folder and interval before the next deadline does
not create another copy. Choosing a new folder starts a separate history.
An empty folder is due immediately. Shortening the interval can also make a
copy due now.

- **Active** means the next deadline is in the future. **Due** means the
  scheduler will check again within a minute while the server is running.
- **Off** has no next deadline. Without a previous automatic copy the panel
  shows **No copies yet**.
- **Needs attention** gives storage or connection guidance. A saved schedule
  can still fail to write a copy. Check permissions, available space and the
  mounted volume. Correct the folder in Settings or repair storage on the host.
  Use **Refresh status** to read the latest result. It also refreshes every
  30 seconds while this tab is open. Refreshing does not trigger a backup.

The panel writes the same top-level `backups` section in `settings.yaml` that
operators can edit directly. The root stays under host control. With login
disabled, use YAML. This example enables daily snapshots.

```yaml
backups:
  enabled: true
  directory: settings
  interval_hours: 24
  keep: 14
```

By default, the root is `.kokpit-backups` beside the settings file. The example
writes to `/data/.kokpit-backups/settings/` in Docker, or
`./data/.kokpit-backups/settings/` on the quick-start host. For another
disk, mount a private writable directory and set `KOKPIT_BACKUP_ROOT` to its
absolute path inside the container. Use a dedicated root for each instance,
outside public, upload and source directories. The filesystem must support
hard links. Give both the backup root and its subfolder mode `0700` and
ownership by the Kokpit process. Kokpit creates private directories when
absent and refuses shared permissions or symlinks on either directory.
The YAML directory is a single subfolder name (1–64 letters,
digits, underscores or hyphens, beginning with a letter or digit).

Scheduling defaults to off. The first due copy runs at startup, on saving
the schedule in Settings, or within a minute of enabling it in YAML. The server checks every minute while running
and resumes based on the latest scheduled file after restart. Set the interval
from 1 to 8760 hours. Keep 1–365 files **per kind** (scheduled, manual and
before-import), default 14. Rotation applies in the selected directory after a
successful write of that kind. Moving directories leaves old copies in place.
Check file timestamps and server logs for storage errors. To use a server copy
in the browser, transfer it privately to your device and select it for restore.

These operations cover configuration only. For full disaster recovery, also
preserve the SQLite database, session secret and uploads. With quick-start
Docker, stop the container and back up the entire mounted data directory,
including hidden files. Preserve any externally configured secrets separately.

## Users and roles

Leave authentication enabled for shared installations. The initial setup
creates an administrator. Accounts from versions before v0.40.0 retain
administrator access on upgrade. Review them under **Account → Users**.

| Capability | Viewer | Administrator |
| --- | --- | --- |
| Read every dashboard page, saved widget, launch link and service status | Yes | Yes |
| Set personal layout, manage own sessions, two-factor authentication and recovery code | Yes | Yes |
| Edit shared pages, settings, connections, icons and backgrounds | No | Yes |
| Test connections, export, restore or manage backups | No | Yes |
| Invite, block, promote, demote or remove other users and revoke their sessions | No | Yes |

Only invite people you trust to see all dashboard data, including linked
URLs and potentially sensitive activity, financial or calendar data.
Hiding a tile is a preference. It does not restrict access. Administrators
can export credentials and control who has access. Disabling authentication
makes the shared editor public and removes account and backup management.
Use HTTPS. Keep the SQLite database and its backups private.

### Invite a user

1. Open **Account → Users**. Pick a username (1–64 ASCII letters, numbers,
   dot, underscore or hyphen) and choose Viewer or Administrator.
2. Select **Create invitation** and confirm with your own password.
   Copy the link immediately and send it privately. Kokpit sends no email.
   Anyone with this link can claim that role until it is used, cancelled
   or expires after 24 hours. If lost, cancel the pending invitation
   and issue another.
3. The recipient opens the full link in a signed-out browser. If the page
   is refreshed before acceptance, reopen the original link. Choose a
   password (at least eight characters and at most 72 UTF-8 bytes). Save
   the one-time recovery code, confirm that it is stored safely and sign
   in with the assigned username.
4. Use **Account → Security** to enroll in two-factor authentication,
   replace a recovery code or revoke a personal device. Only the newest
   code works. If two devices replace the code at once, keep the code
   shown on the successful device.

### Manage access

Select **Refresh** to update the list. Expand **Active sessions** to see
devices, revoke a specific session or sign another user out everywhere.
Changing a role, blocking, unblocking or deleting a user revokes their
sessions and any pending invitations they issued. A blocked user cannot
sign in until unblocked. Changing a role requires signing in again.
Deletion permanently removes that account and its preferences. An
administrator cannot block, demote or delete their own account.

### Personal dashboard

Open **Account → My layout**. Set a start page, uncheck service tiles to
hide them, or use the arrows to reorder tiles within a group.
**Save my layout** opens your dashboard. A direct page link takes
precedence over the personal start page. **Use shared layout** clears
your overrides. Collapsed groups are remembered by account and page on each browser. Shared edit mode shows all placements, including hidden
tiles. Personal layouts, credentials, sessions and invitations live in
`users.db` and stay on this installation during YAML import and export.
If you also need to restore accounts, make a consistent SQLite backup
separately. Avoid running older versions against a shared installation
because they do not enforce roles.

## Login sessions

Password login and TOTP verification each allow at most ten failed or pending
attempts per account in a fifteen-minute window. Disabling 2FA shares the account's
TOTP allowance and requires your current password plus an authenticator code.
Password recovery has a separate allowance of ten failed or pending attempts per
username per hour. A successful login or recovery releases its
own attempt; issuing a TOTP challenge releases only the password-step attempt.
Earlier failures remain until the window ends, and fresh challenges do not reset
the account's TOTP allowance. A shared rolling budget also permits at most 100
login, TOTP and recovery checks in any sixty seconds across all accounts, including
successful checks and requests for unknown usernames. Counter keys contain hashes
rather than raw usernames, and the shared budget bounds stored counters. Limits persist in SQLite across
restarts and do not trust forwarded IP headers. A blocked request
returns HTTP 429 with `Retry-After` in seconds.

Each password-authenticated TOTP challenge has a unique random identity and a
fixed five-minute expiry. Its five-attempt allowance and single-use state are
stored in SQLite, so restarting Kokpit or using another process cannot reset
the allowance or replay a completed challenge. Distinct challenges may still
accept the same current authenticator code. At most 16 active challenges per
account and 1,024 unexpired challenge records are retained; capacity refusal
returns 429 with `Retry-After` without evicting an active challenge. Login must
restart after expiry, exhaustion or consumption. If writing the browser cookie
fails, its new session is revoked and login must restart; a failed session
insertion rolls the transaction back and allows a retry.

**TOTP upgrade:** challenges issued before durable challenge storage was added
must restart the password step. Existing opaque login sessions remain valid.
Cooperating processes must share the same SQLite file on a supported local
filesystem and the same server signing secret; separately replicated databases
are not supported.

Kokpit keeps you signed in by default. Each browser has a revocable session stored
in `data/users.db`; only a hash of its random cookie token is stored. Preserve the
`/data` volume across container upgrades and restarts.

In **Settings → Authentication**, you can view signed-in browsers and last-used
times, sign out one browser, or sign out all other devices/all devices. Controlling
other sessions and changing authentication settings require your current password.
Enabling or disabling 2FA requires your password plus a current authenticator code.
Either change signs out other devices. Password
recovery and the emergency reset command sign out every device and invalidate
pending 2FA login challenges.

The browser cookie lasts up to a year and renews silently when you return to Kokpit
and while the dashboard is open. Clearing cookies, private browsing, browser
retention policies, or losing the database can still require another login.

An optional inactivity limit is available for shared devices:

```yaml
auth:
  enabled: true
  session_idle_timeout_hours: 0  # 0 or omitted: no automatic expiry
```

A positive whole number (up to 8760) expires a new session after that many hours
without authenticated dashboard requests. Dashboard/widget polling counts as
activity; silent cookie renewal does not. This measures request inactivity, not
keyboard or mouse inactivity, so a dashboard that keeps polling can remain active.
Widget and service-status polling pauses while the document is hidden, the
browser reports offline, or the dashboard's access/configuration gate is closed.
An idle-limited session can therefore expire while you are away; returning follows
the normal login flow. Silent cookie renewal cannot revive an expired session,
and no hidden keepalive is sent to extend the inactivity deadline.
Changing the setting affects new sessions; revoke existing sessions to enforce a
new policy immediately. The UI saves this setting back to YAML.

**Upgrade:** older JWT cookies require one new login. The legacy
`session_ttl_hours` key is accepted but no longer controls login expiry; saving
authentication settings replaces it with `session_idle_timeout_hours`. Persistent
sessions no longer depend on the signing secret. To revoke them, use the session
controls or reset the password.

API clients calling authentication mutation endpoints must send
`X-Kokpit-Request: 1`; cross-site browser mutations are rejected. Tokens should never
be copied into URLs, logs, or browser local storage.

## API request limits

JSON mutation endpoints accept an object, with endpoint-specific field checks.
Malformed JSON or a primitive/array body returns `400`; bodies above these limits
return `413`. Limits count actual streamed UTF-8 bytes, including when
`Content-Length` is missing or incorrect.

| Request | Body limit |
| --- | --- |
| Setup, authentication, user management and invitation JSON | 16 KiB (16,384 bytes) |
| Icon detection JSON | 64 KiB (65,536 bytes) |
| Widget connection-test and personal layout JSON | 256 KiB (262,144 bytes) |
| Backup JSON | 4 MiB + 16 KiB for the JSON envelope, 2 MiB for imported YAML |
| Settings PATCH JSON | 2 MiB (2,097,152 bytes) |
| Saved-service ping JSON | 1 KiB (1,024 bytes; existing limit) |
| Icon multipart upload | 2 MiB decoded file plus 64 KiB total multipart overhead |
| Background multipart upload | 8 MiB decoded file plus 64 KiB total multipart overhead |

Upload envelope limits include every field, filename and boundary; excessive
extra fields can return `413` even if the selected file is small. Existing file
type, content and sanitization checks still apply. Normal-sized clients retain
their existing content-type requirements and error response shapes. Protected
routes authorize before parsing; settings writes recheck the current session,
configuration and revision after parsing. An unauthorized malformed request may
therefore return `401` before JSON validation.

The authentication transport limit is separate from bcrypt's password policy.
Existing passwords that cannot fit in the 16 KiB JSON envelope require the host
password-reset utility; this limit does not silently truncate password input.
Large deployments can edit YAML directly when a complete settings payload exceeds
the API limit. A validated 1,000-service/1,000-tile dashboard with 256 KiB custom
CSS and representative configs for all registered widgets fit the selected limits.

## Dashboard pages

Use the pencil on the dashboard and select **+ New page**. Give the page a
name and an optional emoji or short text icon. Choose a tab to edit that
page. Drag tabs or use **Manage pages** and the left/right arrows. On a
narrow screen, scroll the tab strip sideways.

- **Edit page** changes the label and icon without changing the address.
  **Set as start page** selects what opens at `/`. Copy a tab link to share
  its stable `/?page=media` address. Unknown IDs open the start page.
- **Move tiles** transfers a service tile or bookmark group with its group
  name and size. To create a group, assign that group on a tile and use
  the group menu to declare it. Each page orders its groups independently.
  Settings → Groups configures the base page. Items added via Settings
  start there. Bookmark group names must be unique across pages.
- **Duplicate page** creates independent placements and copies bookmarks.
  The service catalog, names and connections are shared. A protected,
  unregistered widget configuration can be moved but cannot be cloned.
- **Delete page** removes its placements and bookmarks after confirmation.
  The original Home page can be renamed and reordered. It stays as the
  base for existing configurations and unassigned tiles.
- **Save & exit** commits all pages together. **Discard** cancels the draft.
  Page tabs organize a shared dashboard and provide no access isolation.

Existing dashboards load as Home without rewriting the file. Configure up to
64 pages in display order. Keep the ID `home` for the base page. For other IDs
use 1–64 lowercase letters, digits, hyphens or underscores, starting with a
letter or digit. Specify at most one default. Add `page: media` to an existing
`service_tiles` or `bookmarks` entry to place it on the example page.

```yaml
pages:
  - { id: home, name: Home }
  - id: media
    name: Media
    icon: "🎬"
    default: true
    ungrouped: first
    groups:
      - { name: Watch, collapsed: false }
```

## Edit Mode

An empty dashboard shows a welcome card. When editing is allowed and no services
are saved, it offers **Add your first service** and **More tile options**. These
open the existing service, widget-preset and bookmark forms in edit mode;
changes are staged until **Save & exit**, while **Discard** leaves the saved
configuration intact. Merely opening or cancelling the flow does not create
anything. Catalog services without placed tiles remain saved: the editable card
offers **Add a tile** and **Manage saved services**. The latter opens the general
**Settings** page; select its **Services** tab to manage the catalog. Read-only
viewers see guidance to ask an administrator or update the configuration file,
instead of edit buttons. Declared empty groups do not hide the card;
bookmark-only dashboards and placed service tiles do. The same layout remains
configurable through `settings.yaml`, without a required onboarding wizard.

Click the pencil icon in the navbar (or press `Mod+E` — Cmd+E on macOS, Ctrl+E on Windows/Linux) to edit the dashboard in place. Edit mode follows the same access as `/settings` — administrators when authentication is enabled, or everyone if `auth.enabled: false`. Outside edit mode, the dashboard is unchanged and read-only, exactly as it renders today.

While editing:

- **Reorder tiles** by dragging them — within a group, or across groups (dropping a tile into another group's grid reassigns it there). Drag a group's header to reorder whole groups. Dragging uses an 8px pointer-activation threshold so taps and scrolling don't start a drag, which is also what makes it work on touch. Full keyboard support too: Tab to a tile's drag handle, press Space to pick it up, arrow keys to move it, Space again to drop.
- **Configure a tile** from its kebab menu: **Edit** opens the same service/bookmark form used elsewhere; widgets expose only the exact footprints their renderer declares, alongside **Duplicate** and **Remove**.
- **Add a tile** with the **+ Add** button — a blank service, one of the widget presets, or a bookmark group, dropped into whichever group you opened it from. Empty named groups show a dashed ghost tile with "This group is empty"; activate it with a pointer or keyboard to open the same picker with that group preselected. Adding or dragging a tile into the group replaces the empty state; removing its last tile brings it back. Ghost tiles appear only while editing and are never saved as dashboard content.
- **Manage a group** from its header kebab: rename (cascades to every member service and bookmark, and carries over the collapse state), declare it for ordering, or delete it (members become ungrouped).
- **Save or discard** from the persistent edit bar. It tracks how many top-level sections changed; **Save & exit** writes everything in a single atomic request to `settings.yaml`, **Discard** drops the staged changes and returns to the live dashboard.

The **Settings** page also checks the revision on every save. If another tab or
an external YAML edit changes the file, including comments or formatting, a
reload notice appears. Reloading discards the local draft and loads the latest
settings.

**Conflict safety:** edit mode captures the config revision when you enter. If `settings.yaml` changes on disk while you're editing — a hand edit, another tab saving first — Save is rejected instead of silently overwriting, and the edit bar shows a "changed on disk" notice with a **Reload** action to pull the new version before you try again.

## Account Recovery

Kokpit doesn't collect an email address or phone number, so password recovery works differently than most apps.

**Password length and upgrades.** Newly created or replacement passwords keep the
existing minimum-length policy and have a maximum of **72 UTF-8
bytes**, matching bcrypt's full-input boundary. The setup form, recovery reset,
shared hashing policy and emergency reset utility enforce the same maximum.
Emoji and other non-ASCII characters may occupy multiple bytes; passwords are
never normalized or silently truncated by the new-password flows.

Existing bcrypt passwords still use legacy comparison during login and current
password confirmation, so an old password longer than 72 UTF-8 bytes continues
to work within the auth request-body limit. That comparison checks only its
first 72 bytes: different suffixes can still match until the password is
deliberately replaced. Kokpit does not infer the original suffix or rehash an
accepted candidate automatically. After a successful login using an overlong
candidate, the authenticated dashboard recommends replacement through your saved
recovery code or the emergency host reset below. With 2FA, this recommendation
becomes available only after the second factor succeeds; its boolean hint stays
in server-side challenge/session metadata rather than readable JWT claims.

The separate auth JSON transport limit is 16 KiB for the entire encoded request;
it does not redefine the 72-byte new-password rule. An exceptional preexisting
password that cannot fit that request must be replaced using the host reset.

**Recovery code (self-service).** When you complete the setup wizard, Kokpit shows you a one-time recovery code (`xxxxxxxx-xxxxxxxx-xxxxxxxx-xxxxxxxx`). Save it in a password manager — it's shown exactly once and is the only way to reset your password from the web UI. If you forget your password:

1. Click **Forgot password?** on the login page.
2. Enter your username, recovery code, and a new password.

Redeeming the code resets your password only. If you have 2FA enabled, you'll still need your authenticator app to sign in afterward — a leaked recovery code can't bypass 2FA on its own. The code is single-use; after redeeming it, generate a new one from **Settings → Authentication → Generate new recovery code** (this requires your current password).

**Lost the recovery code too?** If you're locked out entirely — forgotten password, and no recovery code, and (if applicable) no TOTP device — you can reset your password directly from the host or container running Kokpit, the same access level already required to read `data/users.db`:

```bash
# Docker
docker compose exec kokpit npm run reset-password

# Bare metal / local dev
npm run reset-password
```

This walks you through setting a new password, and optionally clearing 2FA and/or the saved recovery code, directly against the database.

## Service reachability

Service indicators check the service's saved launch URL from the Kokpit server.
Dot is the default; choose **Status indicator → Badge** in Add/Edit Service for a
short text label. The setting is shared by every tile of that service and persists
as `services[].statusStyle: dot | badge` in `settings.yaml`. Hover the indicator
or focus its tile/link to read the observed HTTP status, server-to-service
latency, and when the check completed. Escape dismisses the tooltip. For tiles
whose widget contains separate links, the indicator has its own keyboard stop.
Non-HTTP(S) launch links (such as `steam:` or `ssh:`) remain launchable and do not
participate in reachability checks.

- **Reachable:** a 2xx response arrived.
- **Reachable, qualified:** a redirect, authentication requirement (401/403),
  unsupported HEAD method (405/501), or another HTTP client error arrived.
  These responses establish reachability without proving application health.
- **Reachable, degraded:** the service returned another 5xx error.
- **Unreachable from Kokpit:** a DNS, connection, TLS, or five-second probe timeout
  prevented a response. This describes Kokpit's network path to the service.
- **Status unavailable:** dashboard authentication/configuration, probe capacity,
  safety restrictions, or the checker prevented a usable observation. A hollow
  dot distinguishes this from an unreachable service; prior observations remain
  available in the tooltip.

Checks use `HEAD` only, never follow redirects, and never inject integration
credentials. A 405/501 does not trigger an automatic GET fallback. Configured LAN
destinations remain supported within the existing SSRF restrictions. Results are
shared across tiles/tabs handled by the same Kokpit server process;
cached results retain their original timestamp and latency. Latency stops when response headers arrive and measures neither page
load time nor the browser's connection. This indicator does not check application
dependencies or authenticated functionality.

The dashboard uses one shared browser polling owner per protected surface, sending
`GET /api/status?ids=<UUID>,<UUID>` batches of at most 20 unique service IDs.
Duplicate tiles join the same subscription. Hidden/offline, edit-preview and
access-gated surfaces do not poll; late responses cannot update a replacement
service destination. Visible polling retains the existing session-activity policy.

The server queues at most 100 pending checks and runs at most eight guarded HEAD
requests concurrently. Each check has a five-second hard timeout. A request-driven,
process-local cache holds at most 500 entries: successful HTTP observations are
reused for 30 seconds, while transport/checker failures back off per service from
30 seconds to five minutes and reset after recovery. No recurring upstream checks
run without dashboard requests. Different server processes maintain separate
caches. Large dashboards use sequential batches, so a slow or queued service can
delay its batch; browser polling never overlaps itself. Closing one browser does
not cancel work another browser may be sharing.

The batch response is `{ "statuses": { "<UUID>": <probe envelope> } }`. IDs resolve
only to saved HTTP(S) launch URLs. Authentication and confirmed configuration are
checked before admission and again after awaiting observations; queued checks
validate their configuration generation before starting. Unknown IDs or invalid
URLs reject the entire batch before any outbound work. Responses use
`Cache-Control: private, no-store` and `Vary: Cookie`; URLs, credentials and private
upstream error text are excluded. Configuration changes invalidate earlier work.
HTTP 400 means invalid/missing IDs (1–20) or launch URL; 401 means unauthorized;
404 means unknown saved service; 409 means configuration changed or is unavailable.

For example:

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000001
    name: Example
    launch_url: https://example.com
    statusStyle: badge
```

The legacy single-service endpoint remains available for existing API clients.
Its existing three-second cache and request contract are retained independently
of the dashboard's batched scheduler.

`POST /api/ping` accepts `{ "serviceId": "<saved service UUID>" }`, rather than a
caller-supplied URL. HTTP 200 probe envelopes retain `ok` and, for received HTTP
responses, `status`. Additive `reachable`, `assessment`, `reason`, `checkedAt`
(UTC epoch milliseconds), and `responseTimeMs` distinguish observations from
checker failures:

| `reachable` | `assessment` values | `reason` values |
| --- | --- | --- |
| `true` (`ok: true`, with `status`) | `reachable`, `redirect`, `authentication-required`, `access-restricted`, `method-unsupported`, `http-error`, `degraded` | Omitted |
| `false` (`ok: false`) | `unreachable` | `timeout`, `connection-failed`, `dns-failed` |
| `null` (`ok: false`) | `unavailable` | `capacity`, `probe-blocked`, `checker-failed` |

`ok: true` includes reachable HTTP errors. `reachable: false` means a transport
failure; `reachable: null` means no service observation was possible. Capacity,
safety and checker failures use the HTTP 200 probe envelope above; latency can be
`null` when no probe ran. Public failure reasons exclude upstream error text.

Controlled request/authentication/configuration errors instead return only
`{ "error": "<message>" }`, without `ok` or probe metadata: HTTP 400 for invalid
JSON, service IDs or launch URLs; 401 for missing/expired dashboard authorization;
404 for an unknown saved service; 409 for changing/unavailable configuration;
413 for a body exceeding 1 KiB; and 415 for a non-JSON content type. Check the HTTP
status before interpreting a response as a service observation.
Status colors use `--color-success`, `--color-warning`, `--color-error`, and
`--color-text-muted`; ordinary custom CSS can override them.

## Widgets

Saved-widget requests share successful results within each Kokpit server process.
Equivalent tiles and browser tabs use one upstream operation, with a reuse window
of at most five seconds and never longer than the requesting tile's effective
polling interval. Widgets with automatic refresh disabled share only simultaneous
work. Existing widget polling intervals and integration-specific caches remain
unchanged; the reuse window can add up to five seconds of data age.

Each request still checks the current configuration, saved tile, widget inputs
and authorization. Credentials, options, widget type and footprint keep different
requests separate. YAML changes, including comments, invalidate retained results;
an in-flight result from an older configuration is rejected rather than returned.
Session revocation is checked again before returning data. Connection tests and
authentication responses are outside this cache, and HTTP responses use
`Cache-Control: private, no-store`.

The process-local cache retains at most 256 successful results and 16 MiB of
serialized UTF-8 payloads, with a 1 MiB per-result retention limit. Larger valid
results are still returned without retention. At most 64 distinct upstream
operations run through this cache at once, including old-generation work. A hard
timeout ends consumer waits and sharing for that attempt, but its upstream slot
remains occupied until the actual load settles, even if it ignores cancellation.
Existing pending identities can still be joined, and fresh cached successes remain
available at capacity. New work receives retryable `503` / `widget_busy` with
`Retry-After: 1`; loads that never settle keep their slots rather than allowing
unbounded replacement work. Failures are not cached, and client stale-data behavior
is unchanged. These limits bound retained serialized data, not the server's total
heap usage. A tab aborting its browser request does not cancel shared work needed
by another tab. No external cache service is required, and separate server
processes have independent caches.

Widgets display live data from your self-hosted services and opt-in external APIs directly on a service tile. Each widget polls its data source on a configurable interval.

Automatic widget and service-status refreshes run only while the dashboard is
visible and the browser does not report offline. Each refresh finishes before the
next interval starts, so slow requests can complete. Failures retain the last
successful data and retry with exponential backoff and bounded jitter, capped at
five minutes (or the configured interval if longer); valid `Retry-After` guidance
is bounded too. Returning refreshes data that is due or recovering, while recent
successful data stays in place. Explicit refresh joins an active request and can
bypass failure backoff, subject to a one-second minimum retry gap. An interval of
`0` keeps its initial/manual behavior; focus or reconnect does not enable recurring
polling. Changed saved fetch inputs can still trigger one new payload.
Terminal configuration/identity failures wait for changed fetch inputs or an
explicit retry after reconciliation, so an unchanged invalid target cannot loop.

### Search

Add a **Search** tile for a native browser search form. No service integration, API key or search-API subscription is needed. Queries go directly from the viewer’s browser to the configured engine; Kokpit does not proxy them or embed result lists.

1. Select **Search** and set the tile **Name**. Defaults are ready to save: **Search URL** `https://duckduckgo.com/` and **Query parameter** `q`. DuckDuckGo documents its [query and fixed URL settings](https://duckduckgo.com/duckduckgo-help-pages/settings/params). For Google, use `https://www.google.com/search` with `q`; Google’s [results-URL instructions](https://support.google.com/chrome/answer/95426) verify that endpoint/query name. That page uses `%s` for Chrome configuration; Kokpit stores the endpoint and parameter separately and does not substitute templates.
2. For a custom engine, copy its actual HTTP(S) **GET results endpoint** and exact query-name contract. A [SearXNG instance supports `/search` with `q`](https://docs.searxng.org/dev/search_api.html), for example `https://search.example.com/search` after replacing the host; retain any real proxy path. Use the normal HTML results page, omitting `format=json/csv/rss`. Search URL accepts at most 2,048 characters and rejects embedded username/password or fragments. Query parameter is a single case-sensitive name, 1–80 characters, without whitespace, `&`, `=`, `#` or `?`. Enter `q`, not `?q=words`, `{query}` or `%s`. Fixed non-query URL parameters (including repeated values) are preserved; all existing values of the chosen query name are replaced. For example, keep `?language=en` for SearXNG or `?kl=us-en` for DuckDuckGo.
3. Optionally set **Engine name** (up to 80 characters) for the caption/accessible search label. Empty uses DuckDuckGo, Google or the normalized endpoint host/port. Name and Engine name label the UI without choosing a destination. **Open results in a new tab** defaults to enabled; off replaces the dashboard tab. Browser preferences can choose a tab/window. New result tabs have no opener/referrer; browser/provider history policies still apply.
4. Choose **Wide 6×2** (default, including existing Search tiles without explicit geometry) or **Compact 3×2**. Both show the same shared input, button and engine/tab caption, with keyboard submission and dashboard theme colors. Existing saved/implicit Wide geometry remains Wide. Leave **Refresh interval (ms)** empty: default `0` disables routine option refresh. An override of at least `5000` (five seconds) only reloads Kokpit’s saved options; it never polls the engine or fetches results/suggestions.
5. Save the form and finish the normal dashboard save flow. On the tile, enter a query and press **Enter** or **Search**, then check the actual engine, fixed settings and tab behavior. There is no **Test connection** action. The editor can flag invalid option formats; saving does not contact the engine or prove reachability/compatibility. Search text is trimmed, blank queries are blocked and the input accepts up to 500 characters. The browser encodes normal text through [native GET form submission](https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#form-submission-algorithm); do not pre-encode it.

**When navigation fails:** the endpoint must be reachable from each viewer’s browser; LAN/VPN destinations are allowed when that viewer can reach them. `localhost` refers to that device, not the Kokpit container. Check host/port, proxy path, browser DNS/certificates and the provider’s normal browser login. Prefer HTTPS when available; browsers can warn about or block HTTPS-to-HTTP form submission. A provider needing custom request headers or POST-only submission does not fit this native GET form. If a home page or JSON opens, check the endpoint, query name and fixed format options. To restore defaults, clear Search URL/Query parameter in the editor and save, or omit those YAML keys rather than assigning empty strings. A saved-options warning concerns Kokpit configuration/session availability; it does not prove the engine is down. Existing typed input remains through a failed options refresh.

```yaml
services:
  - id: "10000000-0000-4000-8000-000000000001"
    name: Search
    icon: /icons/search.svg
service_tiles:
  - id: "20000000-0000-4000-8000-000000000001"
    service_id: "10000000-0000-4000-8000-000000000001"
    footprint: { columnSpan: 6, rowSpan: 2 }
    widget:
      type: search
      config:
        search_url: https://search.example.com/search?language=en
        query_parameter: q
        engine_name: SearXNG
        new_tab: true
```

Engine settings are public tile options, so do not put tokens or other secrets in the search URL. Kokpit’s widget stores no search history, but GET queries are visible in the destination URL and can appear in browser/provider history. The tile can have an independent service launch URL; only its header becomes a link, leaving search controls accessible and choosing their destination solely from Search URL.

### Calendar

Add a **Calendar** tile for a read-only upcoming agenda. Both **Agenda (3×4)** and **Detailed (6×4)** keep the same configured events and keyboard scrolling. Events are grouped by local day, with all-day entries before timed entries on that day. Detailed adds location and description. Date badges use the shared informational color; times use the tile's time zone. All-day dates retain their original day and show the inclusive last day of a multi-day event. Tentative and in-progress events are explicitly labeled.

The reusable **Calendar** service connection accepts either:

- A **CalDAV collection URL**, such as `https://cloud.example.com/remote.php/dav/calendars/me/personal/`. Use the calendar collection itself, not a discovery/account URL or an ICS download link. Enter both **CalDAV username** and **CalDAV password**, or leave both empty for an unauthenticated collection. App passwords are recommended where supported. LAN collections are supported. Only read-only `REPORT` queries are sent; there is no event creation or editing.
- A **public Google calendar ID**, usually an email address such as `example@group.calendar.google.com`, plus a **Google API key** with Google Calendar API enabled. Find the ID under Google Calendar **Settings → Integrate calendar**. API-key access requires the calendar to be public; private calendars and OAuth login are outside this widget's scope. Leave CalDAV credentials empty. Requests use Google's fixed HTTPS endpoint; the key is sent in a header.

Add/Edit Service includes one numbered guide with clearly marked CalDAV and public Google paths, field/footprint help, troubleshooting and the common outdated-instructions/GitHub-issue notice. The guide’s documentation link opens this reference, with primary provider sources for both flows.

**CalDAV setup (Nextcloud example):**

For a collection already allowing anonymous REPORT, skip credential creation and leave both CalDAV fields blank. Do not turn off authentication to make this possible. Nextcloud personal collections normally use the authenticated steps below.

1. For a calendar you own in Nextcloud, open **Calendar → … → Edit and share calendar → Internal link → … → Copy internal link**. Use the actual collection URL, normally ending in `/remote.php/dav/calendars/<login>/<calendar>/`, including its exact path and final slash. **Copy public link** gives a sharing page; **Copy subscription link** and Export give a feed/download. A general `/remote.php/dav` or account URL requires discovery, which Kokpit does not perform. Incoming shared/delegated calendars can hide the Internal link control; obtain that account’s actual collection URL through the provider’s CalDAV client/discovery tools rather than guessing.
2. Open **avatar → Personal settings → Security → Devices & sessions**. Enter **Kokpit** as **App name**, select **Create new app password**, and copy the dialog’s **Login** and **Password** immediately. Reuse a known existing Kokpit app password when appropriate. Nextcloud shows the generated password once, and accounts with 2FA require an app password for these clients.
3. Enter the collection URL as **Calendar**, the supplied Login as **CalDAV username** and the app password as **CalDAV password**. Leave **Google API key** unconfigured. Other CalDAV providers have their own collection/app-password procedure; Kokpit supports Basic username/password authentication, or both fields blank for a collection already allowing anonymous REPORT. Do not disable provider authentication to connect.

The official [Nextcloud calendar guide](https://docs.nextcloud.com/server/stable/user_manual/en/groupware/calendar.html), [device/app-password guide](https://docs.nextcloud.com/server/stable/user_manual/en/session_management.html) and [client authentication guidance](https://docs.nextcloud.com/server/stable/user_manual/en/groupware/sync_android.html) support this flow. Exact menu/link behavior was checked in tagged [Calendar 6.6.3](https://github.com/nextcloud/calendar/blob/v6.6.3/src/components/AppNavigation/EditCalendarModal/InternalLink.vue) and [Nextcloud 35’s password dialog](https://github.com/nextcloud/server/blob/stable35/apps/settings/src/components/AuthTokenSetupDialog.vue). A provider account/app password can have broader permissions even though Kokpit only sends read-only REPORT queries.

**Public Google setup:**

1. Use a calendar intended for public viewing. On a computer, open its **Settings and sharing → Access permissions for events → Make available to public**. Select **See all event details** only if those details should be public. Under **Integrate calendar**, copy **Calendar ID**, such as `example@group.calendar.google.com`. Do not paste an embed/share/iCal URL or the authenticated `primary` alias.
2. In Google Cloud, select/create a project, then **APIs & Services → Library → Google Calendar API → Enable**. Open **Credentials → Create credentials → API key → Copy**. Use a dedicated Kokpit key or an existing key already configured for this Calendar API use.
3. Open the key’s **API restrictions → Restrict key → Google Calendar API → Save**. When fixed public egress IPs are available for Kokpit, also use **Application restrictions → IP addresses**, add those addresses and save. Use the public server egress Google sees, including relevant IPv4/IPv6/VPN/NAT routes; browser HTTP-referrer/mobile-app restrictions do not match Kokpit’s server-side requests. Create a dedicated key rather than narrowing a key shared with unrelated APIs.
4. Enter **Calendar ID** as Calendar and the key string as **Google API key**; clear both CalDAV fields. The key identifies a Cloud project/quota and does not grant user access or make a public calendar private. Private Google/OAuth and service-account login are outside this widget’s connection modes; Workspace administrators can restrict public sharing.

See Google’s official [public sharing](https://support.google.com/calendar/answer/37083), [Calendar ID lookup](https://support.google.com/calendar/answer/44105), [API enablement](https://developers.google.com/workspace/guides/enable-apis), [API-key creation](https://developers.google.com/workspace/guides/create-credentials) and [key restrictions](https://docs.cloud.google.com/docs/authentication/api-keys) instructions. Requests use Google’s fixed HTTPS endpoint with the key in `X-Goog-Api-Key`.

**Save and retained credentials:** choose the options below, use **Test connection** when enabled and wait for **Connection OK**, then save; otherwise save and check the dashboard. Credentials stay server-side and are retained only for an unchanged **Calendar text value**. This field is compared as text, so even a CalDAV trailing-slash edit requires re-entering the applicable secret. Username is outside the automatic destination scope; enter the correct password when changing accounts. Changing only tile options retains the connection. Blank saved-password inputs retain their values: use **Clear saved credential** for an old secret that the other provider path must leave empty, and clear unused CalDAV username too.

Calendar requests never follow redirects: use the collection’s final URL, including its canonical slash and real proxy prefix. HTTP(S) collection URLs with embedded credentials or fragments are rejected. A proxy must allow REPORT and preserve Basic Authorization. Private/container collection addresses remain supported when reachable from Kokpit; the optional service launch URL opens the provider’s WebUI independently. Prefer HTTPS when sending credentials.

Each tile configures **Days ahead** (1–30, default 7), **Event limit** (1–50, default 10, shared by both footprints), and a valid IANA **Time zone** (default `UTC`, for example `Europe/Warsaw`; invalid names are rejected). The header’s event count is capped by the configured display limit. Events are ordered by local day with all-day entries before timed entries on that day; Detailed adds information rather than a larger event set. The window starts at the last fetch and extends by that many 24-hour periods; ongoing events are included. Floating CalDAV times use the calendar's `X-WR-TIMEZONE`, including a custom zone backed by an embedded definition, or the tile's time zone when absent. RRULE meetings, explicit RDATE dates, excluded dates, moved instances and cancellations are handled server-side. RDATE periods (a start plus duration/end) and recurrence ranges (`THISANDFUTURE`) are currently unsupported and produce an error rather than an incomplete or outdated agenda. All-day end dates are exclusive in the source and rendered inclusively.

```yaml
services:
  - id: "10000000-0000-4000-8000-000000000001"
    name: Calendar
    icon: /icons/calendar.svg
    integration:
      type: calendar
      config:
        calendar: https://cloud.example.com/remote.php/dav/calendars/me/personal/
        username: me
        password: your-app-password
service_tiles:
  - id: "20000000-0000-4000-8000-000000000001"
    service_id: "10000000-0000-4000-8000-000000000001"
    footprint: { columnSpan: 6, rowSpan: 4 }
    widget:
      type: calendar
      config:
        days_ahead: 7
        max_items: 10
        timezone: Europe/Warsaw
```

Refreshes every five minutes, with a fifteen-second fetch deadline for slow or paginated providers. A valid empty calendar shows “No upcoming events”; refresh errors retain the last event list and scroll position with the shared warning. Each response is bounded to 2 MiB of UTF-8 data; CalDAV XML rejects DTDs and excessive nesting. Synchronous iCalendar parsing/expansion runs in a worker with a two-second budget, a memory cap, a 5,000-instance cap, and at most four active parsers. Unreadable or excessive responses show an error instead of a misleading partial agenda. Calendar text is rendered as text, and only HTTP(S) event links are clickable.

### Kopia local snapshots

Choose **Kopia Snapshots** and enter the private Prometheus-compatible base URL
(including any tenant prefix) and the expected source labels, e.g. `documents, projects`.
An optional HTTPS bearer token needs monitoring read access only. Keep repository
passwords out of the widget. The server issues a fixed instant query to `/api/v1/query`.

| Connection field | Value |
| --- | --- |
| `url` | Monitoring base URL, including any tenant prefix |
| `sources` | Comma-separated list of 1–32 unique expected labels |
| `api_token` | Optional monitoring read token for HTTPS. Enter it privately in the editor when required. |

Example entries for a schema-v2 settings file:

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000001
    name: Local snapshots
    integration:
      type: kopia
      config:
        url: http://monitoring:8428
        sources: "documents, projects"
service_tiles:
  - id: 20000000-0000-4000-8000-000000000001
    service_id: 10000000-0000-4000-8000-000000000001
    widget:
      type: kopia-snapshots
```

The collector must publish `kopia_collection_success` (0 or 1) and
`kopia_collection_timestamp_seconds` (Unix seconds). For each expected `source`
it publishes `kopia_source_present` (0 or 1). A catalogued snapshot also has
`kopia_last_snapshot_success` (0 or 1) and `kopia_last_snapshot_timestamp_seconds`.
`kopia_last_success_timestamp_seconds` is present when a successful local snapshot
was recorded in the collector's catalogue window. Use a monitoring view of one
collector with consistent target labels across all six gauges.

A collection older than 20 minutes, a failed collection or missing collector
data makes current coverage unknown. Each expected source gets its own row
after a fresh collection. Times are UTC. A recorded success older than 30 hours
is overdue; after 48 hours the tile shows the longer delay. The latest saved
snapshot can be incomplete even when a previous success is recent. A backup
attempt can fail before writing a snapshot. Job outcomes, off-site replication
and successful restores require separate evidence.

### Hermes AI agent

Add a **Hermes Overview** tile and enter the **API server URL** (for example,
`http://hermes:8642`) and **API server key** (`API_SERVER_KEY`). Enable Hermes's
API listener with `API_SERVER_ENABLED=true` and start its gateway. Kokpit must be
able to reach that listener from its own container; `localhost` refers to the
Kokpit container. A reverse-proxy base path or Hermes `/p/<profile>` prefix is
preserved. Use the listener root, rather than appending endpoint routes such as `/v1` or `/health`. Retain real proxy mounts, including `/api` when that is the configured prefix: a base of `https://host/api/` fetches `https://host/api/health/detailed`.

Add/Edit Service includes numbered instructions, field help, troubleshooting and the shared outdated-instructions/GitHub-issue notice. On the Hermes host, edit its `.env` (normally `~/.hermes/.env`) and enable the API. For the selected gateway profile, look for the effective existing `API_SERVER_KEY` in its `.env`, or a `key` under `gateway.api_server`, `gateway.platforms.api_server` or `platforms.api_server` in `config.yaml`; environment settings take precedence. Only when all are unset, generate a key locally with `openssl rand -hex 32` and save its output as `API_SERVER_KEY`. Current Hermes rejects placeholder keys and keys under 16 characters. Paste the bare value into Kokpit, without the variable name, `Bearer` or quotes. Kokpit trims surrounding whitespace and accepts only visible ASCII without spaces, up to 4,096 characters. Hermes can accept keys with embedded spaces or Unicode that Kokpit rejects; do not alter the pasted value. Such keys require a deliberate upstream rotation coordinated with other clients, or leaving the widget unconfigured. This is the Hermes API server key, not a model-provider credential. The key also permits agent actions, including terminal commands; keep it private and allow only trusted clients over HTTPS or a private network.

The listener defaults to `API_SERVER_HOST=127.0.0.1` and `API_SERVER_PORT=8642`. If Kokpit runs elsewhere, configure a trusted private bind and any required container port publication before starting/restarting the gateway. Start with `hermes gateway`; for an installed service use `hermes gateway restart` after configuration changes. For multiplexed `/p/name` routes, configure and copy that profile's **own** `API_SERVER_KEY` from `~/.hermes/profiles/name/.env`; the default key cannot authenticate a named prefix. On the default multiplexing listener, unprefixed routes and `/p/default` use the default key. A standalone named-profile listener on a separate port uses that profile’s effective key even on unprefixed routes. No CORS allowlist is needed for Kokpit's server-to-server requests. Use **Test connection** when enabled, then save; otherwise save and check the dashboard. See the official [API server guide](https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server), [profile documentation](https://hermes-agent.nousresearch.com/docs/user-guide/profiles) and [OpenSSL random generator](https://docs.openssl.org/3.5/man1/openssl-rand/).

| Field | Required | Description |
| --- | --- | --- |
| `url` | Yes | Final HTTP(S) API listener root, normally port 8642, reachable from Kokpit; retain a real proxy/profile prefix, do not append `/v1` or endpoint suffixes, and omit credentials, queries and fragments |
| `api_key` | Yes | Effective API server key for the selected listener/profile, sent as `Authorization: Bearer`; an untouched saved key is retained only while the connection URL stays unchanged |

Default **3×4** and Wide **6×3** show readiness, active **API** runs, the next
scheduled job and its last result, up to ten recent sessions, scheduled-job count
and the number of jobs with failed results, blocked configuration or scheduling
errors. Delivery failures count too; pausing a job alone does not count as failure.
Times are UTC. Sessions are sorted by activity; a still-open session
is not assumed to be running. The active-run count covers the API listener, not
all CLI or messaging work. Metadata is fetched every 30 seconds; prompts,
transcript previews, raw errors and the API key are never returned with widget
data. Long titles retain their full normalized text in tooltips, and the activity
list supports keyboard scrolling while the summary remains fixed. Wide arranges
activity in two columns within the same scroll region.

The default refresh is 30 seconds; editor overrides use milliseconds with a 5-second minimum. There are no configurable section or session-limit options. Recent sessions come from a fixed ten-item, top-level request; failure counts describe current job metadata rather than a lifetime total.

Set the service **launch URL** to your Hermes web dashboard for the tile's open
link; it is independent of the API connection URL. Kokpit only makes GET requests for metadata.
Upcoming work includes enabled, scheduled jobs; running, paused and terminal jobs
are excluded.
Missing job/session endpoints are labeled unsupported; transient section errors
are labeled unavailable. Older listeners without detailed health fall back to
Online, with an unknown active-run count. Online establishes liveness, while
Ready requires a successful readiness report. Failed refreshes retain the last
complete snapshot with a stale notice.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000010
    name: Hermes
    launch_url: https://hermes.example.com
    icon: /icons/hermes.svg
    integration:
      type: hermes
      config:
        url: http://hermes:8642
        api_key: your-api-server-key
service_tiles:
  - id: 20000000-0000-4000-8000-000000000010
    service_id: 10000000-0000-4000-8000-000000000010
    footprint: { columnSpan: 3, rowSpan: 4 }
    widget:
      type: hermes-overview
```

The credential stays in server-side settings and is scoped to the saved API URL.
Requests use validated LAN/VPN destinations and never follow redirects with the
bearer token. See [Hermes API setup](https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server).

### RSS / Atom

Read one public feed per tile, with no service integration, account or API key. Supported formats are [RSS 2.0](https://www.rssboard.org/rss-specification), [RSS 1.0/RDF](https://web.resource.org/rss/1.0/spec) and [Atom](https://www.rfc-editor.org/rfc/rfc4287). Kokpit needs the actual HTTP(S) XML feed; it does not discover feeds from normal web pages or parse JSON Feed.

1. Open the publisher’s RSS/Atom or subscription page and copy the selected feed link’s address. For example, [NASA’s official RSS Feeds page](https://www.nasa.gov/rss-feeds/) lists **General Interest Feeds → Recently Published Content** at `https://www.nasa.gov/feed/`. Copy that link, not the RSS directory’s page URL. A feed URL does not have to end in `.xml` or `.rss`.
2. Add or edit **RSS / Atom**, set **Name** and paste the complete publisher URL into **Feed URL**, including any required public query parameters. Each tile has its own feed/limit; add another tile for another feed. An optional service launch URL opens only the header’s website. The Name labels the tile; the list’s feed title is read from XML.
3. Set **Article limit** to a whole number from 1–50 (default 10). This keeps the first entries in publisher order, without a date sort, archive pagination, keyword filters, aggregation or unread tracking. The retained count is not the publisher’s total archive size. The full document is downloaded regardless of the limit. Choose Compact/Wide for headlines/dates or Detailed for available summaries; all selected articles remain scrollable.
4. Leave **Refresh interval (ms)** empty for `600000` (ten minutes), or use an interval suitable for the publisher. The minimum is `5000` (five seconds); more frequent polling and additional viewers increase requests. Each open tile polls independently. Feed TTL/push notifications do not automatically change Kokpit’s configured schedule.
5. **Test** when enabled, then save the form and finish the normal dashboard save flow; otherwise save and inspect the list. Test fetches the draft feed before saving. Check the feed title, count and article links. A valid empty feed can pass Test and show **No articles in this feed**. A later refresh error can retain previously loaded articles with a warning.

**When a feed fails:** the Kokpit server/container must resolve feed/redirect hosts to public addresses and connect to them directly over HTTP(S). RSS fetches do not use inherited forward-proxy settings such as `HTTP_PROXY`/`HTTPS_PROXY`; there is no per-feed proxy option, so a deployment requiring a forward proxy cannot use that route for this fetcher. Localhost, private address ranges (including typical LAN/VPN addresses), metadata endpoints and mixed public/private DNS answers are blocked for feeds. Browser CORS restrictions do not apply to this server fetch, but the browser’s login/cookies are not transferred, and JavaScript/bot challenges do not run. No per-feed login, cookie or custom-header fields exist; URLs with embedded username/password are rejected. Feed URL is ordinary configuration rather than a masked credential field: use the publisher’s public feed instead of a private credential-bearing URL. Check server DNS resolution, permitted direct outbound HTTP(S) and trusted certificates. Confirm the response is XML rather than HTML or a login page. Lowering Article limit does not bypass document-size/XML restrictions. Publisher errors or rate limiting are reasons to keep/increase the interval rather than repeatedly testing.

Compact **3×3** and Wide **6×3** show headlines and publication dates; Detailed **6×4** adds plain-text summaries; binary Atom bodies are omitted. Every size retains the configured articles in feed order and uses a named, keyboard-scrollable list. Home/End reach the first/last article while the feed name and count stay fixed. Truncated headlines retain their full accessible link text and title tooltip. Publication dates use UTC and include the year; missing dates display “Date unavailable”. Articles without safe HTTP(S) links remain text. Article links open in a new tab; an optional service launch URL links only the tile header.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000001
    name: Reading
service_tiles:
  - id: 20000000-0000-4000-8000-000000000001
    service_id: 10000000-0000-4000-8000-000000000001
    footprint: { columnSpan: 6, rowSpan: 4 }
    widget:
      type: rss
      config:
        feed_url: https://www.nasa.gov/feed/
        max_items: 10
```

Every redirect destination is DNS-validated and pinned. Responses are limited to 2 MiB of UTF-8 XML; DTD/entity declarations are rejected, and nesting beyond 40 elements is rejected before DOM allocation. Documents are also limited to 10,000 XML nodes, 100 attributes per element and 20,000 attributes overall. Parsing runs in a separate worker with a two-second time budget and bounded heap; at most four parsers run concurrently. These limits apply before the article limit, so reducing Article limit does not make an oversized feed acceptable. Common HTML named entities are supported in ordinary XML text while literal sections stay intact. Markup is parsed into inert text nodes, preserving escaped comparison signs and separating paragraphs; scripts/styles are omitted and feed HTML never executes in the dashboard. Text extraction processes at most 65,536 UTF-16 code units from each field, with 200-character feed titles and 500-character article titles/summaries. Empty or invalid summary/date fields try later alternatives. Safe RSS permalink GUIDs provide article links when a link is absent. Images, podcast media and linked full articles are not fetched or rendered. Missing dates show **Date unavailable**, missing article titles **Untitled article**, and missing usable HTTP(S) links leave plain headlines. Refresh errors preserve previously loaded articles and scroll position with the shared notice. No request is made until a feed is configured.

The feed client passes its own pinned Undici dispatcher. Undici’s [Agent](https://github.com/nodejs/undici/blob/v8.12.3/docs/docs/api/Agent.md) and [EnvHttpProxyAgent](https://github.com/nodejs/undici/blob/v8.12.3/docs/docs/api/EnvHttpProxyAgent.md) documentation distinguish that direct agent from explicitly configured proxy routing; environment variables alone do not reconfigure this path.

### Weather (Open-Meteo)

Current conditions and a five-day forecast from the fixed public Open-Meteo provider. No account or API key is needed. Its [free API terms](https://open-meteo.com/en/terms) apply, including non-commercial use and request limits; the widget has no paid-customer endpoint or key field. Location, units and footprint belong to each tile; no reusable service integration or launch URL is required.

1. Add or edit a **Weather** tile and set **Name** to the location label, such as London weather. The name does not look up coordinates. An optional launch URL only makes the header open a website; it does not change the provider.
2. On the [official forecast API page](https://open-meteo.com/en/docs), use its location search to select a place and copy **Latitude** and **Longitude** into the matching fields. Use separate numeric decimal degrees: `51.5074` and `-0.1278` for London. Latitude is −90…90 and longitude −180…180; south/west are negative and zero is valid. Do not paste a city, compass letters, degrees/minutes/seconds or a coordinate pair into one field.
3. Alternatively click **Use my location**, grant browser/device permission, then review the filled coordinates. Manual coordinates remain available when detection fails or the connection is ordinary HTTP. All viewers use the saved place.
4. Leave **Use imperial units** off for Celsius/km/h, or turn it on for Fahrenheit/mph. Humidity and precipitation probability stay percentages. Choose Compact/Wide/Detailed as described below. Leave **Refresh interval (ms)** empty for `600000` (ten minutes); an override must be at least `5000` (five seconds). Each open tile polls independently, so shorter intervals and more viewers increase requests.
5. **Test** when enabled, then save the form and complete the normal dashboard save flow; otherwise save and inspect the tile. Testing sends draft coordinates to Open-Meteo before saving; saved coordinates are sent for later fetches. Detection alone does not prove the server can fetch weather. If weather is unavailable, check the Kokpit server/container’s outbound DNS/HTTPS, proxy and trusted certificates. Provider errors/rate limits can interrupt updates; keep or increase the default interval instead of repeatedly testing.

**Use my location** asks your browser for this device's location once, only when clicked. It requires HTTPS (or localhost) and browser permission. Coordinates are rounded to three decimal places (roughly 100 m), filled into the editable fields and saved to `settings.yaml` through the normal tile/dashboard save flow. All viewers of that tile see weather for the saved location; it does not track movement or detect each viewer automatically. The browser may use its own location provider; Kokpit performs no IP lookup or city search. Denied permission, unavailable location or a timeout leaves existing coordinates intact, with manual entry always available. Editing coordinates, switching tile type or closing the form prevents a pending result from changing the configuration.

Finding a position can take up to a minute after permission is granted. **Cancel location detection** stops waiting and ignores any late result, so you can retry or enter coordinates manually. Permission prompts do not count against the browser's position-acquisition timeout. The [W3C Geolocation specification](https://www.w3.org/TR/geolocation/) defines the permission, acquisition and caching behavior; Kokpit permits a cached position up to five minutes old and does not request high accuracy. Manual coordinates keep the precision entered; only detected coordinates are rounded.

On Windows 11, Chrome can require [both website permission and Windows location permission](https://developer.chrome.com/blog/changes-location-permissions-windows). If detection times out despite allowing the site, open **Windows Settings → Privacy & security → Location**, enable **Location services**, and allow location access for apps and desktop apps where those controls are shown. Accept Chrome's separate Windows permission prompt if one appears. [Microsoft's location settings guide](https://support.microsoft.com/en-us/windows/privacy/windows-location-service-and-privacy) also explains how to set a default location for desktops without Wi-Fi. Kokpit cannot determine a location while the browser or operating system's location provider is unavailable; manual tile coordinates remain available.

Compact **3×2** shows Temperature / Conditions. Wide **6×2** adds Feels like. Detailed **6×4** adds Humidity / Wind / dated precipitation and a named, keyboard-scrollable five-day forecast with low/high temperatures, conditions and precipitation probability. The summary and attribution stay fixed while the forecast scrolls. Every size fetches the same data. Kokpit requests `timezone=auto` and five days starting with the location’s current day; the attribution tooltip gives the returned current-data time and timezone. Current conditions are model data, not a home sensor reading. Dated precipitation is the daily maximum probability, not rainfall amount. Missing values display “—”, unknown condition codes display “Unknown”, and a missing forecast retains current conditions. Forecast temperature/probability values with missing or unexpected units stay unavailable, so a successful test does not guarantee every optional reading. With an optional service URL, the header launches that service and attribution remains a separate link.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000001
    name: London weather
service_tiles:
  - id: 20000000-0000-4000-8000-000000000001
    service_id: 10000000-0000-4000-8000-000000000001
    footprint: { columnSpan: 6, rowSpan: 4 }
    widget:
      type: weather
      config:
        latitude: 51.5074
        longitude: -0.1278
        imperial: false
```

Latitude is required (−90…90), as is longitude (−180…180); `imperial` is optional. The server makes one HTTPS request to the fixed Open-Meteo endpoint per fetch and refreshes every ten minutes by default. Each open tile polls independently; any configured shorter refresh override increases requests. A refresh failure preserves previously loaded data with an accessible notice. Setting coordinates opts that tile into the external weather service and sends those coordinates to Open-Meteo for forecasts.

Weather data: [Open-Meteo](https://open-meteo.com/), [CC BY 4.0](https://open-meteo.com/en/licence). Its [free API terms](https://open-meteo.com/en/terms) apply, including non-commercial use and request limits. For API-key access, choose the separate Weather (OpenWeatherMap) tile described below.

### Weather (OpenWeatherMap)

Add a **Weather (OpenWeatherMap)** tile for current conditions and up to five forecast dates. Existing **Weather** tiles continue to use Open-Meteo without an account. The two providers share Compact **3×2**, Wide **6×2**, and Detailed **6×4** layouts, browser location detection, metric/imperial units, custom CSS and stale-data feedback.

1. Sign in to [OpenWeather](https://home.openweathermap.org/api_keys), create an API key, and allow time for activation. Your plan must include [Current Weather](https://openweathermap.org/current) and [5 Day / 3 Hour Forecast](https://openweathermap.org/forecast5). Check current plan terms and quotas; Kokpit does not use One Call or create a subscription.
2. Choose the tile type, enter `https://api.openweathermap.org` in **API base URL**, and paste the key into **API key**. A compatible proxy can use its own base URL/prefix. Do not append `/data/2.5` or endpoint paths. Redirects are blocked; changing the base URL requires re-entering the saved key.
3. Enter separate **Latitude** and **Longitude**, or use **Use my location** over HTTPS/localhost and review the result. Zero is valid. All viewers use the saved coordinates. Enable **Use imperial units** for Fahrenheit/mph; the default is Celsius/km/h.
4. **Test connection** when enabled, save the form, then complete the dashboard save flow. Testing sends the draft key and coordinates to the configured server. The key belongs to the reusable service connection; location and units belong to each tile. Browser settings responses contain an opaque key reference. The actual key persists in `settings.yaml`, so keep that file private.

The server calls `/data/2.5/weather` and `/data/2.5/forecast` once each per fetch, with a ten-minute default refresh. Every layout makes both calls; more viewers, tiles, tests or shorter intervals consume more requests. A 401/403 can mean an invalid, inactive or unauthorized key; 429 indicates rate limits. Check access to both APIs and the server/container’s outbound DNS/HTTPS, proxy and trusted certificates. Failed refreshes retain previous data with an accessible warning.

Forecast rows summarize the available **three-hour samples** by the location’s returned UTC offset: low/high are the minimum/maximum sample temperatures, precipitation is the maximum sample probability (not rainfall amount), and conditions come from the sample nearest local noon. Past dates are excluded and at most five dates are shown. First/last dates may be partial; these are not full-day daily forecasts. The returned fixed offset does not model future daylight-saving changes. Hover the OpenWeatherMap attribution for current observation time and offset. Missing readings show “—”; unknown condition IDs show “Unknown”. Data attribution links to [OpenWeatherMap](https://openweathermap.org/); its [terms](https://openweathermap.org/terms) apply.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000002
    name: London OpenWeatherMap
    integration:
      type: openweathermap
      config:
        url: https://api.openweathermap.org
        api_key: YOUR_OPENWEATHERMAP_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000002
    service_id: 10000000-0000-4000-8000-000000000002
    footprint: { columnSpan: 6, rowSpan: 4 }
    widget:
      type: openweathermap
      config:
        latitude: 51.5074
        longitude: -0.1278
        imperial: false
```

### Configuring service-backed widgets

**Two ways to configure a widget:**

- **In-app:** open Settings → Services → edit a service → expand the Widget section, pick a type, fill in the fields, and save.
- **YAML:** add an integration to a reusable `service`, then attach the widget
  and its display options to a `service_tile` in `settings.yaml`.

The general YAML shape is:

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000001
    name: My Service
    launch_url: http://192.168.1.10:PORT
    integration:
      type: <integration-id>
      config:
        # connection fields, including credentials
service_tiles:
  - id: 20000000-0000-4000-8000-000000000001
    service_id: 10000000-0000-4000-8000-000000000001
    widget:
      type: <widget-id>
      config:
        # widget-specific display options
      refresh_interval_ms: 30000  # optional, minimum 5000
```

Connection credentials belong in `services[].integration.config`; tile-specific
display options belong in `service_tiles[].widget.config`. Credentials are read
server-side only and are never sent to the browser.

**Integration URLs and redirects:** configure the final HTTP(S) service URL,
including the correct scheme, port and reverse-proxy base path. Plex, Tautulli,
Sonarr, Radarr, Prowlarr, qBittorrent, SABnzbd, Seerr, Immich, Netdata, Unraid,
Tdarr and Actual Budget keep credential-bearing requests on that configured
origin (scheme, host and port). GET/HEAD requests can follow up to five
same-origin redirects, such as trailing-slash canonicalization. Cross-origin
redirects, including HTTP-to-HTTPS upgrades, are blocked before contacting the
destination. URLs with embedded usernames/passwords are rejected; use the
integration's credential fields. Login and other requests with bodies do not
follow redirects, even within the same origin, so configure their final
endpoint directly. Private LAN service URLs remain supported. Calendar and
Hermes retain their stricter no-redirect policies; Weather, RSS and icon
discovery retain their separate transport rules.

**Troubleshooting widget configuration:** If a widget's config fails validation (e.g., a missing required field like `token` or a malformed URL), the tile displays a small warning badge in its corner. Hover the badge to see the specific validation errors in a tooltip. Users with edit permission can click the badge to open the service editor with the widget section focused, then fix the configuration and save.

---

### Plex

Displays live playback and library statistics from a Plex Media Server.

**Prerequisites:** Sign in to Plex Web in a desktop browser as the **server owner**. Open an individual movie or episode already in that server's library, choose **… → Get Info**, then **View XML** at the bottom of the Media Info window. In the new tab's address bar, copy only the `X-Plex-Token` parameter value, stopping before any following `&`; do not paste the complete XML URL, `X-Plex-Token=`, quotes, a password or `PLEX_CLAIM` setup token. The XML link is owner-only, and the playback-sessions API requires administrator access.

Enter the final Media Server address reachable from Kokpit, normally `http://plex:32400`, with any real reverse-proxy mount. Do not append `/web` or an XML endpoint. `app.plex.tv` is Plex Web, rather than the server's API address; direct IP/hostname addresses work. The optional service launch URL can open Plex Web separately, for example `http://plex:32400/web`. Use **Test connection** when enabled, then save; otherwise save and check the dashboard. Add/Edit Service includes numbered steps, field and footprint help, troubleshooting, and the shared outdated-instructions/GitHub-issue notice.

Plex calls the XML lookup's token temporary. Its newer JWT authentication uses seven-day tokens; Kokpit currently stores a pasted token and does not perform Plex sign-in or renewal. If a token expires or is revoked, repeat the lookup and replace it. A saved token is retained while Kokpit’s normalized connection URL is unchanged. Equivalent root URLs such as `http://plex:32400` and `http://plex:32400/` retain it; fragments are ignored for this comparison. Changes to the normalized scheme, host, port, path or query require re-entry. The token carries the owner's access, although Kokpit only makes GET requests. Keep it private and use HTTPS or a trusted private network. Requests include the token as a query parameter, so keep upstream proxy logs private too. See the official [token guide](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/), [item details and owner-only XML link](https://support.plex.tv/articles/202462186-viewing-item-details/), [media information guide](https://support.plex.tv/articles/201998867-investigate-media-information-and-formats/) and [Media Server API reference](https://developer.plex.tv/pms/).

**YAML example:**

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000020
    name: Plex
    launch_url: http://192.168.1.10:32400/web
    icon: plex
    integration:
      type: plex
      config:
        url: http://192.168.1.10:32400
        token: YOUR_PLEX_TOKEN
service_tiles:
  - id: 20000000-0000-4000-8000-000000000020
    service_id: 10000000-0000-4000-8000-000000000020
    widget:
      type: plex
      config:
        fields:
          - streams
          - transcodes
          - library_movies
          - library_shows
```

**Config fields:**


| Field    | Required | Description                                                 |
| -------- | -------- | ----------------------------------------------------------- |
| `url`    | Yes      | Final HTTP(S) Media Server root, normally port 32400; keep real proxy mounts and omit appended web/XML routes, queries and fragments                          |
| `token`  | Yes      | Owner authentication token value; may expire and is not automatically renewed                           |
| `fields` | No       | Custom nonempty measurement selection; overrides size defaults. Use the editor’s Use default fields action to restore defaults rather than an empty array |
| `size_defaults` | No | Without custom fields, enable 2/3/6/10 defaults for Compact/Wide/Detailed/Expanded. Disabled or omitted retains Streaming/Transcoding at every size; enabled for new editor tiles |


**Available display fields:**


| Value              | Label       | Description                                 |
| ------------------ | ----------- | ------------------------------------------- |
| `streams`          | Streaming   | Returned playback sessions, including paused sessions                       |
| `transcodes`       | Transcoding | Sessions containing a TranscodeSession, rather than CPU usage or only video encodes         |
| `lan_streams`      | LAN         | Sessions marked `lan` by Plex        |
| `remote_streams`   | Remote      | Sessions marked `wan` by Plex           |
| `users`            | Users       | Distinct nonempty user names in returned sessions |
| `bandwidth`        | Bandwidth   | Sum of reported session bitrates (Mbps, Gbps or Tbps), not a measured interface rate   |
| `library_movies`   | Movies      | Movies across accessible movie libraries     |
| `library_shows`    | Shows       | Shows across accessible TV libraries         |
| `library_episodes` | Episodes    | Episodes across accessible TV libraries      |
| `library_music`    | Music       | Albums across accessible music libraries, rather than artists or tracks     |


The widget contacts `/status/sessions` for session measurements and the Detailed playback list, and `/library/sections` for selected library measurements.

Plex supports **Compact (3×2)**, **Wide (6×2)**, **Detailed (3×4)** and
**Expanded (6×4)**. New editor tiles start compact with `size_defaults: true`:
Compact shows Streaming / Transcoding; Wide adds Bandwidth; Detailed shows all
six session measurements above a playback list using the same shared rows,
playback badges and progress bars as Tautulli; Expanded adds Movies / Shows /
Episodes / Music.
Explicit `fields` always take priority, and selections too large for a smaller
canvas remain reachable in a named keyboard-scroll region. Existing tiles keep
their saved footprint and fields. Without `size_defaults: true`, omitted fields
retain the historical Streaming / Transcoding selection; older tiles without
fixed geometry retain their wide canvas. Bandwidth promotes to Gbps/Tbps for
large values.

Only Detailed has a playback list; Expanded is a four-column measurements grid. The list can include paused items.

Detailed uses the same `/status/sessions` response for its stats and session
list. Each row shows the media title, user, media/transcode mode, playback state
and progress; missing duration/offset is shown as unknown progress. All selected
stats remain visible: custom selections with more than six measurements scroll
with the sessions. Playback data is projected server-side; emails, device/IP
identifiers and media file paths are not returned to the browser.

Refresh defaults to 10 seconds; an editor override uses milliseconds with a 5-second minimum. Library counts use item totals, not storage usage; failed individual count requests can leave partial or zero totals. Detailed requests playback sessions even when only library fields are selected, so its list still needs administrator access.

---

### Tautulli

Displays current Plex activity from Tautulli.

**Prerequisites:** Connect Tautulli to Plex first. Sign in as an administrator and open **Settings → Web Interface → Enable API**. Enable it if needed, reveal **API key** with the eye icon, then click the field to select and copy its value. If empty, click **Generate**. Save Tautulli's settings before using the key in Kokpit; a replacement affects other connected apps.

Add/Edit Service includes a numbered guide, field help, troubleshooting and the shared outdated-instructions/GitHub-issue notice. Enter Tautulli's base URL (usually port 8181), retaining any **HTTP Root** from **Show Advanced → Web Interface**. Kokpit normalizes a final slash, appends `/api/v2`, and requests `get_activity`; omit the endpoint and query string from the field. Use **Test connection** when enabled, then save; otherwise save and check the dashboard.

The key also permits commands that change data, although this widget only reads activity. Prefer a private connection; for remote access use HTTPS and enable Tautulli authentication. Kokpit currently sends `apikey` as a query parameter, so keep full request URLs private. The official [API reference](https://github.com/Tautulli/Tautulli/wiki/Tautulli-API-Reference) documents that method and the header alternative available in Tautulli 2.18.0+. See the official [FAQ](https://github.com/Tautulli/Tautulli/wiki/Frequently-Asked-Questions) for network and proxy setup.

**YAML example:**

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000021
    name: Tautulli
    launch_url: http://192.168.1.x:8181
    integration:
      type: tautulli
      config:
        url: http://192.168.1.x:8181
        api_key: <your-tautulli-api-key>
service_tiles:
  - id: 20000000-0000-4000-8000-000000000021
    service_id: 10000000-0000-4000-8000-000000000021
    widget:
      type: tautulli-activity
      config:
        sections:
          - summary
          - sessions
```

**Config fields:**

| Field | Required | Description |
| --- | --- | --- |
| `url` | Yes | Tautulli base URL including protocol, port and any HTTP Root, reachable from Kokpit; omit `/api/v2` and query parameters |
| `api_key` | Yes | Application API key from Settings → Web Interface, rather than a Plex or mobile-device token; leave a saved value unchanged to retain it |
| `sections` | No | `summary` shows the five aggregate activity measurements; `sessions` shows per-user playback/progress. Defaults to both; at least one is required |

**Summary:**

| Value | Description |
| --- | --- |
| Active | Total active streams |
| Direct Play | Streams played directly |
| Direct Stream | Streams direct streamed |
| Transcoding | Streams currently being transcoded |
| Bandwidth | Total active streaming bandwidth |

**Sessions:** Each active session displays the username, media title and type, playback state, transcode mode, and progress.

Usernames are intentionally displayed. Email, IP, machine/device IDs, file paths, player/platform details, and artwork are discarded server-side.

Tautulli supports **Default (3×4)** and **Expanded (6×4)**. Both show only the selected sections.
With Summary selected, Default uses three columns and Expanded puts all five measurements in one row.
With Active sessions selected, every returned session appears in a list that scrolls by mouse or keyboard.
When both are selected, Summary stays fixed above the session list. Playing uses green,
buffering amber, failures red, and paused/unknown states neutral shared tones.
The default refresh is 10 seconds. Editor overrides use milliseconds with a 5-second minimum. This is current activity, not watch history; an empty session list is normal when nobody is streaming.


---

### Sonarr

Two widgets are available for Sonarr: a calendar showing upcoming episodes and a download queue monitor.

**Prerequisites:** A Sonarr instance reachable from Kokpit and its API key. Sign in to Sonarr, open **Settings → General → Security**, and copy the existing **API Key**. Paste only the key into Kokpit; resetting it affects other apps that use it.

The Add/Edit Service form includes a shared step-by-step guide for Calendar and Queue, help under each field, troubleshooting, and an [official Sonarr settings reference](https://wiki.servarr.com/sonarr/settings#general). Enter the base URL (usually port 8989), including any configured URL Base **with a trailing slash**, for example `https://example.com/sonarr/`. Kokpit appends `/api/v3` and sends the key in `X-Api-Key`, as documented in the [Sonarr API](https://sonarr.tv/docs/api/). Use **Test connection** when enabled, then save; otherwise save and check the dashboard.

#### `sonarr-calendar`

Shows upcoming episode air dates for the configured number of days ahead.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000022
    name: Sonarr
    launch_url: http://192.168.1.10:8989
    icon: sonarr
    integration:
      type: sonarr
      config:
        url: http://192.168.1.10:8989
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000022
    service_id: 10000000-0000-4000-8000-000000000022
    widget:
      type: sonarr-calendar
      config:
        days: 7
```


| Field     | Required | Description                              |
| --------- | -------- | ---------------------------------------- |
| `url`     | Yes      | Reachable Sonarr base URL; include any URL Base and end it with `/` |
| `api_key` | Yes      | Existing API Key from Settings → General → Security |
| `days`    | No       | Whole days in the window starting today at 00:00 UTC (1–30, default: 7 when omitted/blank in the editor); Calendar only |

The Default footprint is 3×4, with a scrolling episode list. The default refresh interval is 60 seconds; an editor override is in milliseconds (minimum 5,000).


#### `sonarr-queue`

Shows the first page of up to 25 queue entries with progress bars, status, and ETA. Downloads without a known Sonarr series are excluded. There is no configurable queue limit or Calendar date-window filter.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000023
    name: Sonarr
    launch_url: http://192.168.1.10:8989
    icon: sonarr
    integration:
      type: sonarr
      config:
        url: http://192.168.1.10:8989
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000023
    service_id: 10000000-0000-4000-8000-000000000023
    widget:
      type: sonarr-queue
```


| Field     | Required | Description                              |
| --------- | -------- | ---------------------------------------- |
| `url`     | Yes      | Reachable Sonarr base URL; include any URL Base and end it with `/` |
| `api_key` | Yes      | Existing API Key from Settings → General → Security |

The Default footprint is 3×4, with a scrolling queue. The default refresh interval is 15 seconds; an editor override is in milliseconds (minimum 5,000).


---

### Radarr

Two widgets are available for Radarr: a stats overview and a download queue monitor.

**Prerequisites:** A Radarr instance reachable from Kokpit and its API key. Sign in to Radarr, open **Settings → General → Security**, and copy the existing **API Key**. Paste only the key into Kokpit; resetting it affects other apps that use it.

Stats and Queue share the Add/Edit Service form's numbered setup guide, field help, troubleshooting, and outdated-instructions issue link. Enter the base URL (usually port 7878), including any configured URL Base. A path such as `https://example.com/radarr/` **requires a trailing slash**; a root URL such as `http://192.168.1.10:7878` works with or without one. Kokpit appends `/api/v3` and sends the key in `X-Api-Key`. Use **Test connection** when enabled, then save; otherwise save and check the dashboard. See the [official Radarr settings](https://wiki.servarr.com/radarr/settings#general) and [API reference](https://radarr.video/docs/api/).

#### `radarr-stats`

Displays six shared stat cards showing the state of your movie library. New tiles default to a two-column, three-row 3×4 layout; existing 6×2 tiles keep all six metrics in one row. Positive Missing counts are red, Wanted/Queued are amber when non-zero, Available is green, and Upcoming/Total are informational blue. Refresh failures retain saved data and show a separate warning without moving the cards.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000024
    name: Radarr
    launch_url: http://192.168.1.10:7878
    icon: radarr
    integration:
      type: radarr
      config:
        url: http://192.168.1.10:7878/
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000024
    service_id: 10000000-0000-4000-8000-000000000024
    widget:
      type: radarr-stats
```


| Field     | Required | Description                              |
| --------- | -------- | ---------------------------------------- |
| `url`     | Yes      | Reachable Radarr base URL; include any URL Base path with a trailing `/` (optional at the root) |
| `api_key` | Yes      | Existing API Key from Settings → General → Security |

Detailed (3×4) shows the six metrics in two columns and three rows; Wide (6×2) shows the same metrics in one row. The default refresh interval is 60 seconds; an editor override is in milliseconds (minimum 5,000).


**Displayed stats:**


| Stat      | Description                                               |
| --------- | --------------------------------------------------------- |
| Missing   | Monitored movies without a file that Radarr marks available (`isAvailable`) |
| Upcoming  | Movies in "announced" or "in cinemas" status              |
| Wanted    | All monitored movies without a file                       |
| Queued    | Total items currently in the download queue               |
| Available | Movies with a downloaded file                             |
| Total     | All movies tracked in Radarr                              |


#### `radarr-queue`

Shows the first page of up to 25 known-movie queue entries with progress bars, status, and ETA. Downloads without a known Radarr movie are excluded; there is no configurable queue limit. Stats uses Radarr's reported queue total, which can exceed the number of displayed entries.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000025
    name: Radarr
    launch_url: http://192.168.1.10:7878
    icon: radarr
    integration:
      type: radarr
      config:
        url: http://192.168.1.10:7878/
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000025
    service_id: 10000000-0000-4000-8000-000000000025
    widget:
      type: radarr-queue
```


| Field     | Required | Description                              |
| --------- | -------- | ---------------------------------------- |
| `url`     | Yes      | Reachable Radarr base URL; include any URL Base path with a trailing `/` (optional at the root) |
| `api_key` | Yes      | Existing API Key from Settings → General → Security |

The Default footprint is 3×4, with a scrolling queue. The default refresh interval is 15 seconds; an editor override is in milliseconds (minimum 5,000).


---

### Prowlarr

Displays indexer health, protocol counts and retained grab-history totals from Prowlarr.

**Prerequisites:** A Prowlarr instance reachable from Kokpit and its application API key. Open **Settings → General → Security**, copy the existing **API Key**, and paste only that key into Kokpit. An indexer provider's key or a Sonarr/Radarr key will not work. Resetting Prowlarr's key affects other connected apps too.

The Add/Edit Service form includes numbered instructions, field help, troubleshooting and the shared outdated-instructions/GitHub-issue link. Enter Prowlarr's base URL (usually port 9696). Include any configured URL Base path **with a trailing slash**, such as `https://example.com/prowlarr/`; a root URL works with or without one. Kokpit adds `/api/v1` and sends the key in `X-Api-Key`. Use **Test connection** when enabled, then save; otherwise save and check the dashboard. See the [official settings documentation](https://wiki.servarr.com/prowlarr/settings#general) and [API reference](https://prowlarr.com/docs/api/).

#### `prowlarr-stats`

Shows six shared stat cards in a two-column, three-row grid at 3×4: Enabled / Failing on top, Indexers / Total Grabs in the middle, and Usenet / Torrent on the bottom. Failing indexers are highlighted in red when non-zero. Protocol counts include enabled and disabled indexers and come from the existing indexer request. Refresh failures retain the last data and show a separate warning without moving the cards.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000026
    name: Prowlarr
    launch_url: http://192.168.1.10:9696
    icon: prowlarr
    integration:
      type: prowlarr
      config:
        url: http://192.168.1.10:9696/
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000026
    service_id: 10000000-0000-4000-8000-000000000026
    widget:
      type: prowlarr-stats
```


| Field     | Required | Description                                |
| --------- | -------- | ------------------------------------------ |
| `url`     | Yes      | Reachable Prowlarr base URL; include any URL Base path with a trailing `/` (optional at the root) |
| `api_key` | Yes      | Prowlarr's own API Key from Settings → General → Security |

The Default footprint is 3×4, with two columns and three rows of stats. The default refresh interval is 60 seconds; an editor override is in milliseconds (minimum 5,000).


**Displayed stats:**


| Stat        | Description                                                  |
| ----------- | ------------------------------------------------------------ |
| Enabled     | Indexers currently enabled                                   |
| Failing     | Indexers with an active error status (shown in red when > 0) |
| Indexers    | Total number of configured indexers                          |
| Total Grabs | Retained release-grab history events (`eventType=1`); excludes query/authentication events and is not a permanent lifetime total |
| Usenet      | Configured Usenet indexers, including disabled indexers       |
| Torrent     | Configured Torrent indexers, including disabled indexers      |


---

### qBittorrent

Two widgets are available for qBittorrent: a transfer stats overview and a live torrent list.

**Prerequisites:** Enable qBittorrent's **Web User Interface (Remote control)** in **Tools → Options → Web UI** on a desktop installation, or open the configured WebUI of a headless installation. Check that its IP address and WebUI port (normally 8080, or the configured published port) are reachable from Kokpit.

Under **Web UI → Authentication**, use the actual **Username** and a known **Password**. `admin` is a common initial username, rather than an automatic Kokpit default. For a new headless installation without a saved password, qBittorrent-nox 4.6.1+ prints a temporary password in its startup console; check service/container startup output when applicable. Sign in, set a strong password and save it. Desktop Options uses **Apply/OK**; WebUI preferences uses **Save**. A masked/empty password field does not reveal the existing password. Reuse a known value or deliberately change it and update other clients using that login. The guide also describes the official stopped-client password recovery procedure for modern headless installations.

These widgets use WebUI username/password login and a session cookie. Although qBittorrent **5.2+ supports API keys**, Kokpit's current connection fields do not accept one in place of the password. Both fields are required, and localhost/subnet authentication bypass is not a substitute for this setup. The login grants qBittorrent control; keep it private and use HTTPS or a trusted private network. Kokpit reads transfer/torrent data after its login POST.

Enter the final HTTP(S) WebUI root, retaining any real reverse-proxy prefix. Kokpit adds `/api/v2` routes and a final slash when needed; do not append endpoint paths or supply credentials, query strings or fragments in the URL. Direct IP/hostname addresses work. The optional launch URL opens the WebUI independently. A saved password remains while the normalized WebUI URL and exact username are unchanged; equivalent root trailing slashes retain it, while normalized scheme/host/port/path/query or username changes require re-entry. Fragments are ignored for this comparison. Use **Test connection** when enabled, then save; otherwise save and check the dashboard.

Add/Edit Service includes numbered instructions, shared field help, widget-specific footprint help, troubleshooting and the common outdated-instructions/GitHub-issue notice. See the official [options overview](https://github.com/qbittorrent/qBittorrent/wiki/Explanation-of-Options-in-qBittorrent), [WebAPI authentication and metrics](https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-%28qBittorrent-5.0%29), [API-key support and limitations](https://github.com/qbittorrent/qBittorrent/wiki/API-Key-Authentication-%28%E2%89%A5v5.2.0%29), [temporary password/recovery guide](https://github.com/qbittorrent/qBittorrent/wiki/Web-UI-password-locked-on-qBittorrent-NO-X-%28qbittorrent-nox%29) and [canonical NGINX configuration](https://github.com/qbittorrent/qBittorrent/wiki/NGINX-Reverse-Proxy-for-Web-UI). For host/port/proxy errors, configure the expected server domains and consistent upstream/forwarded headers; keep authentication, host validation and CSRF protection enabled.

#### `qbittorrent-stats`

Displays current download/upload speed. The compact 3×2 tile shows only the two
speeds. The 3×4 tile uses three rows of the same stat cards: download/upload
speeds, downloaded/uploaded totals, then Active and Inactive torrent counts. The 6×2 tile
shows the four speed and total values in one row. New tiles created in the editor default to 3×2;
existing 6×2 tiles remain supported.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000027
    name: qBittorrent
    launch_url: http://192.168.1.10:8080
    icon: qbittorrent
    integration:
      type: qbittorrent
      config:
        url: http://192.168.1.10:8080
        username: admin
        password: YOUR_PASSWORD
service_tiles:
  - id: 20000000-0000-4000-8000-000000000027
    service_id: 10000000-0000-4000-8000-000000000027
    footprint: { columnSpan: 3, rowSpan: 2 }
    widget:
      type: qbittorrent-stats
```


| Field      | Required | Description                     |
| ---------- | -------- | -------------------------------- |
| `url`      | Yes      | Final reachable HTTP(S) WebUI root, normally port 8080; retain real proxy mounts without appending API routes |
| `username` | Yes      | Exact configured WebUI username; changing it requires re-entering a saved password |
| `password` | Yes      | Current WebUI login password, rather than an API key; retained only for the same normalized URL and username |


**Displayed stats:** download speed and upload speed at every size; total downloaded
and total uploaded at 3×4 and 6×2. These totals are payload bytes in the current qBittorrent session, not lifetime totals. Speeds use decimal KB/s or MB/s; totals use decimal MB or GB. At 3×4, Inactive counts queued and stopped
torrents (including the older `pausedDL`/`pausedUP` names); Active counts all other
torrents returned by qBittorrent, including stalled, checking, error, and missing-file states.
These are dashboard categories; qBittorrent's own "inactive" filter means zero current transfer speed.
If activity cannot be fetched, the transfer values
remain visible and the tile says "Activity unavailable." Missing optional counts are shown as —, rather than zero. The default refresh is 10 seconds; there are no measurement-selection options.

#### `qbittorrent-torrents`

Shows a scrollable list of all returned torrents with a rounded whole-percent progress bar and per-torrent download/upload speed. The sole Default footprint is 3×4. The request supplies no filter, sort or item limit, and Kokpit preserves the server-returned order. There are no filter/limit/sorting controls; refresh defaults to 15 seconds.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000028
    name: qBittorrent Torrents
    integration:
      type: qbittorrent
      config:
        url: http://192.168.1.10:8080
        username: admin
        password: YOUR_PASSWORD
service_tiles:
  - id: 20000000-0000-4000-8000-000000000028
    service_id: 10000000-0000-4000-8000-000000000028
    widget:
      type: qbittorrent-torrents
```

Takes the same `url` / `username` / `password` fields and setup guide as `qbittorrent-stats`. Both can use the same integration. Refresh overrides use milliseconds, with the shared 5-second minimum.

---

### SABnzbd

Uses the same shared cards and size progression as the other migrated widgets:

- **3×2 compact (default):** download speed and queue count.
- **6×2 wide:** download speed, queue count, and total queue size; existing wide tiles remain supported.
- **3×4 detailed:** Speed / Queue, Queue Size / Remaining, and ETA / Status in a two-column, three-row grid. Remaining size, ETA, and status come from the existing queue response, with no additional request. Missing optional details show “—” while retaining the summary data.

Download speed is green, positive queue counts amber (neutral when empty), and size/ETA values informational blue. Status uses the reported download state: active work green, paused/idle/stopped neutral, queued work amber, explicit errors red, and other reported states blue. An empty queue has no ETA. Refresh failures preserve the last data and show a separate warning without moving the cards.

**Prerequisites:** A SABnzbd instance reachable from Kokpit and its full **API Key**. Open **Config → General → Security**, click the API Key field to select its text, then copy and paste that value into Kokpit. The separate **NZB Key** only adds jobs and cannot read queue data. Changing the API Key requires updating other connected apps too.

The Add/Edit Service form includes a numbered guide, field help, troubleshooting and the common outdated-instructions/GitHub-issue link. Enter SABnzbd's base URL (usually port 8080), retaining any reverse-proxy prefix; omit `/api` and query parameters. Kokpit builds the queue request and adds the key automatically. Use **Test connection** when enabled, then save; otherwise save and check the dashboard. See [SABnzbd General settings](https://sabnzbd.org/wiki/configuration/5.1/general) and the [official API reference](https://sabnzbd.org/wiki/advanced/api).

If SABnzbd refuses a custom hostname, its [hostname verification guide](https://sabnzbd.org/wiki/extra/hostname-check.html) explains adding the expected hostname to **Config → Special → host_whitelist**. Prefer a private network connection. If external access is needed, use HTTPS and restrict access to trusted clients. **External internet access → API (no config)** permits the queue request, history access, and adding/removing jobs; it is not a read-only permission. Kokpit sends the API key as a query parameter. This widget only reads the queue and does not need configuration API access.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000029
    name: SABnzbd
    launch_url: http://192.168.1.10:8080
    icon: sabnzbd
    integration:
      type: sabnzbd
      config:
        url: http://192.168.1.10:8080/
        apikey: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000029
    service_id: 10000000-0000-4000-8000-000000000029
    widget:
      type: sabnzbd
```


| Field    | Required | Description                        |
| -------- | -------- | ----------------------------------- |
| `url`    | Yes      | Reachable SABnzbd base URL, including any reverse-proxy prefix; omit `/api` and query parameters |
| `apikey` | Yes      | Full API Key from Config → General → Security; NZB Key cannot read the queue |

The default refresh interval is 10 seconds; an editor override is in milliseconds (minimum 5,000). The widget makes one `mode=queue` request for every footprint and does not fetch download history.


**Displayed stats:** download speed and queue item count; wide/detailed views add total queue size, and detailed adds remaining size, estimated time left and download status.

---

### Seerr

Two widgets are available for Seerr. Both are also compatible with Jellyseerr and Overseerr, which share the same API.

**Prerequisites:** Complete the application's initial setup, then sign in as an administrator and open **Settings → General → API Key**. Use the copy button beside the existing key and paste only its value into Kokpit. This key grants administrator access, although Kokpit only reads requests; keep it private and use a trusted network or HTTPS. Regenerating the key affects other connected apps. It is not a Plex/Jellyfin token or a Sonarr/Radarr key.

Both widgets include the numbered setup guide, field help, troubleshooting and the shared outdated-instructions/GitHub-issue notice in Add/Edit Service. Enter the instance's base address, usually port 5055, without `/api/v1`; Kokpit appends the API path and sends `X-Api-Key`. Prefer the root address or a reverse-proxy subdomain: Seerr does not officially support subfolder base URLs. Use **Test connection** when enabled, then save; otherwise save and check the dashboard. See the official [General settings](https://docs.seerr.dev/using-seerr/settings/general/), [API authentication](https://docs.seerr.dev/api/seerr-api/) and [reverse-proxy guide](https://docs.seerr.dev/extending-seerr/reverse-proxy/).

#### `seerr-stats`

Summarises media requests using shared stat cards and theme-aware colors.

| Size | Footprint | Stats |
| --- | --- | --- |
| Compact (default) | 3×2 | Pending / Available |
| Wide | 6×2 | Pending / Available / Total |
| Detailed | 3×4 | Pending / Approved / Available / Total |

Pending uses amber when positive, Available green when positive, and Approved/Total informational blue. Zero pending/available counts are neutral. Detailed retains all four API metrics. Existing wide tiles, missing geometry and unsupported legacy footprints retain 6×2; supported saved geometry remains intact. A reserved warning row keeps cards stationary after refresh failures.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000030
    name: Seerr
    launch_url: http://192.168.1.10:5055
    icon: seerr
    integration:
      type: seerr
      config:
        url: http://192.168.1.10:5055
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000030
    service_id: 10000000-0000-4000-8000-000000000030
    widget:
      type: seerr-stats
```


| Field     | Required | Description                     |
| --------- | -------- | ------------------------------- |
| `url`     | Yes      | Seerr/Jellyseerr/Overseerr root address or proxy subdomain, including protocol and port (usually 5055), reachable from Kokpit; omit `/api/v1` |
| `api_key` | Yes      | Administrator API Key from Settings → General; leave a saved value unchanged to retain it |


**Displayed stats:**


| Stat      | Description                                        |
| --------- | -------------------------------------------------- |
| Pending   | Requests awaiting approval                         |
| Approved  | Count returned by the application's `approved` request filter |
| Available | Count returned by its `available` request filter    |
| Total     | All requests regardless of status                  |


#### `seerr-requests`

Shows up to 15 most recently submitted requests in a shared, keyboard-scrollable list at 3×4. The request uses `take=15`, `sort=added` and `filter=all`; the limit, newest-first order and all-status filter are fixed. Each row displays a status badge, a media type badge (movie / tv), the title with requested seasons, the requester's name, and a relative timestamp. Long titles and requester names retain their complete text for assistive technology and in tooltips. If an older API response omits a title, Kokpit fetches the movie/TV details; a failed lookup falls back to `(Movie)` or `(Show)`.

Status colors match the shared library: pending amber, approved blue, available green, failed red, declined neutral. Both media categories use informational blue. A reserved warning row preserves the list's position and scroll offset on refresh failure, including when the last saved result contains no requests. Both Seerr widgets refresh every 60 seconds.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000031
    name: Seerr Requests
    integration:
      type: seerr
      config:
        url: http://192.168.1.10:5055
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000031
    service_id: 10000000-0000-4000-8000-000000000031
    widget:
      type: seerr-requests
```


| Field     | Required | Description                     |
| --------- | -------- | ------------------------------- |
| `url`     | Yes      | Seerr/Jellyseerr/Overseerr root address or proxy subdomain, including protocol and port (usually 5055), reachable from Kokpit; omit `/api/v1` |
| `api_key` | Yes      | Administrator API Key from Settings → General; leave a saved value unchanged to retain it |


A request whose media has become fully available is shown with an **available** badge regardless of its underlying request status.

---

### Immich

Shows global Immich media and storage stats for your instance.

**Prerequisites:** A reachable Immich server and an **administrator’s** API key with **`server.statistics`** permission. Sign in as an administrator, open the profile icon → **Account Settings → API Keys**, click **New API Key**, name it Kokpit, select only `server.statistics`, and click **Create**. Click **Copy to Clipboard** before closing: the secret is shown only once. Paste the secret itself into Kokpit, without `Bearer` or quotation marks. This widget does not need `server.storage` or all permissions. Keep the key private and use private networking or HTTPS.

Add/Edit Service includes numbered instructions, field help, troubleshooting and the shared outdated-instructions/GitHub-issue notice. Enter the server root or a single `/api` suffix, such as `http://immich.local:2283/api`. Kokpit normalizes the suffix and requests `GET /api/server/statistics` with the `X-Api-Key` header; omit the full statistics route and query parameters. Reachable direct IP or hostname URLs are valid. For reverse-proxy deployments, use a domain or subdomain root. Immich does **not** support an `/immich` subfolder. Use **Test connection** when enabled, then save; otherwise save and check the dashboard. See the official [user settings](https://docs.immich.app/features/user-settings/), [API documentation](https://api.immich.app/), [server statistics](https://docs.immich.app/administration/server-stats/) and [reverse-proxy guide](https://docs.immich.app/administration/reverse-proxy/).

#### `immich-stats`

Displays total storage usage and the combined number of photos and videos in a fixed 3×2 tile. The former 6×2 option is removed; existing wide tiles use the supported 3×2 size. A reserved warning row keeps the stats stationary if a refresh fails while saved data remains visible.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000032
    name: Immich
    launch_url: http://192.168.1.10:2283
    icon: immich
    integration:
      type: immich
      config:
        url: http://192.168.1.10:2283/api
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000032
    service_id: 10000000-0000-4000-8000-000000000032
    widget:
      type: immich-stats
```


| Field     | Required | Description                                      |
| --------- | -------- | ------------------------------------------------ |
| `url`     | Yes      | Reachable server root (direct IP/hostname or proxy domain/subdomain) or API base ending in a single `/api`, including protocol and published port (normally 2283); no subfolder or full statistics route |
| `api_key` | Yes      | Administrator-owned API key with `server.statistics` permission; copy the one-time secret from Account Settings → API Keys |



| Stat    | Description                          |
| ------- | ------------------------------------ |
| Storage | Instance-wide media usage reported by the statistics endpoint, formatted in decimal B/KB/MB/GB/TB; not disk capacity or free space, and excludes external-library file usage |
| Items   | Sum of the instance-wide photo and video counts returned by Immich; not just the key owner's library |

The default refresh is 60 seconds; editor overrides use milliseconds with a 5-second minimum. There are no per-user or metric-selection options. Counts and usage follow the installed Immich version's server-statistics rules. A regular user's key cannot access this administrator-only endpoint. Rotating or deleting the upstream key invalidates it; update the saved Kokpit credential too. An untouched saved key is retained only while the connection URL stays unchanged; re-enter the key after changing that URL.

---

### Netdata

Seven composable tiles read metrics from a local [Netdata Agent](https://www.netdata.cloud/). Each tile has the same numbered connection guide in Add/Edit Service, with its own option, footprint and refresh help. The guide also appears when selecting the Netdata integration for a link tile.

**Prerequisites:** A reachable Agent HTTP(S) API, normally on port `19999`, and the charts needed by the chosen widget. Use private connectivity and HTTPS or a trusted encrypted tunnel for credentials. An already unauthenticated private Agent needs neither a token nor a Cloud account. Kokpit currently reads local legacy `/api/v1/allmetrics` and `/api/v1/data`; it does not query the Netdata Cloud API or sign in to Cloud.

**Setup:**

1. Open the Agent’s local dashboard, normally `http://SERVER:19999`, and copy its root address. Keep a real proxy mount, such as `https://metrics.example.com/netdata/`, without appending a dashboard page or API route. The address must work from Kokpit’s container; its `localhost` is the container itself. `app.netdata.cloud` is a different service.
2. For an already unauthenticated private Agent, skip steps 3–4 and leave **API Token** empty. Do not disable authentication to connect. Native bearer protection requires an Agent claimed and connected to Netdata Cloud, plus an account with access to its Space. Check [Netdata’s Agent security guide](https://learn.netdata.cloud/docs/netdata-agent/configuration/securing-agents) and [bearer protection documentation](https://github.com/netdata/netdata/blob/v2.12.2/docs/netdata-agent/configuration/secure-your-netdata-agent-with-bearer-token.md).
3. For a protected Agent, open its **local dashboard**, complete Netdata Cloud sign-in and confirm that metrics appear. Open the browser’s **Developer Tools → Network**, select **Fetch/XHR**, reload and wait for metrics. Select a successful `/api/` metrics request whose **Request URL points to the local Agent**.
4. Under **Headers → Request Headers**, find `X-Netdata-Auth: Bearer …` and copy only the value after `Bearer` into Kokpit’s **API Token**. Some UI versions use `Authorization` instead. This is an operator recipe using [Netdata’s supported Agent header](https://github.com/netdata/netdata/blob/v2.12.2/src/web/api/http_header.c#L208-L218) and [browser request-header inspection](https://developer.chrome.com/docs/devtools/network/reference#details); it is not a Netdata “export key” button. Do not share headers or HAR exports. If no direct authenticated request appears, use the upstream [direct-agent authentication/minting reference](https://github.com/netdata/netdata/blob/v2.12.2/docs/netdata-ai/skills/query-netdata-agents/authentication.md) instead. A Cloud API token, claim token, streaming key or MCP key is not the per-agent bearer expected here; tokens are not generated in `netdata.conf`.
5. Enter **Netdata URL**, the applicable token and the desired tile options. Sparkline history defaults to ten minutes. Disk Space optionally selects a disk-space chart; Sensor requires an exact chart ID and optionally a label. Use chart discovery below for actual IDs on that host.
6. **Test** when available, wait for **Connection OK**, then **Save**; otherwise save and check the dashboard. Newly issued native bearer tokens have a 24-hour lifetime, and a copied/reused token can have less time left. Kokpit stores a static value and cannot inherit browser renewal: repeat the protected-Agent steps and replace it after expiry or revocation. The [token implementation](https://github.com/netdata/netdata/blob/v2.12.2/src/web/api/http_auth.c#L208-L236) can reuse an unexpired token rather than issue a fresh full lifetime.

The standard Netdata integration **Test connection** uses the CPU representative and requires `system.cpu`; it does not validate a selected Sensor/Disk Space chart or every other fixed metric. **Always verify the saved tile and its chart after Connection OK.** A missing `system.cpu` can make that test fail even when another chart is available. Legacy direct-widget forms instead test their selected widget.

Kokpit sends `X-Netdata-Auth: Bearer <api_token>` when a token is present. It makes only GET requests, but the token can have broader permissions inherited from the Cloud account. A reverse proxy must forward that header; this form does not supply Basic credentials, SSO cookies or arbitrary headers. Check the Agent/proxy IP rules for Kokpit’s source address. Native missing authorization can return `412`, and insufficient permissions can return `403`; expired tokens need replacement. The local web server must be enabled. Credential-bearing requests follow at most five redirects within the configured scheme/host/port; use the final address for cross-origin moves.

A blank saved token input retains its saved value for an unchanged normalized URL. Root URLs with and without `/` are equivalent; a changed path, scheme, host, port or query requires re-entry. Changing tile options preserves the connection. Use **Clear saved credential** to remove a saved token when moving to an already unauthenticated path.

**Fields and defaults:**

| Field | Used by | Meaning |
| --- | --- | --- |
| `url` | All seven; required | Local Agent root/proxy prefix reachable from Kokpit. |
| `api_token` | All seven; optional | Per-agent bearer value, without the `Bearer` prefix. Empty for an already unauthenticated private Agent. |
| `history_minutes` | CPU, RAM, Network, Disk I/O, Sensor | Whole-minute lookback, 1–60; default 10. Requests up to 60 grouped points, not a refresh frequency or retention setting. |
| `chart_id` | Disk Space | Optional exact `disk_space.*` chart key; empty uses `disk_space._` for root only if that chart exists. |
| `chart_id` | Sensor; required | Exact chart key from this Agent; there is no universal sensor default. All finite current dimensions are averaged. |
| `label` | Sensor | Optional heading inside the tile; empty uses the part of Chart ID after its last dot. Does not select a dimension or convert units. |

All seven retain their **Default 3×2** footprint. Refresh defaults to **10,000 ms (10 seconds)**, except Disk Space at **60,000 ms (60 seconds)**; the editor minimum is **5,000 ms**. Current `allmetrics` snapshots are cached for nine seconds per exact URL/token pair. History fetches are separate, and simultaneous cache misses can still cause multiple current-data requests. A failed history request can leave a current value without a sparkline; at least two points are needed. Failed refreshes retain previous data with a warning.

| Widget type | Shows |
| --- | --- |
| `netdata-cpu` | `100 − idle` from `system.cpu`, plus a history sparkline; no per-core selector. |
| `netdata-ram` | Used/total from `system.ram`, plus history. Used is everything except free, including cache/buffers; it differs from “available memory.” |
| `netdata-net` | `system.net` inbound/outbound throughput in bytes/s, with **one combined** sparkline; no interface selector. |
| `netdata-disk-io` | `system.io` read/write throughput in bytes/s, with **one combined** sparkline; no per-disk selector. |
| `netdata-disk-space` | One mount’s used/total and used percentage, without history. Total includes available + used + reserved-for-root; used excludes reserved. |
| `netdata-load` | `system.load` 1/5/15-minute averages, without history. These are load values, not CPU percentages. |
| `netdata-sensor` | Mean of all finite current dimensions in the selected chart, plus history. Uses reported units; Celsius/Fahrenheit change the suffix, without conversion. |

These fixed chart IDs must exist on the chosen Agent. Platform/collector differences can make them unavailable; Kokpit does not discover replacements. A missing chart is different from a history request failure.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000052
    name: CPU
    launch_url: http://192.168.1.10:19999
    integration:
      type: netdata
      config:
        url: http://192.168.1.10:19999
  - id: 10000000-0000-4000-8000-000000000053
    name: RAM
    launch_url: http://192.168.1.10:19999
    integration:
      type: netdata
      config:
        url: http://192.168.1.10:19999
service_tiles:
  - id: 20000000-0000-4000-8000-000000000052
    service_id: 10000000-0000-4000-8000-000000000052
    widget:
      type: netdata-cpu
  - id: 20000000-0000-4000-8000-000000000053
    service_id: 10000000-0000-4000-8000-000000000053
    widget:
      type: netdata-ram
```

`netdata-disk-space` additionally accepts an optional `chart_id` (default `disk_space._`, the root filesystem) to target another mounted volume:

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000054
    name: Disk Space
    launch_url: http://192.168.1.10:19999
    integration:
      type: netdata
      config:
        url: http://192.168.1.10:19999
service_tiles:
  - id: 20000000-0000-4000-8000-000000000054
    service_id: 10000000-0000-4000-8000-000000000054
    widget:
      type: netdata-disk-space
      config:
        chart_id: disk_space._mnt_storage
```

`netdata-sensor` requires a `chart_id` (no default — sensors vary per host) and accepts an optional `label` to override the measurement heading inside the tile:

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000055
    name: CPU Temp
    launch_url: http://192.168.1.10:19999
    integration:
      type: netdata
      config:
        url: http://192.168.1.10:19999
service_tiles:
  - id: 20000000-0000-4000-8000-000000000055
    service_id: 10000000-0000-4000-8000-000000000055
    widget:
      type: netdata-sensor
      config:
        chart_id: sensors.coretemp_isa_0000
        label: CPU Temp
```

**Find chart IDs:** query the Agent’s `allmetrics` JSON and copy a complete key under `charts`, not its `family` or a context name. For Disk Space, choose the intended `disk_space.*` mount. For Sensor, check units such as Celsius or RPM. Sensor IDs vary by host; the YAML example is illustrative. Netdata’s older `/api/v1/charts` catalog is deprecated.

For example, with Bash, curl and jq installed, replace this example URL with your Agent’s root/prefix plus the shown API path. Enter the per-agent bearer privately at the prompt, or press Enter for an already unauthenticated private Agent. The header is passed through stdin so its value is not a curl command-line argument. A subshell with pipeline failure propagation reports failed requests and clears the temporary token on exit:

```bash
(
set -euo pipefail
trap 'unset NETDATA_AGENT_BEARER' EXIT
read -r -s -p 'Agent bearer (empty if not required): ' NETDATA_AGENT_BEARER
printf '\n'
{
  if [ -n "$NETDATA_AGENT_BEARER" ]; then
    printf 'X-Netdata-Auth: Bearer %s\n' "$NETDATA_AGENT_BEARER"
  fi
} | curl --fail --silent --show-error --header @- \
    'https://metrics.example.com/netdata/api/v1/allmetrics?format=json&help=no' \
  | jq '.charts | to_entries[] | {id: .key, family: .value.family, units: .value.units}'
)
```

The [API reference](https://learn.netdata.cloud/api) and [query reference](https://learn.netdata.cloud/docs/developer-and-contributor-corner/rest-api/queries) document the legacy metrics endpoints and lookback/grouping behavior. This guide covers Kokpit’s current Agent integration; it does not migrate it to the Cloud or v3 API.

---

### Unraid

Displays array state, used/total storage, disk count, device I/O errors, and parity check status from an Unraid server. The I/O counter sums the data and parity devices. An incomplete inventory or unavailable counter displays a dash. Array and member warnings are shown independently of I/O and parity-check errors.

**Prerequisites:** Unraid 7.2+ includes the API; earlier versions need the Unraid Connect plugin (no Connect login is needed for local API access). In **Settings → Management Access → API Keys**, create a key named **Kokpit** with `READ_ANY` permissions for `ARRAY` and `VARS`. Enter the bare key and the final base URL reachable from Kokpit. Kokpit POSTs to `/graphql` using `x-api-key` and does not follow redirects on that request.

The Add/Edit Service form includes a numbered setup guide, help under each connection field, and expandable troubleshooting. Enter the server's base URL, then use **Test connection** and save. The developer GraphQL Sandbox is optional. See the [setup guidance proposal](docs/integration-setup-guidance-proposal.md) for the pilot and per-widget rollout plan, and [Unraid's API documentation](https://docs.unraid.net/API/how-to-use-the-api/) for upstream settings.

#### `unraid-stats`

New editor tiles start at **Compact (3×2)**. Shared cards use the same 2/3/6 progression as the other stat widgets:

| Footprint | Stats |
| --- | --- |
| Compact (3×2) | Array, Used / total storage |
| Wide (6×2) | Array, Used / total storage, Disk I/O Errors |
| Detailed (3×4) | Array / Used, Disks / Disk I/O Errors, Parity / Parity Errors |

Existing large **6×4** tiles retain their saved canvas and show all six measurements. Legacy configurations without valid geometry retain 6×4. Storage stays in binary B/KiB/MiB/GiB/TiB units with its used percentage and total; parity retains its reported date. Missing parity measurements show “—”, separately from zero errors. The Array card shows the array state. All layouts flag degraded array states and missing or disabled assigned members. Compact and Wide also flag reported I/O or parity errors on the Array card. Detailed keeps those counts in separate cards. A started array with healthy members is green. Uncertain member health is neutral. A running parity check is amber. Successful data stays visible with a separate refresh warning; polling remains 30 seconds.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000033
    name: Unraid
    launch_url: http://192.168.1.10
    icon: unraid
    integration:
      type: unraid
      config:
        url: http://192.168.1.10
        api_key: YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000033
    service_id: 10000000-0000-4000-8000-000000000033
    widget:
      type: unraid-stats
```


| Field     | Required | Description                                              |
| --------- | -------- | ---------------------------------------------------------- |
| `url`     | Yes      | Base URL reachable from Kokpit, including protocol and optional port; Kokpit appends `/graphql` |
| `api_key` | Yes      | Dedicated key with read access to `ARRAY` and `VARS`; paste only the key |


**Displayed stats:**


| Stat   | Description                                                  |
| ------ | -------------------------------------------------------------- |
| Array  | Current array state (started, stopped, etc.)                  |
| Used   | Used / total array storage, with percentage                   |
| Disks | Reported MD disk count, falling back to the visible data-disk count when unavailable |
| Disk I/O Errors | Sum of device-driver I/O error counters on data and parity members. Displays “—” for incomplete inventory or missing or unsafe counters. |
| Parity | Reported parity status and date; “—” when unavailable |
| Parity Errors | Reported parity error count; “—” when unavailable |


---

### Tdarr

Displays transcoding queue status, worker activity, and storage savings from Tdarr.

**Prerequisites:** A reachable Tdarr Server API. New Tdarr v3 installations enable authentication by default. Open the WebUI (normally port 8265), complete initial account setup if prompted and sign in as an administrator when authentication is enabled. Open **Tools → API Keys**, create a key for Kokpit and copy its full value, including any `tapi_` prefix. The `apikey` field is required when Server authentication is enabled; omit it only for a Server that already has authentication disabled. Keep keys private and use private networking or HTTPS.

Add/Edit Service includes a numbered guide, field help, troubleshooting and the shared outdated-instructions/GitHub-issue notice. Use the **Server API** address, normally port **8266**, in the integration URL; the optional tile launch URL can open the WebUI on **8265**. Kokpit retains any proxy prefix, normalizes a final slash and appends its `/api/v2` routes. Do not enter an API suffix or query string. It sends the key in `x-api-key`. Use **Test connection** when enabled, then save; otherwise save and check the dashboard. See the official [authentication guide](https://docs.tdarr.io/docs/other/authentication/), [API documentation](https://docs.tdarr.io/docs/api/) and [configuration variables](https://docs.tdarr.io/docs/installation/variables/).

#### `tdarr-stats`

New tiles default to a compact **3×2** summary. Choose a footprint in the service editor to show more detail:

| Footprint | Stats |
| --- | --- |
| Compact (3×2) | Transcode Queue, Workers |
| Wide (6×2) | Transcode Queue, Workers, Space Saved |
| Detailed (3×4) | Transcode Queue / Health Checks, Errored / Space Saved, Workers / FPS |

The detailed view keeps all six measurements. Positive queue counts are amber, errors red, storage savings and active workers green, and FPS blue. Zero queue/problem counts and inactive or unavailable activity are neutral. Storage savings use signed decimal KB/MB/GB/TB units; FPS uses one decimal place. Successful data remains visible with a refresh warning if polling fails.

Existing configurations without geometry, or with unsupported legacy sizes/footprints, retain a 6×2 wide summary; supported explicit footprints are preserved. Worker/FPS data remains best-effort and defaults to zero when the optional nodes request fails.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000034
    name: Tdarr
    launch_url: http://192.168.1.10:8265
    icon: tdarr
    integration:
      type: tdarr
      config:
        url: http://192.168.1.10:8266
        apikey: tapi_YOUR_API_KEY
service_tiles:
  - id: 20000000-0000-4000-8000-000000000034
    service_id: 10000000-0000-4000-8000-000000000034
    widget:
      type: tdarr-stats
```


| Field    | Required | Description                                                      |
| -------- | -------- | ---------------------------------------------------------------- |
| `url`    | Yes      | Tdarr Server API base URL, including protocol and Server port (normally 8266), reachable from Kokpit; retain any proxy prefix and omit `/api/v2` |
| `apikey` | When Server auth is enabled | Full API key from Tools → API Keys. New v3 installs need it. A saved value is retained until replaced or explicitly removed with Clear saved credential |


**Displayed stats:**


| Stat                | Description                                             |
| ------------------- | ------------------------------------------------------- |
| Transcode Queue     | Number of items in the transcode queue                  |
| Health Checks       | Number of items in the health checks queue              |
| Errored             | Number of items that encountered errors                 |
| Space Saved         | Total storage saved through transcoding, reported in GB and formatted for display |
| Workers             | Number of worker records returned by the nodes API; unavailable node data shows zero |
| FPS                 | Sum of reported worker FPS, rounded to one decimal; unavailable node data shows zero |

The default refresh is 10 seconds; editor overrides use milliseconds with a 5-second minimum. Queue/statistics data comes from the API v2 statistics document; missing counters default to zero. The nodes request is independent and best-effort. Check **Tools → API Docs** for your installed version if values differ; configuring Kokpit's key does not configure authentication on Tdarr Nodes.


---

### Actual Budget

Displays budget summary, category spending, account balances, and upcoming bills from a self-hosted Actual Budget instance. Reading data requires a separate `jhonderson/actual-http-api` sidecar container — Actual Budget has no built-in HTTP/REST read API (only a Node.js `@actual-app/api` package for programmatic access), so the sidecar acts as a JSON bridge to your encrypted budget.

**Prerequisites:** A running Actual Budget server and an `actual-http-api` sidecar container with credentials configured. The sidecar's API key is what you configure in Kokpit; Kokpit never sees your Actual server password.

**Critical setup step — read this first:** Add the sidecar to your `docker-compose.yml`:

```yaml
services:
  actual-http-api:
    image: jhonderson/actual-http-api:26.10.0
    environment:
      # Your Actual Budget server connection (the sidecar only; Kokpit never sees this)
      ACTUAL_SERVER_URL: http://actual-server:5006
      ACTUAL_SERVER_PASSWORD: your-actual-server-password

      # Generate a long random string for the sidecar's own API auth
      # This is what you'll put in Kokpit's api_key field
      API_KEY: generate-a-long-random-string-here

      NODE_ENV: production
    volumes:
      - ./actual-http-api-data:/data
    restart: unless-stopped
```

Pin a published bridge image compatible with your Actual release. The current example is `26.10.0`, whose package uses `@actual-app/api` `^26.10.0`; check both projects’ release notes when upgrading. An outdated API client can cause sync/update-required errors. Ensure the bridge can reach Actual and Kokpit can reach the bridge; Docker service names resolve only between containers sharing a network. Apply the example with `docker compose up -d actual-http-api`.

**Three distinct secrets — do not confuse them:**

1. **Actual server password** — the password used to sign into your Actual server. Goes in the sidecar's `ACTUAL_SERVER_PASSWORD` env var. Kokpit never sees it.
2. **Sidecar `API_KEY`** — reuse the active deployment’s key (`API_KEY`, or the contents of `API_KEY_PATH`). Generate a long random string with `openssl rand -hex 32` only for a new bridge or deliberate rotation, updating its other clients too. This is Kokpit’s `api_key`.
3. **Budget encryption password** *(optional)* — only needed if your budget is end-to-end encrypted. If you have one, put it in the widget's `encryption_password` field.

**Find your Sync ID:** Open the intended synced budget in Actual Budget, then **Settings → Show advanced settings → Sync ID**. Copy that value into `budget_sync_id`, rather than the local Budget ID or an account/category ID. Resetting sync creates a new Sync ID; do not reset it just to look up the value. Enter the existing budget encryption password only when end-to-end encryption is enabled.

**Privacy mode (default on):** Amounts are blurred and reveal on tile hover or focus. Set `privacy_mode: false` to always show them. This is visual privacy: the values remain accessible, and the blur does not restrict dashboard access.

**Two different URLs, on purpose**, and they are resolved by different things:

- The service's `launch_url` is where **your browser** navigates when you click the tile, so it must be reachable from your machine — a LAN address or hostname like `http://192.168.1.x:5006`, pointing at your Actual Budget server. A Docker service name such as `actual-server` will *not* work here: it only resolves between containers, so the tile would fail to open even though the widget loads fine.
- `service.integration.config.url` is fetched **server-side by Kokpit**, so it can use Docker DNS (`http://actual-http-api:5007`) and should point at the sidecar, never at Actual Budget itself.

Pointing both at the sidecar gives you a tile that opens raw JSON instead of your budget.

Add/Edit Service now includes five numbered steps for bridge deployment, key reuse/generation, Sync ID lookup, the Kokpit connection and test/save. Every field and footprint has help, with troubleshooting and the shared outdated-instructions/GitHub-issue notice. The [bridge README](https://github.com/jhonderson/actual-http-api) documents its image, environment variables, secret-file alternatives and `/api-docs/` UI. Actual’s official [API guide](https://actualbudget.org/docs/api/) confirms the server-password/Sync-ID/encryption-password flow; its [sync guide](https://actualbudget.org/docs/getting-started/sync/) explains encryption and changing Sync IDs.

Use the final bridge HTTP(S) root or real reverse-proxy prefix, without appending `/v1`, `/api-docs/` or budget paths. Kokpit appends the budget routes and sends `x-api-key` plus `budget-encryption-password` when configured. GETs follow up to five same-origin redirects; use the final address for a different scheme, host or port. Keep `NODE_ENV=production` so the bridge enforces key authentication. Direct secret variables take precedence over their `_PATH` files when both are set. If a deployed bridge uses `ALLOWED_BUDGET_SYNC_IDS`, include the current budget’s Sync ID.

Untouched saved API/encryption secrets remain while the normalized bridge URL and exact Sync ID stay unchanged. Equivalent root trailing slashes retain them; fragments are ignored for this comparison. Normalized scheme/host/port/path/query changes or a new Sync ID require re-entering the applicable secrets. Update Kokpit after key/encryption-password rotation. All four widgets refresh every five minutes by default; overrides use milliseconds with the shared five-second minimum. Kokpit does not initiate bank sync: sync data in Actual first.

#### `actualbudget-summary`

New editor tiles use size-based statistics: Compact 3×2 shows To Assign and Remaining; Wide 6×2 adds Spent; Detailed 3×4 shows all six figures (To Assign, Budgeted, Spent, Remaining, Overspent and Net Worth). Existing configurations keep all six figures and their saved geometry. Enable **Choose stats by tile size** (`size_defaults: true`) to adopt the new defaults; leaving it off retains all six at every size. Amounts preserve currency/locale and negative signs, with the same privacy reveal on hover or keyboard focus.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000035
    name: Actual Budget
    launch_url: http://192.168.1.x:5006     # your Actual Budget server, reachable from your browser
    icon: di-actual-budget
    integration:
      type: actualbudget
      config:
        url: http://actual-http-api:5007   # the sidecar — what the widget fetches from
        api_key: your-sidecar-api-key
        budget_sync_id: your-sync-id
        # encryption_password: ""     # optional; only for E2E-encrypted budgets
service_tiles:
  - id: 20000000-0000-4000-8000-000000000035
    service_id: 10000000-0000-4000-8000-000000000035
    widget:
      type: actualbudget-summary
      config:
        # currency: USD               # optional; ISO 4217 code (default: USD)
        # locale: en-US               # optional; e.g. en-GB, de-DE (automatic formatting when omitted)
        # timezone: Europe/Warsaw     # optional; IANA name (defaults to the server's timezone)
        # privacy_mode: true          # optional; blur amounts until hover (default: true)
```

#### `actualbudget-categories`

Shows per-category spending vs. budget as a sorted list with progress bars and colour-coded status (green, yellow, or red for overspent).

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000036
    name: Budget Categories
    launch_url: http://192.168.1.x:5006     # your Actual Budget server, reachable from your browser
    icon: di-actual-budget
    integration:
      type: actualbudget
      config:
        url: http://actual-http-api:5007   # the sidecar — what the widget fetches from
        api_key: your-sidecar-api-key
        budget_sync_id: your-sync-id
        # encryption_password: ""     # optional; only for E2E-encrypted budgets
service_tiles:
  - id: 20000000-0000-4000-8000-000000000036
    service_id: 10000000-0000-4000-8000-000000000036
    widget:
      type: actualbudget-categories
      config:
        # limit: 8                    # optional; top N categories by spend (1–50, default: 8)
        # hide_income: true           # optional; exclude income categories (default: true)
        # hide_empty: true            # optional; exclude categories with no budget/spend (default: true)
        # currency: USD               # optional; ISO 4217 code (default: USD)
        # locale: en-US               # optional; e.g. en-GB, de-DE (automatic formatting when omitted)
        # timezone: Europe/Warsaw     # optional; IANA name (defaults to the server's timezone)
        # privacy_mode: true          # optional; blur amounts until hover (default: true)
```

#### `actualbudget-accounts`

Lists all accounts with their current balance, filtered by closed/off-budget status, plus a Net worth total row.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000037
    name: Budget Accounts
    launch_url: http://192.168.1.x:5006     # your Actual Budget server, reachable from your browser
    icon: di-actual-budget
    integration:
      type: actualbudget
      config:
        url: http://actual-http-api:5007   # the sidecar — what the widget fetches from
        api_key: your-sidecar-api-key
        budget_sync_id: your-sync-id
        # encryption_password: ""     # optional; only for E2E-encrypted budgets
        # (no timezone field here — this widget's balances aren't resolved
        #  against a date, so nothing in it reads config.timezone)
service_tiles:
  - id: 20000000-0000-4000-8000-000000000037
    service_id: 10000000-0000-4000-8000-000000000037
    widget:
      type: actualbudget-accounts
      config:
        # exclude_closed: true        # optional; hide closed accounts (default: true)
        # exclude_offbudget: false    # optional; hide off-budget accounts (default: false)
        # currency: USD               # optional; ISO 4217 code (default: USD)
        # locale: en-US               # optional; e.g. en-GB, de-DE (automatic formatting when omitted)
        # privacy_mode: true          # optional; blur amounts until hover (default: true)
```

#### `actualbudget-schedules`

Shows upcoming bills and income rules, sorted by due date, with relative due dates ("today", "3d", "overdue") and a footer showing how many are due soon — within `min(7, days_ahead)` days — or already overdue. Set `days_ahead` below 7 and the footer's own label shrinks to match, so it never promises a window `days_ahead` has already excluded the data for.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000038
    name: Budget Schedule
    launch_url: http://192.168.1.x:5006     # your Actual Budget server, reachable from your browser
    icon: di-actual-budget
    integration:
      type: actualbudget
      config:
        url: http://actual-http-api:5007   # the sidecar — what the widget fetches from
        api_key: your-sidecar-api-key
        budget_sync_id: your-sync-id
        # encryption_password: ""     # optional; only for E2E-encrypted budgets
service_tiles:
  - id: 20000000-0000-4000-8000-000000000038
    service_id: 10000000-0000-4000-8000-000000000038
    widget:
      type: actualbudget-schedules
      config:
        # limit: 6                    # optional; top N schedules (1–50, default: 6)
        # days_ahead: 30              # optional; schedules due within N days (1–365, default: 30)
        # currency: USD               # optional; ISO 4217 code (default: USD)
        # locale: en-US               # optional; e.g. en-GB, de-DE (automatic formatting when omitted)
        # timezone: Europe/Warsaw     # optional; IANA name (defaults to the server's timezone)
        # privacy_mode: true          # optional; blur amounts until hover (default: true)
```

**Config fields (shared across all four widgets):**

| Field | Required | Description |
|---|---|---|
| `url` | Yes | Base URL of your actual-http-api sidecar (e.g. `http://actual-http-api:5007`). **Not** your Actual Budget server URL. |
| `api_key` | Yes | The bridge’s active `API_KEY` value, or contents of `API_KEY_PATH`; reuse it or deliberately rotate it with every client updated. |
| `budget_sync_id` | Yes | Your budget's Sync ID from Actual → Settings → Show advanced settings. |
| `encryption_password` | No | The existing budget encryption password, required only for end-to-end-encrypted budgets; distinct from the server login. |
| `currency` | No | ISO currency code (default: `USD`). Controls formatting; Kokpit does not detect the budget’s currency or convert amounts. |
| `locale` | No | BCP 47 locale (e.g. `en-GB`, `de-DE`); blank uses automatic formatting. Set explicitly for a consistent format. |
| `privacy_mode` | No | When `true` (default), amounts are blurred and reveal on hover/focus. Set to `false` to always show them. |

**`timezone` (summary, categories, schedules only — not accounts):**

| Field | Required | Description |
|---|---|---|
| `timezone` | No | IANA timezone name (e.g. `Europe/Warsaw`; default: the server's timezone). Used to resolve the current budget month (summary, categories) or schedule due-date status — "today"/"overdue" (schedules) — Kokpit's own container runs UTC unless you set `TZ` on it, so set this if you're not in UTC and see month or due-date figures off by a few hours around midnight. Not offered on `actualbudget-accounts`: account balances aren't resolved against a date, so nothing there reads it. |

**Per-widget extra fields:**

| Widget | Field | Type | Description |
|---|---|---|---|
| `actualbudget-summary` | `size_defaults` | bool | Show 2/3/6 figures by tile size (new editor presets: `true`; existing/YAML configurations: `false`). |
| `actualbudget-categories` | `limit` | int | Top N categories by percent spent descending after filters, 1–50 (default: 8). |
| `actualbudget-categories` | `hide_income` | bool | Exclude income categories (default: `true`). |
| `actualbudget-categories` | `hide_empty` | bool | Exclude categories with both current-month budgeted and spent amounts zero, even with carryover (default: `true`). |
| `actualbudget-accounts` | `exclude_closed` | bool | Hide closed accounts (default: `true`). |
| `actualbudget-accounts` | `exclude_offbudget` | bool | Hide off-budget accounts (default: `false`). |
| `actualbudget-schedules` | `limit` | int | Top N schedules, 1–50 (default: 6). |
| `actualbudget-schedules` | `days_ahead` | int | Future horizon, 1–365 days (default: 30); includes today and all returned overdue schedules with a next date, excluding completed ones. |

**Displayed stats / information:**

| Widget | Shows |
|---|---|
| `actualbudget-summary` | To Assign (ready to budget), Total Budgeted, Total Spent (abs), Remaining balance, count of overspent categories, Net Worth (sum of open account balances, including off-budget accounts; — if the optional accounts lookup fails). |
| `actualbudget-categories` | Category name/group, Spent / Available amounts with usage bar, colour status — mutually exclusive: green under 85% spent, yellow 85–100% spent, red when the category is overspent (balance below zero, which takes priority over the percentage). Sorted by % spent descending. |
| `actualbudget-accounts` | Account name, off-budget marker, current balance. Footer shows Net worth total. |
| `actualbudget-schedules` | Payee name, amount, relative due date. Footer shows count due within `min(7, days_ahead)` days or overdue (e.g. "Due within 3 days or overdue" when `days_ahead: 3`). |

**Access:** Kokpit requests data with GETs and provides no budget-editing actions. The bridge’s API key also authorizes write operations, so it is not a read-only permission scope. The bridge downloads a local budget cache; protect its data volume and use HTTPS or a trusted private network.

---

### Docker

Shows one Docker Engine’s running/total container counts and a scrolling, name-sorted list with state, name, image and Docker’s status text. Add/Edit Service includes the numbered socket setup guide, field/footprint/refresh help, troubleshooting and the shared outdated-instructions/GitHub-issue notice. **No API key, Docker Hub account or registry login is needed.**

**Access model:** this widget connects to a Unix socket. Access to an unrestricted **rootful** Docker daemon can grant root-level host control. Mounting the socket with `:ro` does **not** restrict Engine API methods to reads; it protects the mounted filesystem entry. Grant access only to a trusted Kokpit deployment. Kokpit itself issues only GET requests. Docker documents the [daemon attack surface](https://docs.docker.com/engine/security/#docker-daemon-attack-surface) and [socket/group privileges](https://docs.docker.com/engine/install/linux-postinstall/#manage-docker-as-a-non-root-user).

**Setup:**

1. On the **Docker daemon host**, locate the running Engine’s actual Unix socket. Standard Linux installations normally use `/var/run/docker.sock`. [Rootless Docker](https://docs.docker.com/engine/security/rootless/tips/) normally uses `$XDG_RUNTIME_DIR/docker.sock`, often `/run/user/1000/docker.sock`; use the actual daemon user’s path. Verify it is a socket, not a directory. `docker context inspect` can show a CLI context’s endpoint, but Kokpit does not read CLI contexts or `DOCKER_HOST`.
2. Add a bind mount to the existing Kokpit Compose service, keeping its image, ports, environment and data/config mounts. **Source is on the daemon host; target is inside Kokpit.** This example keeps the default target and rejects a missing source instead of creating a directory:

```yaml
services:
  kokpit:
    # Keep the rest of your existing Kokpit service configuration.
    volumes:
      - ./data:/data
      - type: bind
        source: /var/run/docker.sock
        target: /var/run/docker.sock
        read_only: true
        bind:
          create_host_path: false
```

For a different host socket, change only `source` when keeping the default target. The equivalent short mount is `/var/run/docker.sock:/var/run/docker.sock:ro`, but a missing source can become a directory. See Docker’s [bind-mount guide](https://docs.docker.com/engine/storage/bind-mounts/) and [Compose volume syntax](https://docs.docker.com/reference/compose-file/services/#volumes).

3. From the Compose project directory, apply the change with `docker compose up -d kokpit`, using your actual service name and usual Compose file/profile options. [`compose up`](https://docs.docker.com/reference/cli/docker/compose/up/) recreates services whose configuration changed. A plain restart does not add a new mount. A source installation instead needs its runtime user to have appropriate access to the local socket.
4. In Add/Edit Service, select **Docker**. Leave **Socket path** blank to use `KOKPIT_DOCKER_SOCKET` when configured, otherwise `/var/run/docker.sock`. An explicit field overrides the environment. For a custom **container target**, enter its filesystem path without `unix://`; also configure the published image’s `KOKPIT_DOCKER_SOCKET` to that target **before recreating the service**, so startup permission setup examines the same socket. Changing this field alone creates neither the mount nor its permissions.
5. Set **Max rows** to a whole number 1–50, or leave it blank for 10. **Test connection** when enabled, wait for **Connection OK**, then **Save**; otherwise save and verify the tile. Default polling is **15,000 ms (15 seconds)**, with the editor’s **5,000 ms** minimum override. The optional service URL is a separate browser link, such as your management UI, and is not the socket connection.

**Production image permissions:** the [entrypoint](docker-entrypoint.sh) starts with permission to prepare the runtime, checks the environment-selected/default socket and then runs the app as `nextjs`. For a socket owned by a **nonzero GID**, it adds `nextjs` to the matching group. That group must still have permission to connect. It deliberately skips GID 0; custom images, user/entrypoint overrides, rootless/user-namespace mappings and host security policies can need administrator-specific setup. Use a dedicated permitted group or restricted socket service; do not make the socket world-writable or add privileged mode to bypass a permission error. Automatic setup reads the environment/default, not a widget’s explicit path. Use a valid nonempty environment path, or unset it for the default.

**YAML example:** connection configuration belongs to the service; the row limit belongs to the tile.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000050
    name: Docker
    icon: docker
    integration:
      type: docker
      config: {}
service_tiles:
  - id: 20000000-0000-4000-8000-000000000050
    service_id: 10000000-0000-4000-8000-000000000050
    widget:
      type: docker
      config:
        max_items: 10
```

| Field | Required | Meaning |
| --- | --- | --- |
| `socket_path` | No | Unix socket filesystem path visible inside Kokpit. Explicit field → `KOKPIT_DOCKER_SOCKET` → `/var/run/docker.sock`. No URI prefix, TCP/HTTP/SSH address or Windows named pipe. |
| `max_items` | No | List row cap, whole numbers 1–50/default 10. Applied after state filtering and name sorting; does not limit the API request or summary counts. |

**What appears:** the unchanged Default **3×4** footprint shows all-Engine counts above the list. Total includes every returned container, including stopped containers and Kokpit itself when present. Running counts only state `running`. Rows include `running`, `paused` and `restarting`, sorted by name before the cap; paused/restarting are amber and do not count as running. Running rows are green. Status text comes from Docker and can include uptime or restart state. When no listed states remain, the empty-list message is No running containers; stopped containers can still make Total positive. There are no project/name/health/image filters, per-container CPU/RAM stats or cross-node Swarm inventory. A failed refresh retains previous data with a warning.

**Troubleshooting and restricted access:** check the mount source/target and socket type for missing-path errors, and inspect the app’s runtime permissions for `EACCES` rather than assuming that a CLI command run as root proves app access. Kokpit requests `GET /_ping`, reads its `Api-Version` header and then requests `GET /v<version>/containers/json?all=1`. It caches the negotiated version per socket and clears it after a non-200 list response so a subsequent refresh can renegotiate. If the daemon does not supply a usable version header, fallback API 1.44 must be supported. Each socket request has a three-second idle timeout, rather than a total-duration limit. Docker’s [API reference](https://docs.docker.com/reference/api/engine/) and upstream [API contract](https://github.com/moby/moby/blob/master/api/swagger.yaml) document ping/version headers and the all-containers list.

Kokpit does not directly support TCP, TLS, SSH, Docker CLI contexts or Windows named pipes. A [Tecnativa socket proxy](https://github.com/Tecnativa/docker-socket-proxy) is an optional separate component, and its default TCP `:2375` listener cannot be entered as `socket_path`. To enforce an API policy, an administrator must configure the necessary ping/container-list read routes, keep mutation routes blocked, preserve `Api-Version`, and expose an appropriately permission-restricted **private Unix bridge** to Kokpit. Keep the proxy network private and do not publish an unauthenticated Docker listener. Follow that project’s deployment/security documentation; a raw-socket `:ro` mount is not a substitute for API filtering.

---

### System Stats

Reads CPU, Memory, Disk, Network, Load and optional Docker counts from the paths visible to the Kokpit process. **No monitoring agent, API key or external account is needed.** CPU/Memory/Network/Load require readable Linux procfs files. Disk uses `statfs`; Docker uses a Unix socket only when selected. This widget reads kernel/filesystem views rather than Docker cgroup CPU/RAM limits or another machine’s URL.

Add/Edit Service includes a numbered local setup guide, field and footprint help, troubleshooting, and the shared outdated-instructions/GitHub-issue notice. Informational widgets now display their own guide when no API integration is selected; an existing selected integration keeps its connection guide.

**Setup:**

1. Choose **System Stats** and the desired footprint/readings. New editor presets enable **Choose default fields by tile size**: Compact uses CPU/Memory, Wide adds Disk, and Detailed adds Network/Load/Docker. To override defaults, select **every** wanted field. An explicit list replaces the defaults; clearing every selected checkbox saves an intentionally empty widget. **Use default fields** removes that list.
2. Choose the procfs view. Empty **Proc path** uses `KOKPIT_PROC_PATH`, otherwise `/proc`. For an explicit host procfs bind on a **Linux Docker host**, bind `/proc` read-only to `/host/proc` and set the field or environment to `/host/proc`. Keep existing data/config mounts. This does not change the process’s network namespace.
3. For **Disk**, use an existing path on the intended filesystem **inside Kokpit**. Default `/` is Kokpit’s root filesystem view. To measure a different filesystem, bind an existing directory from it, such as `/mnt/storage` to `/host/storage`, and set **Disk path** to `/host/storage`. This measures filesystem capacity, not recursive directory size. Mount only the host content you need.
4. For **Network**, inspect the selected procfs root’s `net/dev` file from inside Kokpit and use one exact interface name, or leave **Network interface** empty to sum all non-loopback interfaces. The reading follows Kokpit’s network namespace; a host `/proc` bind alone does not expose host interfaces. See the separate host-networking instructions below if that is the intended scope.
5. Mount a Docker socket only if **Docker containers** is selected, including through Detailed size defaults. Follow the [Docker guide](#docker) for its socket mount, owning-group permissions and host-control implications. Empty **Docker socket** uses `KOKPIT_DOCKER_SOCKET`, otherwise `/var/run/docker.sock`. For a custom target, the published image also needs the same environment path for startup group setup. A `:ro` socket bind does not enforce read-only Engine API methods.
6. Apply mount/environment changes from the Compose project with `docker compose up -d kokpit`, using the actual service name and usual project file/profile options. A plain restart does not add mounts. **Test connection** when enabled, then **Save** and inspect each selected reading; otherwise save and check the tile. The test uses the current footprint/fields and does not validate unused paths. Optional Docker failures can still produce **Connection OK** while the tile says **Docker unavailable**.

For example, merge these optional binds into an existing Linux-host Compose service, retain its other configuration, and replace the storage source with an existing directory on the filesystem you want. `create_host_path: false` rejects a missing source instead of creating an unintended directory. The storage bind is unnecessary when Disk is not selected; a host procfs bind is unnecessary when the default procfs view is already suitable.

```yaml
services:
  kokpit:
    # Keep the rest of your existing Kokpit service configuration.
    volumes:
      - ./data:/data
      - type: bind
        source: /proc
        target: /host/proc
        read_only: true
        bind:
          create_host_path: false
      - type: bind
        source: /mnt/storage
        target: /host/storage
        read_only: true
        bind:
          create_host_path: false
    environment:
      KOKPIT_PROC_PATH: /host/proc
```

The Docker socket is deliberately separate: add its mount only when required, following the [Docker setup](#docker). Docker’s [bind documentation](https://docs.docker.com/engine/storage/bind-mounts/), [Compose syntax](https://docs.docker.com/reference/compose-file/services/#volumes) and [recreation behavior](https://docs.docker.com/reference/cli/docker/compose/up/) support this deployment procedure.

**Host network interfaces on rootful Linux Docker Engine:** if you deliberately want Kokpit to share the host network namespace, set `network_mode: host` on that Compose service, remove its `ports` mappings and recreate it. Host networking removes network isolation and published-port mappings do not apply; Kokpit listens directly on its configured `PORT` (default 3000), which must be available and reachable only as intended. Recheck the visible interface names. See Docker’s [host-network driver documentation](https://docs.docker.com/engine/network/drivers/host/). Rootless networking depends on Engine/RootlessKit versions: follow Docker’s [rootless networking guidance](https://docs.docker.com/engine/security/rootless/troubleshoot/) and verify the visible interfaces. Older implementations kept host mode inside RootlessKit. On Docker Desktop, Linux procfs still describes its Linux environment/VM, not native macOS or Windows metrics. Keep the normal container network if that is the desired scope.

The [Linux network documentation](https://man7.org/linux/man-pages/man5/proc_pid_net.5.html) explains why: `/proc/net` links through `/proc/self/net`, whose data belongs to the reading process’s network namespace. The fetcher reads `<proc_path>/net/dev`; it does not enter a host namespace. CPU/memory procfs figures can describe the shared kernel rather than a container’s resource limits. This is a scope clarification, not a change to collection behavior. For a remote machine, use an Agent integration such as Netdata rather than entering a remote URL here.

**Fields and defaults:** all paths are local to Kokpit’s runtime. An empty form field omits the override; use a valid nonempty environment path or unset the corresponding variable for its default.

| Field | Meaning |
| --- | --- |
| `proc_path` | Procfs root: explicit field → `KOKPIT_PROC_PATH` → `/proc`. CPU reads `stat`; Memory reads `meminfo`; Network reads `net/dev`; Load reads `loadavg` and `stat`. It does not select the disk filesystem or change network namespaces. |
| `disk_path` | Existing path on the filesystem to measure, default `/`. Enter a container bind target when measuring another host filesystem. Used only for Disk. |
| `interface` | One exact, case-sensitive visible interface name. Empty sums non-loopback interfaces present in both samples. `lo` is always excluded; an absent/unknown name gives zero rates. Bridges, virtual devices and tunnels can count the same traffic on several interfaces. |
| `docker_socket_path` | Optional container-side Unix socket path: explicit field → `KOKPIT_DOCKER_SOCKET` → `/var/run/docker.sock`. Used only when Docker is selected. Explicit widget configuration does not initialize the published image’s startup permissions; use the same custom target in the mount/environment. No API key, URI prefix, TCP/HTTP/SSH endpoint or Windows named pipe. |
| `size_defaults` | With no custom `fields`, `true` chooses 2/3/6 readings by footprint. New editor presets set `true`; an omitted saved value or `false` keeps historical CPU/Memory/Disk/Network defaults at every size. |
| `fields` | Explicit list of `cpu`, `memory`, `disk`, `network`, `load`, `docker`; it always overrides `size_defaults`. Check every wanted field. `[]` deliberately shows **No stats to show**. **Use default fields** removes this list and lets the size-default checkbox choose the defaults. |

**Footprints:** Compact **3×2** shows CPU/Memory percentages with size defaults; Wide **6×2** adds Disk; Detailed **3×4** shows all six rows, with Docker best effort. Summary Memory/Disk values expose used/total and available capacity on hover or keyboard focus; Escape closes those details. Existing valid footprints and custom/historical field lists remain unchanged. Short canvases scroll when the full selection needs more room. There are no graphs, history-window settings or per-core selectors.

**Readings and troubleshooting:**

- CPU uses differences in the aggregate `cpu` counters, counting idle + iowait as idle, rather than one process’s CPU use. It is displayed on a 0–100% scale across the visible CPUs.
- Memory used is `MemTotal − MemAvailable`. If `MemAvailable` is absent, available falls back to `MemFree + Buffers + Cached`. The kernel’s available estimate accounts for reclaimable memory and differs from “everything except free”; this can differ from Netdata RAM or Docker’s memory accounting.
- Disk total is `blocks × bsize`; used is `(blocks − bfree) × bsize`; available is `bavail × bsize`. Available is for an unprivileged user, so reserved free space can make used + available less than total. The percentage is used/total, which can differ from tools using another denominator. A wrong/missing bind or a path on a different filesystem explains many capacity mismatches.
- Network shows received/transmitted bytes per second. Rates use two short samples per refresh, separated by a 250 ms pause plus collection overhead; the fetcher uses actual elapsed time for network rates. They are not averages over the whole refresh interval. Counter resets are clamped per interface, and an unknown interface or genuinely idle connection can show zero.
- Load shows the raw first three `loadavg` values: 1/5/15-minute averages, without division by CPU core count. These are not percentages.
- Selected procfs files must be readable by the runtime user. There is no non-Linux fallback for those fields. Unselected fields do not read their paths. Missing required reads can fail the refresh; optional Docker failures normally show **Docker unavailable** while other readings remain. The widget has an eight-second overall fetch budget.
- Default refresh is **10,000 ms (10 seconds)**; the editor minimum is **5,000 ms**. A failed refresh retains previous values with a warning. More frequent refreshes do not add history. The optional service URL opens a browser link and does not choose a remote machine to monitor.

The [kernel procfs guide](https://docs.kernel.org/filesystems/proc.html), Linux manuals for [CPU counters](https://man7.org/linux/man-pages/man5/proc_stat.5.html), [memory](https://man7.org/linux/man-pages/man5/proc_meminfo.5.html), [network namespaces/counters](https://man7.org/linux/man-pages/man5/proc_pid_net.5.html), [load averages](https://man7.org/linux/man-pages/man5/proc_loadavg.5.html) and [filesystem statistics](https://man7.org/linux/man-pages/man2/statfs.2.html) back these explanations. The widget’s own parser/fetcher determines its field selection, fallbacks and display calculations.

**YAML example:** local options belong to the tile, without a service API integration. These explicit paths require the matching binds described above; remove unneeded paths/fields for your deployment.

```yaml
services:
  - id: 10000000-0000-4000-8000-000000000051
    name: System
    icon: mdi-server
service_tiles:
  - id: 20000000-0000-4000-8000-000000000051
    service_id: 10000000-0000-4000-8000-000000000051
    footprint:
      columnSpan: 6
      rowSpan: 2
    widget:
      type: system-stats
      config:
        proc_path: /host/proc
        disk_path: /host/storage
        size_defaults: true
```
---

## Contributing

Contributions are welcome. Please open an issue first to discuss significant changes before sending a pull request.

- **Bug reports & feature requests:** open a GitHub issue
- **Pull requests:** branch from `main`, keep changes focused, and make sure `npm run lint`, `npm run type-check`, and `npm test` all pass before submitting
- Follow the existing code style — ESLint and TypeScript strict mode are enforced in CI

## License

MIT — see [LICENSE](LICENSE) for details.
