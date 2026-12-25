# AGENTS.md

> This file is automatically read by Codex on every session.
> Keep it as a concise briefing. Full detail lives in `docs/`.

---

## Project Overview

A self-hosted personal dashboard / homepage — a modern alternative to Homepage, Homarr, Dashy, and Heimdall.

**Core goal:** The ultimate configurable homepage for a homelab or personal server. Beautiful by default, infinitely tweakable, secure enough to expose to the internet.

**Key differentiators from existing tools:**
- Dual-config: everything controllable both from a visual in-app UI **and** a `settings.yaml` file (they stay in sync)
- Built-in authentication — no reliance on external reverse proxies for basic protection
- First-class widget/integration system with a clean plugin-like API
- Modern, polished default theme with deep CSS variable support for personalization

---

## Tech Stack

- **Framework:** Next.js 16.x (App Router)
- **Styling:** CSS custom properties (`[data-theme]` attribute) + Tailwind utility layer
- **Config:** YAML (`settings.yaml` at project root / config dir)
- **Auth:** Built-in credential auth (bcrypt), SQLite-backed revocable sessions, optional TOTP 2FA
- **Deployment:** Docker + Docker Compose (primary), build-from-source as fallback
- **Database:** SQLite (better-sqlite3) for user/session state; YAML remains source of truth for layout/config
- **Testing:** Vitest + Testing Library (jsdom)

---

## Non-Negotiables

1. **Auth before external exposure** — the auth system must be complete and hardened before any feature that touches external network access.
2. **YAML ↔ UI sync** — any change made in the UI must reflect in `settings.yaml` and vice versa. These are never out of sync.
3. **No required cloud dependencies** — fully air-gappable. External APIs (weather, etc.) are opt-in widgets only.
4. **Docker-first** — primary deployment target is Docker Compose. Everything must work containerized.
5. **Custom CSS always wins** — users can inject arbitrary CSS and it must override everything without `!important` hacks.

---

## Current Focus

> Manually update this as you move through phases.

**Active phase:** Phase 4 — Polish & Growth
**Current task:** Phase 4 configuration backup, transfer and restore shipped in v0.37.0. Schedule editing and status shipped in v0.38.0. Keep the backup root under host control and derive deadlines from scheduled copies. Preserve password confirmation, local auth and schedule policy, revision checks and the rollback copy. Phase 3 empty-group ghost tiles are complete for v0.35.0, with accessible group-targeted add controls and the existing staged save/discard flow; the empty-dashboard welcome card was already complete. Dashboard pages shipped in v0.39.0. Preserve implicit Home and per-page placements. Multi-user and roles shipped in v0.40.0. Enforce admin access in the settings RSC and every shared editor API. Viewer preferences and invitations belong in SQLite. Onboarding (first-edit coach marks) and theme schema documentation remain deferred P2 items. Status indicator upgrades shipped in v0.34.0; preserve reachability/HTTP/checker distinctions, protected tooltips, lifecycle/auth boundaries, legacy `/api/ping` compatibility, existing widgets, and Search's saved and implicit Wide geometry. Netdata dashboard UI migration remains deferred.

---

## Project Structure

```
/
├── AGENTS.md               ← you are here
├── settings.yaml           ← user config (layout, services, widgets, auth)
├── docker-compose.yml
├── docs/
│   ├── Roadmap.md          ← full prioritized task list
│   └── plans/              ← implementation plans
├── src/
│   ├── app/                ← Next.js App Router (pages, API routes)
│   ├── auth/               ← auth system (users, opaque sessions, TOTP JWTs, bcrypt)
│   ├── components/         ← shared React components (Navbar, etc.)
│   ├── config/             ← YAML parser, schema, validator, theme helper
│   ├── integrations/       ← per-service integration modules (Plex, *arr apps, qBittorrent, SABnzbd, Seerr, Immich, Netdata, Unraid, Docker, Actual Budget)
│   ├── test/               ← Vitest setup
│   └── widgets/            ← widget plugin system (registry + shared widget types)
└── public/
    └── icons/              ← reserved local icon directory; icon sets are CDN-backed
```

---

## CI on Pull Requests

`.github/workflows/ci.yml` (Lint, Type-check, Unit tests, E2E) triggers on
`pull_request` with an explicit `types:` list: the three defaults (`opened`,
`synchronize`, `reopened`) plus `ready_for_review`. What that means in practice:

**Draft status is *not* why CI is missing.** GitHub runs Actions on draft PRs by
default; there is no repository setting to disable it, and `ci.yml` has no
`if: github.event.pull_request.draft == false` gate. If you don't see CI on a
draft PR, draft status is not the cause — look for one of the reasons below.
([events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows),
[community #25722](https://github.com/orgs/community/discussions/25722))

Marking a draft **Ready for review** as a user triggers CI because this
repository explicitly includes `ready_for_review` in its event list.

When a workflow uses the repository's `GITHUB_TOKEN`, the `pull_request` events
`opened`, `synchronize`, and `reopened` create runs that wait for approval.
A user with write access can select **Approve workflows to run** in the PR.
Other token-generated PR activity types, including `ready_for_review`, do not
start runs. This repository disables PR creation and approval by GitHub Actions.
[GitHub's token event rules](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs)

An API-created PR can also have no CI run at all. On PR #71, opening it through
`mcp__github__create_pull_request` produced zero `ci.yml` runs while CodeQL and
GitGuardian reported. A later push triggered `synchronize` and CI ran.

After opening a PR programmatically, inspect the checks for its current head
(`pull_request_read` with `get_check_runs`). If `ci.yml` jobs are missing,
check the PR for **Approve workflows to run** and its Actions run for
`action_required`. If approval is pending, report the run to a maintainer
with write access and wait for their decision. Only if there is no CI run
for this head should you trigger one by marking a draft ready or pushing
the next commit. A branch-filtered run list alone can miss existing runs.

Run the complete local gate before pushing, then inspect the
actual PR checks. Local validation catches failures early; GitHub CI is the
independent confirmation and must still be green before handoff.

---

## Required Pre-PR Validation

After final edits and immediately before committing, run this local validation sequence; focused tests, lint, type-check, or unit tests alone are not substitutes. Stop and fix any failure before committing or pushing. Each command sets `CI=true` so Playwright cannot reuse a stale local server:

```sh
CI=true npm run lint
CI=true npm run type-check
CI=true npm run test:coverage
CI=true npm run test:e2e:nonvisual
CI=true npm run test:e2e:auth
```

This sequence does not require a clean worktree, a PR, GitHub CLI, or network access.

After it passes, commit and push the intended branch, then open or update its
PR. Inspect the actual GitHub CI check runs directly and do not report the PR
ready or complete until all jobs, including E2E, are green. Ubuntu-generated
visual snapshots are CI confirmation and a debugging artifact—not a reason to
push before running local validation. When CI reports an intentional visual
difference, download its `playwright-visual-snapshots` artifact, review and
commit only the intended PNG changes, then rerun the local gate and CI.

---

## Release Process

`main` has a branch ruleset requiring all changes go through a PR, and GitHub Actions is deliberately **not** permitted to create/approve its own PRs in this repo (a security setting, left off on purpose — enabling it would let any workflow self-merge unreviewed changes). This means the version bump can't happen inside CI; it has to be merged as a normal PR first. When asked to cut a release, do this:

1. **Pick the version** (semver). Check the latest tag/release and the commits since it to decide patch/minor/major.
2. **Bump the version on `main` via a PR** (Actions can't do this step, so do it directly):
   - Create a branch off `main`, run `npm version <version> --no-git-tag-version`, commit `package.json` + `package-lock.json`, push.
   - Open a PR into `main` (`mcp__github__create_pull_request`) and merge it (`mcp__github__merge_pull_request`, squash).
3. **Trigger the release workflow**: `mcp__github__actions_run_trigger`, method `run_workflow`, `workflow_id: release.yml`, `ref: main`, `inputs: {"version": "<version>"}`. It runs the full test gate (lint, type-check, unit, E2E), checks `package.json` matches the input version, tags `vX.Y.Z`, creates the GitHub Release, then calls the Docker workflow.
4. **Docker publish and verification**: `release.yml` calls `.github/workflows/publish.yml` as a dependent reusable workflow. It runs the auth-enabled readiness test against the built digest before assigning any tags, then verifies each intended GHCR tag against that digest. GitHub UI releases trigger `publish.yml` from the release tag. For recovery, use the updated workflow from main.
5. **Verify**: a successful Create Release run already includes verified Docker publication. Check the new tag/release. For each stable release, a successful first attempt of Create Release on `main` updates `vX.Y.Z`, `X.Y.Z`, `X.Y` and `latest`. Prereleases, UI releases and recovery runs publish only the two exact tags under the hardened workflow.

If `release.yml`'s "Verify package.json version matches input" step fails, it means step 2 was skipped or used the wrong version — fix the PR, then re-run.

If Docker publication fails, the tag and GitHub Release remain but the release run is marked failed. Fix the cause and start a fresh `publish.yml` dispatch on updated main with the existing `vX.Y.Z` tag as input. Verify the two exact tags. Historical workflow revisions retain their original alias behavior. See [Docker recovery](docs/DOCKER_RELEASES.md#alternative-publishing-a-pre-existing-manual-release) for the command and readiness requirements.

---

## Key References

- **Widget UI library work:** read [`docs/plans/widget-consistency-plan.md`](docs/plans/widget-consistency-plan.md) and the [component/widget tracker](docs/plans/widget-component-and-migration-tracker.md). Work only on the owner-selected step and keep both tables current.
- **Full roadmap & task list:** [`docs/Roadmap.md`](docs/Roadmap.md)
- **Architecture:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **Widget/integration specs:** documented per-widget in [`README.md § Widgets`](README.md#widgets) rather than a separate file — add new widgets there

---

## Comparable Projects (for research)

| Project | Strength | Weakness |
|---|---|---|
| [Homepage](https://github.com/benphelps/homepage) | 100+ integrations, YAML-driven | No visual editor, no built-in auth |
| [Homarr](https://github.com/ajnart/homarr) | Drag-and-drop UI, modern | Config not fully YAML-portable |
| [Dashy](https://github.com/Lissy93/dashy) | Highly customizable, widget-rich | Config-heavy, complex setup |
| [Heimdall](https://github.com/linuxserver/Heimdall) | Simple, pretty | Limited, no real widget system |

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
