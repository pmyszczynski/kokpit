# Architecture

Kokpit is a Docker-first Next.js dashboard. `settings.yaml` is the source of
truth for dashboard configuration. SQLite persists account and session state;
it does not hold dashboard configuration. Server code owns configuration I/O,
credentials, and upstream integration requests. Browser components receive a
safe settings projection and render the dashboard and editor.

## System overview

```text
settings.yaml ──► config loader/schema ──► protected dashboard
     ▲                    │                         │
     │                    ├──► safe settings API ───┼──► settings editor
     │                    │                         │
     └──── authenticated PATCH /api/settings ◄──────┘

SQLite users.db ──► opaque session lookup ──► route and API guards

service integration config + tile widget options
        └──► /api/widget (server-side fetch) ──► browser widget polling
```

## Runtime and routing

The application uses the Next.js App Router.

- [`src/instrumentation.ts`](../src/instrumentation.ts) loads the Node-only
  instrumentation module at runtime, outside production builds. That module
  validates configuration and starts the file watcher.
- [`src/app/layout.tsx`](../src/app/layout.tsx) loads the configured theme and
  appearance before rendering the application.
- [`src/app/(protected)`](../src/app/(protected)) contains the dashboard and
  settings experience. Its layout sends unauthenticated visitors to login and
  sends visitors to setup when authentication is enabled but no users exist.
- Login, setup, password recovery, and `/api/health` are public. Protected API
  routes use `isRequestAuthenticated()` before returning or changing data.

Server components render the dashboard. Client components run the settings
panel, edit mode, drag-and-drop, and widget refresh UI. Keep Node-only
configuration code out of client imports: shared config types and pure helpers
live in `src/config/`, while filesystem and locking APIs are exposed through
`src/config/server.ts`.

## Configuration and persistence

`src/config/schema.ts` defines schema version 2. The core model separates
reusable services from their dashboard placements:

- `services[]` contains identity, launch metadata, and an optional integration
  connection.
- `service_tiles[]` references a service and owns its group, footprint, widget
  type, and widget-specific options.
- `groups[]`, `bookmarks[]`, `appearance`, `layout`, and `auth` complete the
  dashboard configuration.

The loader in `src/config/loader.ts` validates YAML, migrates supported legacy
shapes, and writes under an inter-process lock. Configuration writes are
installed atomically and compare a source revision so an editor cannot silently
overwrite an external change. The watcher invalidates the cache after on-disk
edits; routes return a conflict while a replacement file is incomplete.

Persistence locations are environment-configurable:

| Purpose | Environment variable | Source/local default | Production image default |
| --- | --- | --- | --- |
| Dashboard configuration | `KOKPIT_CONFIG_PATH` | `settings.yaml` | `/data/settings.yaml` |
| Users and sessions | `KOKPIT_DB_PATH` | `data/users.db` | `/data/users.db` |
| Icon and background uploads | `KOKPIT_UPLOADS_PATH` | `data/uploads` | `/data/uploads` |

The production image uses `/data` as its persistent location and the quick-start
Compose configuration mounts that directory from the host. Uploaded assets are
stored beneath the uploads directory; upload routes validate file types and
sanitize SVGs.

### Configuration transfers and local rotation

`POST /api/settings/backup` is the only browser route returning raw YAML.
Keep it separate from the redacted settings projection. All POST actions require
enabled authentication, the trusted mutation header, a session, the current
password and `If-Match` from `X-Config-Revision`. Read bounded JSON after the
initial authorization. Revalidate the session across bcrypt and compare the
fresh stable source after all awaits. Responses use private no-store headers.
Do not log request bodies, raw parser exceptions, backup contents or passwords.

| JSON action | Additional inputs | Success |
| --- | --- | --- |
| `export` | `password` | Exact YAML attachment |
| `manual` | `password` | Local filename |
| `import` | `password`, `source`, `confirm: true` | Rollback filename |
| `schedule` | `password`, complete `schedule` object | Saved schedule and `X-Config-Revision` |

Require all four schedule keys (`enabled`, `directory`, `interval_hours`, `keep`)
and reject extra keys. Reuse the YAML limits. Pass only `backups` to
`writeConfigSnapshot` with the authorized bytes and revision. Check the
scheduler after publication, so a failed copy cannot roll back a successful
policy update. The client acknowledges the revision before refreshing the
server snapshot. Keep unsaved policy fields in memory and exclude the password
from draft storage.

`GET /api/settings/backup` reads status without creating directories or writing
a file. Require enabled authentication, an active session, `X-Kokpit-Request: 1`
and an exact `If-Match`. This read does not require the password. Return only
`last` and `next` (epoch milliseconds or null), `due` and a nullable, sanitized
`error` with private no-store headers. Both scheduler and reader inspect the
same private directory and regular scheduled filenames. Compute deadlines
from the latest timestamp and interval. A due schedule without a prior file
has no absolute deadline. Disk history survives restarts. The latest failed
write is process-local, scoped to the storage and policy, and cleared by a
successful check. Never expose raw filesystem errors or host paths.

Import rejects unsupported documents and migrations, replaces the uploaded
auth and backup sections with local policy, then validates the serialized
candidate through the ordinary loader without allowing migrations. The loader
locks and checks the authorized source, writes a private rollback copy, uses
the existing no-replace installation protocol, then publishes through the same
cache and lifecycle listeners as PATCH. Do not garbage-collect uploads during
restore. YAML rollback can still require separately restored uploads.

Node instrumentation starts one unreferenced timer per process. Ticks read
published policy and take the same inter-process lock before checking the
last scheduled timestamp. No external scheduler, request or browser is needed.
The storage module accepts a validated directory component below an operator
root, uses exclusive temporary files and hard links, and rotates only regular
files of the same kind after publication. Keep the root under operator control.
See [operator instructions](../README.md#configuration-backups).

## Authentication and authorization

Users live in SQLite (`src/auth/db.ts`) with bcrypt password hashes, optional
TOTP secrets, recovery-code state, and a per-user session version. Login
creates a random opaque session token, stores only its SHA-256 hash in the
`sessions` table, and sends the raw token in the `httpOnly`, same-site `session`
cookie. Sessions can be listed and revoked. Their server-side idle timeout is
configured with `auth.session_idle_timeout_hours`; `0` means no idle expiry.

JWTs are used only for five-minute TOTP challenges. `KOKPIT_SESSION_SECRET`
signs those challenges and other server-side signed values. When it is absent,
Kokpit persists a generated secret beside the database. `KOKPIT_AUTH_DISABLED=true`
overrides `auth.enabled` for a trusted network. `KOKPIT_INSECURE_COOKIE=true`
removes the production secure-cookie flag for local HTTP testing.

Administrators can edit shared configuration. Viewers can manage their own
layout and account security. Disabling authentication makes the editor public.

New recovery codes use salted bcrypt over normalized random values. Existing
SHA-256 digests are accepted once on reset. Validation checks the block state
again inside the credential update transaction. Concurrent recovery code
rotations compare the initial hash and live session in the same SQL update.
A stale request receives HTTP 409 without a code.

Authentication defaults to enabled even for partial `auth` configuration. Initial
account creation requires the same-origin mutation header and JSON content type.
Password login, TOTP verification/removal and password recovery reserve account
and shared rolling request budgets in SQLite before checking credentials. Recovery
counter keys hash usernames rather than retaining submitted names. The transaction
prevents concurrent attempts or process restarts from bypassing the limits.
Removing TOTP also requires the current password. Throttled requests return HTTP
429 with `Retry-After`. See the README
Login sessions section for the limits and expiry behavior.

## Widgets and integrations

`src/integrations/index.ts` registers integration modules, and
`src/widgets/index.ts` holds their definitions. An integration describes its
connection schema and editor fields; a widget describes its option schema,
fetcher, renderer, refresh behavior, and supported footprints.

`/api/widget` resolves a tile ID to its saved service connection and tile
options, validates them, combines them only on the server, applies the widget's
hard timeout, and calls its fetcher. The browser receives widget data, never
the connection credentials.

`/api/settings` returns a client-safe settings projection. Registry-declared
credential fields are represented by signed references so the editor can retain
an existing credential without reading it. The server verifies those references
when a settings update is saved. Opaque tile configurations accept only declared
non-secret option overrides. Credentials split across service and tile configs
remain bound to their effective connection destination, including when services
change independently or a new tile reuses a saved connection.

RSS parsing runs in a terminable worker with time, heap and concurrency limits.
XML node, attribute and depth budgets bound DOM allocation, and sibling traversal
does not materialize live collections. The standalone build includes the parser
and its runtime dependencies.

To add an integration, create its API client and widget renderer under
`src/integrations/<name>/`, register its definitions, import it from
`src/integrations/index.ts`, add tests, and document its YAML fields in the
README Widgets section.

## Dashboard rendering and editing

`ServiceGrid` resolves group order, tile placement, bookmark placement, and
invalid widget configuration for the dashboard. Edit-mode components under
`src/components/edit/` stage changes locally. Save sends changed top-level
configuration sections through `PATCH /api/settings` with `If-Match`; discard
leaves `settings.yaml` unchanged. Tile and group drag-and-drop do not persist
until the user saves.

Appearance is resolved server-side for the first render. Arbitrary
`appearance.custom_css` is emitted in the `user-custom` cascade layer; only
closing-style-tag sequences are escaped before interpolation. The layer is
declared after the application layers so user CSS can override them.

## Deployment and operations

The Dockerfile builds Next.js standalone output, then runs it in a Node 22
Alpine image as a non-root user. `docker-entrypoint.sh` creates `/data` and,
when a Docker socket is mounted, adds the runtime user to its owning group. The
Docker socket remains a high-privilege host interface even when mounted read-only.

`docker-compose.yml` provides `kokpit-dev` for hot reload and `kokpit` for the
production runner. `/api/health` is intentionally unauthenticated for Docker
and monitoring health checks.

## Testing and delivery

Unit tests live under `src/__tests__`; Playwright covers dashboard, visual, and
authentication flows under `e2e/`. CI runs lint, type-check, and unit tests as
separate jobs, then runs normal and production-auth E2E suites. Release
automation runs the full gate, creates a GitHub release, and invokes the Docker
publish workflow, which publishes and verifies the expected GHCR manifests.

See [TESTING.md](TESTING.md) for local validation and visual-baseline guidance,
and [DOCKER_RELEASES.md](DOCKER_RELEASES.md) for the release procedure.

## Dashboard page boundaries

Schema v2 accepts optional ordered `pages`. Root groups, layout and unassigned
placements belong to the stable home ID. Other pages scope group declarations
and ungrouped ordering. The catalog and tile UUID namespace are global.
`config/pages.ts` projects one page for the existing grid. ServiceGrid resolves
the requested ID against the authorized snapshot before rendering. Only the
active page mounts data pollers. PageEditor merges scoped edits back into one
revision-checked draft. Preserve sibling placements on every mutation and
validate references on the complete candidate. Duplicates reuse service IDs,
generate fresh tile UUIDs and reject opaque tile references. Settings edits
retain page ownership. Declarative page data travels with configuration backups.

## Account authorization and personal layouts

Roles, invitations and private view preferences live in the per-installation
SQLite database. Startup migrates pre-role users to administrators. New raw
rows default to viewer. Setup uses a guarded insert for the initial admin.
The users table carries the account generation. Session issuance checks it
and blocked state. Changes to role, block state and deletion remove sessions,
challenges and issued invitations under the same immediate transaction.
Session revocation can target one device or every session. Each administrative
transaction checks the actor and session after password verification and
rejects self-targeting. This preserves an active administrator during races.

`getRequestAccess` resolves the current session to a minimal identity. Recheck
the exact config after asynchronous authorization. Use `adminFailure` before
reading editor payloads and after awaited body reads. Public mode explicitly
retains shared edits. Backup, account management and connection tests still
require login. The settings RSC redirects viewers before creating a settings
projection. The account RSC passes safe labels, placement IDs and a neutral
account-only settings model. The revision poll masks a changed browser
identity or revoked session and differentiates viewers from pending migrations.

- `GET /api/users` returns the user roster, pending invitations and safe
  device metadata. `POST /api/users` accepts a strict action and password.
  The invitation response alone includes a random 32-byte token. Only a
  SHA-256 digest is stored. The browser uses a fragment and removes it
  from history on arrival. Never log the token, password or recovery code.
- `POST /api/join` accepts a token and password. Rate-limit before hashing.
  After hashing, recheck issuer, expiry, enablement and token in a write
  transaction. Consume and create together or roll back both.
- `POST /api/preferences` accepts a start page and up to 3,000 tile IDs
  each for order and visibility. Resolve ownership from the session and
  compare the account-specific preference revision via If-Match. Ignore
  stale references at render time. Filter only the read projection, leaving
  the authoritative layout and integration access unchanged.

All three POST routes require a same-origin JSON request with X-Kokpit-Request
set to 1. Requests have bounded bodies. Account responses are private, no-store.
