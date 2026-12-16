# Docker Registry Releases

This document explains how Kokpit's Docker images are published to GitHub Container Registry (GHCR) and how to manage releases.

## Overview

Kokpit publishes pre-built Docker images to [GitHub Container Registry](https://github.com/pmyszczynski/kokpit/pkgs/container/kokpit) (GHCR). Users can pull these images instead of building from source, making deployment faster and simpler.

**Registry:** `ghcr.io/pmyszczynski/kokpit`

## Publishing Workflow

The normal release process starts with a Create Release dispatch on `main`. GitHub UI releases use the workflow revision associated with the release tag.

1. **Bump `package.json`/`package-lock.json` on `main` via a merged PR.** `main` requires a PR for every change (GitHub Actions can't open/merge its own PRs in this repo, so this step can't happen inside CI).
2. **Run `release.yml`** (`workflow_dispatch`, input: `version`, e.g. `0.2.6`). It:
   - Runs the full test gate (lint, type-check, unit tests, E2E, auth E2E)
   - Verifies `package.json` on `main` matches the input version (fails otherwise — go back to step 1)
   - Tags `vX.Y.Z` and creates the GitHub Release (`gh release create --generate-notes`)
   - Calls `publish.yml` as a dependent reusable workflow for that tag
3. **`publish.yml` builds and pushes the Docker image:**
   - Checks out the requested release tag, installs its locked dependencies, and runs `npm run type-check` for production and test code before publication
   - Builds the Docker image (using the `runner` stage)
   - Uploads by digest and runs the auth-enabled readiness test against that exact image before assigning tags
   - Creates metadata labels (version, source, docs)
   - Compares each intended tag’s top-level manifest digest with the digest returned by the build

Releases created by `release.yml` are authored by `GITHUB_TOKEN`, and GitHub suppresses the `release: published` event for token-authored releases (loop prevention). Instead of dispatching a detached run, `release.yml` calls `publish.yml` as a reusable workflow and waits for it. A release published through the GitHub UI triggers the workflow revision on the release tag. When that revision includes the readiness gate, it builds the image from the release tag and checks out the probe separately from the repository’s default branch. A manual dispatch uses the probe from its dispatch commit. Tags with older workflows retain their original behavior.

PR/main CI and release validation both use the complete `npm run type-check`
script, including `tsconfig.test.json`. Direct UI-release and manual recovery
publication run that same type-check on the exact release tag; they do not run
the full release test gate. An older tag with invalid test types must be fixed
through a new reviewed release rather than bypassing the publication preflight.
The snapshot-generation workflow remains an artifact generator; its success is
not a replacement for CI or release validation.

## Versioning Strategy

Kokpit uses **semantic versioning**: `MAJOR.MINOR.PATCH`

- `v0.1.0` — Release 0.1.0
- `v0.2.0` — Release 0.2.0
- `v0.2.1` — Patch release
- `v1.0.0-beta.1` — Pre-release

### Pre-releases vs Stable Releases

**Pre-releases** (e.g., `v0.2.0-beta.1`, `v0.2.0-rc.1`):
- Use when features are still being tested
- The release workflow automatically marks versions with a suffix as "Pre-release" on GitHub
- Only produce version-specific tags: `v0.2.0-beta.1` and `0.2.0-beta.1`
- **Do NOT** get the `latest` tag (users avoid pre-releases by default)

**Stable releases** (e.g., `v0.2.0`):
- Thoroughly tested and ready for production
- Mark as regular release (not pre-release)
- For each stable version, a successful first attempt of Create Release from `main` publishes four tags:
  - `v0.2.0` (the GitHub release tag)
  - `0.2.0` (exact version)
  - `0.2` (minor version, tracks latest patch)
  - `latest` (current stable release)

## Image Tags and User Selection

### Pinned to an exact version

```bash
docker run ghcr.io/pmyszczynski/kokpit:0.2.0
```

Recommended for production. You control when to upgrade.

### Track minor version (auto-updates patches)

```bash
docker run ghcr.io/pmyszczynski/kokpit:0.2
```

Automatically gets patches (0.2.1, 0.2.2, etc.) without major/minor version changes.

### Always latest stable

```bash
docker run ghcr.io/pmyszczynski/kokpit:latest
```

Only updated for stable releases. Never gets pre-releases. Good for quick testing.

## How to Create a Release

### Step 1: Bump the version on `main` via a PR

`release.yml` will fail if `package.json` on `main` doesn't already match the version you're about to release, so this has to land first, as a normal reviewed PR (Actions can't merge its own PRs here):

```bash
npm version 0.2.6 --no-git-tag-version
```

Commit `package.json` + `package-lock.json`, push, open a PR into `main`, and merge it.

### Step 2: Run the release workflow

Go to **Actions → Create Release → Run workflow**, select `main`, and enter the version (no `v` prefix, e.g. `0.2.6`). This runs the full test gate first, then — only if it passes — verifies the version, tags `v0.2.6`, creates the GitHub Release, and waits for `publish.yml` to publish and verify the image.

If the "Verify package.json version matches input" step fails, Step 1 was skipped or used the wrong version — fix the PR and re-run.

### Step 3: Verify in GHCR

Once `release.yml` succeeds, GHCR manifest verification has completed as part of that run. As an additional check:
1. Go to [Container Registry](https://github.com/pmyszczynski/kokpit/pkgs/container/kokpit)
2. Compare the intended tags with the build step’s output digest. For each stable version, a successful first Create Release attempt on `main` publishes both exact tags, the minor line and `latest`. A prerelease publishes its two exact tags.
3. Check the tag details for image size and build info

### Alternative: publishing a pre-existing manual release

With this workflow revision, direct GitHub UI publication, manual recovery (including for the current stable version), and workflow reruns publish only the two exact tags. Rebuilding can change the digest of those exact tags. Existing floating aliases keep their previous values and may require a subsequent normal stable release.

For recovery, start a **new** Publish Docker Image dispatch on the updated `main` and enter the historical tag as the input. A GitHub rerun uses the original workflow revision. A `release: published` run can also use workflow code from the released tag. An old revision can still move floating aliases. Use `gh workflow run publish.yml --ref main -f tag=vX.Y.Z` after the updated workflow is on main. If the historical image lacks the required readiness endpoint or fails its checks, the workflow stops before tagging. Keep the existing pinned image or ship a reviewed fix as a new version.

## Workflow Details

**File:** `.github/workflows/publish.yml`

**Trigger:** `release` event (published), `workflow_call` with a `tag` input (used by `release.yml`), or `workflow_dispatch` with a `tag` input (for recovery).

**Steps:**
1. Checkout the requested release tag
2. Set up Node 22, install locked dependencies with `npm ci`, and run `npm run type-check`
3. Setup Docker Buildx (for efficient building)
4. Log in to GHCR (using GitHub's token, no credentials needed)
5. Extract metadata and tags:
   - `type=semver` → the exact version; the minor tag is enabled only for standard stable publication
   - `type=raw` → the exact release tag (for example, `v0.2.0`)
   - `type=raw,value=latest` → standard stable publication only; automatic latest generation is disabled
6. Build the `runner` stage once and push by digest. Run the readiness probe on that image, then assign exactly the tags from the metadata step.
7. Verify the same list of GHCR tags against the build digest with bounded retries, allowing for registry propagation
8. Cache build layers in GitHub Actions cache (faster next build)

**Output tags when Create Release on `main` succeeds on its first attempt for stable version `v0.2.0`:**
```
ghcr.io/pmyszczynski/kokpit:v0.2.0
ghcr.io/pmyszczynski/kokpit:0.2.0
ghcr.io/pmyszczynski/kokpit:0.2
ghcr.io/pmyszczynski/kokpit:latest
```

**Output tags for `v0.2.0-beta.1` (pre-release):**
```
ghcr.io/pmyszczynski/kokpit:v0.2.0-beta.1
ghcr.io/pmyszczynski/kokpit:0.2.0-beta.1
```

## Best Practices

### Before releasing

- ✅ Ensure all tests pass (`npm test`, `npm run test:e2e`)
- ✅ Update `package.json` version
- ✅ Update `CHANGELOG.md` (if you have one)
- ✅ Test the Docker image locally: `docker compose up kokpit --build`
- ✅ Write a clear release description

### Version numbers

- Follow [semver](https://semver.org/): MAJOR.MINOR.PATCH
- Increment MINOR for features
- Increment PATCH for bug fixes
- Use pre-release tags for unreleased versions

### Release notes

Include:
- What's new (features, improvements)
- What's fixed (bug fixes)
- Breaking changes (if any)
- Upgrade instructions (if applicable)

Example:
```
## v0.3.0

### Features
- Add Radarr widget integration
- Support custom CSS injection

### Fixes
- Fix tile grid responsive layout on mobile
- Fix database connection timeout on startup

### Breaking Changes
None

### Upgrade
```bash
docker pull ghcr.io/pmyszczynski/kokpit:0.3.0
docker compose up kokpit  # Update docker-compose.yml to pull instead of build
```
```

## Troubleshooting

### Release or Docker publish workflow failed

**Check:**
1. Go to [Actions tab](https://github.com/pmyszczynski/kokpit/actions)
2. Open the failed "Create Release" run or "Publish Docker Image" run
3. Read the failed job's logs, including `Verify published image tags`

**Common causes:**
- Release was marked as pre-release (check via Edit Release)
- Tag doesn't follow semver (use `v0.2.0` not `0.2.0` or `release-0.2.0`)
- GitHub token issue (shouldn't happen with standard setup)
- GHCR propagation did not complete before the bounded verification retry limit

The tag and GitHub Release are intentionally preserved after a publish failure,
but the release is incomplete. Correct the cause, run **Actions → Publish Docker
Image → Run workflow** with the existing release tag (for example, `v0.2.6`) from the updated main branch. Confirm both exact tags in GHCR. This restores pinned pulls; check the floating aliases separately.

### Image not appearing in GHCR

1. Check whether the release or publish workflow failed (a successful release run
   has already verified the manifests)
2. Check if the GitHub Release was published (not a draft)
3. Correct the reported cause and manually run `publish.yml` for the existing
   release tag, as described above

### Want to test the workflow without a public release

The **Release image readiness** check builds a local image on pull requests. For `opened`, `synchronize`, and `reopened` events generated with the repository’s `GITHUB_TOKEN`, a user with write access must approve the run. [GitHub token event rules](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs)

To run the same check in a checkout with Docker available:

```bash
(
  set -eu
  temp=$(mktemp -d)
  trap 'rm -rf "$temp"' EXIT
  docker build --target runner --iidfile "$temp/image.id" .
  .github/scripts/check-image-readiness.sh "$(cat "$temp/image.id")" "$(node -p "require('./package.json').version")"
)
```

## Local Development

Building the image locally still works unchanged:

```bash
# Development (hot reload)
docker compose up kokpit-dev

# Production (from source)
docker compose up kokpit --build

# Just build the runner image
docker build -t kokpit-local --target runner .
docker run -p 3000:3000 -v ./data:/data kokpit-local
```

This doesn't affect GHCR publishing and is useful for testing changes before release.

## References

- [GitHub Releases Documentation](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
- [OCI Image Spec](https://github.com/opencontainers/image-spec)
- [Semantic Versioning](https://semver.org/)
- [Docker Build Action](https://github.com/docker/build-push-action)
