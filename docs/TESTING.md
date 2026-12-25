# Testing

CI runs lint, type-check, and unit tests as separate jobs. The E2E job then runs
the browser suites in this order (`.github/workflows/ci.yml`):

1. **E2E tests** (Playwright, real Next.js dev server + mocked upstream services) — `npm run test:e2e`
2. **Auth E2E tests** (Playwright, production build) — `npm run test:e2e:auth`

**Unit tests** use Vitest + Testing Library + jsdom and run as
`npm test` / `npm run test:coverage`.

## Required pre-PR gate

After final edits and immediately before committing the intended feature branch, run this local validation sequence. Stop and fix any failure before committing or pushing. Focused tests are useful while developing, but are not a substitute for this sequence:

```sh
CI=true npm run lint
CI=true npm run type-check
CI=true npm run test:coverage
CI=true npm run test:e2e:nonvisual
CI=true npm run test:e2e:auth
```

Each command sets `CI=true` so Playwright cannot reuse a stale local server. The sequence does not require a clean worktree, a pushed commit, a PR, GitHub CLI, or network access.

After the local gate passes, commit and push, then open or update the PR.
Inspect its actual GitHub CI checks directly; do not mark the work ready or
complete until all jobs, including E2E, are green. CI is independent
confirmation of local results, not a replacement for running them first.

## Verifying dependency releases

Review the complete lockfile diff, including nested packages. For 0.36.2 the
semver update also moves the TypeScript ESLint toolchain and its glob parser.
Run `npm ci` from the reviewed lockfile before the gate above. Check
`npm ls semver --all` for the installed tree (different major versions can
coexist). The build identity tests check compiled metadata. The browser probe
test compares both live API responses with the package and lockfile versions.
After deployment repeat the probe against the published image.

## Configuration backup coverage

Use the following focused tests for the storage, HTTP and UI layers.

```sh
npx vitest run src/__tests__/config/backups.test.ts src/__tests__/api/backup.test.ts
npx vitest run src/__tests__/components/SettingsPanel.test.tsx -t 'automatic backups|configuration restore'
```

Check due-time boundaries, manual and partial file exclusion, rotation,
failed writes and recovery. Verify that status reads leave storage untouched
and that only password-confirmed, revision-matched requests can edit the
schedule. Test draft validation, discard and revision handoff in the panel.
Run `CI=true npm run test:e2e:auth` for the production browser flow. The production auth suite prepares an isolated config under
`e2e/.runtime/auth` and uses a fresh backup folder for each run. Its browser
test checks the scheduled startup copy, rejected requests, download bytes,
manual copy, replacement confirmation, rollback and stale revisions. The
automatic-backup scenario exercises mobile layout, invalid fields, an occupied
folder, recovery, persisted YAML, exact copy contents, both timestamps and
disabling and resuming without duplicate files. Run
the full serial suite so setup creates the test account. The public suite
checks the disabled-auth boundary. Use synthetic configs for screenshots
and recordings. Never publish test credentials or real settings files.

## Unit tests

`src/__tests__/**` mirrors `src/`. Conventions:

- **API/logic layer** (`<service>.test.ts`): mock `global.fetch`, assert on the parsed return value and on thrown errors (bad HTTP status, schema-invalid JSON).
- **Component layer** (`<WidgetName>.test.tsx`): render the widget component directly via `@testing-library/react` with hand-built `data`/`loading`/`error` props — no network involved. Every widget should cover: normal data, loading (no data), error-only (no data), *stale error* (data present **and** error present — the widget must show both), and the empty/null state's CSS class.

Run `npm run test:coverage` for an HTML + lcov coverage report in `coverage/` (gitignored, uploaded as a CI artifact on every run). Coverage isn't gated by a hard threshold yet — treat drops in `coverage/index.html` as a signal, not a hard gate.

## E2E tests

`e2e/tests/*.spec.ts` run against `npm run dev` with `KOKPIT_AUTH_DISABLED=true`. Before the server starts, Playwright copies the tracked fixture (`e2e/fixtures/settings.yaml`) to its ignored runtime location (`e2e/.runtime/settings.yaml`) and points `KOKPIT_CONFIG_PATH` there. Tests can mutate the served settings through `PATCH /api/settings` or direct filesystem edits without changing the tracked fixture. The suite always starts its own server on `http://localhost:3000` and never reuses an existing dev server, so stop another local server using port 3000 before running it. A mock Plex server (`e2e/helpers/mock-plex-server.ts`) supplies upstream responses, and `playwright.config.ts` pins `workers: 1` so shared runtime-settings mutations never race across spec files.

### Visual regression (`e2e/tests/visual.spec.ts`)

Screenshot tests catch CSS/layout/theme regressions that DOM assertions can't — a widget can be structurally correct and still render broken. They cover: the dashboard in all four themes, a widget error state, a custom-CSS override, and each Settings tab.

- Screenshots are scoped to `.shell` / `.settings-panel` (not full-page) to avoid viewport/scrollbar flakiness, and mask `.status-dot` (its online/offline result depends on live network state).
- `expect.toHaveScreenshot` defaults to `maxDiffPixelRatio: 0.02` and `animations: "disabled"` (set in `playwright.config.ts`) to absorb minor anti-aliasing differences between environments without hiding real regressions.
- **Baselines must be generated on the same OS/Chromium build CI uses.** The E2E, release, and snapshot-generation jobs are pinned to `ubuntu-24.04`; `npm ci` and the lockfile pin the Playwright/Chromium version.
- After an intentional UI change, run the `Update Playwright snapshots` workflow against the feature branch. With GitHub CLI:

  ```sh
  gh workflow run update-playwright-snapshots.yml --ref <branch>
  gh run watch <run-id> --exit-status
  gh run download <run-id> --name playwright-visual-snapshots --dir e2e/tests
  ```

  Review the resulting PNG diff before committing it. Normal CI never accepts new baselines automatically.
- Ubuntu-rendered snapshots are CI confirmation and a debugging artifact, not a
  reason to push before running the local gate. If CI reports differences after
  an intentional CSS, theme, sizing, or layout change, download that named run's
  artifact, review and commit only the intended PNG changes, then rerun the
  local gate and CI before marking the PR ready.
- When the regular E2E job finds a mismatch, it preserves the failure report first, regenerates all 15 visual baselines in that same runner, and uploads them as the `playwright-visual-snapshots` artifact. Download that artifact into `e2e/tests` instead of regenerating locally.
- After every PR-opening or branch push, inspect the PR check runs directly.
  Do not hand off the PR as ready or complete until its E2E job is green.

## Dashboard pages

Run `npm test -- src/__tests__/config/pages.test.ts src/__tests__/api/settings.test.ts`
for implicit Home, independent placements, invalid references, credential
retention and YAML comments. Run `CI=true npx playwright test pages.spec.ts`
for dragging, arrow controls, duplication, deletion, default selection,
mobile navigation, discard and real persistence through the settings API.

## Accounts and roles

Run `npm test -- src/__tests__/auth/members.test.ts src/__tests__/api/members.test.ts`
for SQLite invitations, replay, stale actors, password confirmation, role
checks, session invalidation, personal ordering and stale revisions. Use
`CI=true npm run test:e2e:auth` for the standalone browser flow. It signs
in two browser contexts, checks a real invitation, viewer API denials,
personal layout isolation, promotion, session removal, blocking and deletion.
Use synthetic accounts for demos. Mask invitation links and recovery codes.
