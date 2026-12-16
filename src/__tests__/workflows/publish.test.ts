import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

const releaseTag = "${{ github.event.release.tag_name || inputs.tag }}";

type Workflow = {
  on: Record<string, unknown>;
  jobs: Record<string, Record<string, unknown>>;
};

type WorkflowStep = {
  name?: string;
  uses?: string;
  id?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
  run?: string;
};

function readWorkflow(path: string): Workflow {
  return parseDocument(readFileSync(resolve(process.cwd(), path), "utf8")).toJS() as Workflow;
}

function publishSteps(workflow: Workflow): WorkflowStep[] {
  return workflow.jobs["build-and-push"].steps as WorkflowStep[];
}

function findStep(steps: WorkflowStep[], name: string): WorkflowStep {
  const step = steps.find((candidate) => candidate.name === name);

  if (!step) {
    throw new Error(`Missing workflow step: ${name}`);
  }

  return step;
}

function findMetadataStep(steps: WorkflowStep[]): WorkflowStep {
  const step = steps.find(
    (candidate) => candidate.uses === "docker/metadata-action@v6",
  );

  if (!step) {
    throw new Error("Missing Docker metadata step");
  }

  return step;
}

describe("Docker publish workflow", () => {
  it("derives version tags from the release tag for manual dispatches", () => {
    const publishWorkflow = readWorkflow(".github/workflows/publish.yml");
    const metadataStep = findMetadataStep(publishSteps(publishWorkflow));
    const tags = metadataStep.with?.tags;

    expect(tags).toContain(`type=semver,pattern={{version}},value=${releaseTag}`);
    const gate = "${{ steps.release_info.outputs.promote == 'true' }}";
    expect(metadataStep.with?.flavor).toBe("latest=false");
    expect(tags?.trim().split("\n")).toHaveLength(4);
    expect(tags).toContain(`type=semver,pattern={{major}}.{{minor}},value=${releaseTag},enable=${gate}`);
    expect(tags).toContain(`type=raw,value=latest,enable=${gate}`);
    expect(tags).toContain(`type=raw,value=${releaseTag}`);
  });

  it("verifies every expected image tag after publishing", () => {
    const publishWorkflow = readWorkflow(".github/workflows/publish.yml");
    const steps = publishSteps(publishWorkflow);
    const checkoutStep = findStep(steps, "Checkout code");
    const verificationStep = findStep(steps, "Verify published image tags");
    const workflowCall = publishWorkflow.on.workflow_call as {
      inputs?: Record<string, { required?: boolean; type?: string }>;
    };

    expect(workflowCall.inputs?.tag).toMatchObject({ required: true, type: "string" });
    expect(checkoutStep.with?.ref).toBe(releaseTag);
    const tagCheck = findStep(steps, "Check expected image tags");
    const build = findStep(steps, "Build release image by digest");
    const releaseInfo = findStep(steps, "Resolve release info");
    const checkoutProbe = findStep(steps, "Check out the readiness test");
    expect(releaseInfo.id).toBe("release_info");
    expect(steps.indexOf(releaseInfo)).toBeLessThan(steps.indexOf(checkoutProbe));
    expect(releaseInfo.env?.DEFAULT_BRANCH).toBe("${{ github.event.repository.default_branch }}");
    expect(checkoutProbe.with).toMatchObject({
      ref: "${{ steps.release_info.outputs.probe_ref }}",
      path: ".github/publish-tools",
      "sparse-checkout": ".github/scripts",
      "persist-credentials": false,
    });
    const probe = findStep(steps, "Test release image readiness");
    expect(steps.indexOf(checkoutProbe)).toBeLessThan(steps.indexOf(probe));
    expect(probe.run).toContain(".github/publish-tools/.github/scripts/check-image-readiness.sh");
    const publish = findStep(steps, "Publish tags for the tested digest");
    expect(build.with?.outputs).toContain("push-by-digest=true");
    expect(build.with?.tags).toBeUndefined();
    expect(steps.indexOf(tagCheck)).toBeLessThan(steps.indexOf(build));
    expect(tagCheck.env?.TAGS).toBe(publish.env?.TAGS);
    expect(tagCheck).not.toHaveProperty("continue-on-error");
    expect(steps.indexOf(build)).toBeLessThan(steps.indexOf(probe));
    expect(steps.indexOf(probe)).toBeLessThan(steps.indexOf(publish));
    expect(steps.indexOf(publish)).toBeLessThan(steps.indexOf(verificationStep));
    for (const step of [probe, publish, verificationStep]) {
      expect(step).not.toHaveProperty("continue-on-error");
      expect(step).not.toHaveProperty("if");
      expect(step.env?.DIGEST).toBe("${{ steps.build.outputs.digest }}");
    }
    expect(publish.env?.TAGS).toBe("${{ steps.meta.outputs.tags }}");
    expect(verificationStep.env?.TAGS).toBe(publish.env?.TAGS);
    expect(verificationStep.run).toContain("for attempt in 1 2 3 4 5 6");
  });
});

describe("Create Release workflow", () => {
  it("waits for Docker publication to complete", () => {
    const releaseWorkflow = readWorkflow(".github/workflows/release.yml");
    const publishJob = releaseWorkflow.jobs.publish;

    expect(publishJob.needs).toBe("release");
    expect(publishJob.uses).toBe("./.github/workflows/publish.yml");
    expect((publishJob.with as Record<string, string>).tag).toBe("v${{ inputs.version }}");
    expect(JSON.stringify(releaseWorkflow)).not.toContain("gh workflow run publish.yml");
  });

  it("marks suffixed versions as GitHub prereleases", () => {
    const releaseWorkflow = readWorkflow(".github/workflows/release.yml");
    const releaseSteps = releaseWorkflow.jobs.release.steps as WorkflowStep[];
    const tagAndReleaseStep = findStep(releaseSteps, "Tag and release");

    expect(tagAndReleaseStep.run).toContain('if [[ "$VERSION" == *-* ]]; then');
    expect(tagAndReleaseStep.run).toContain("RELEASE_FLAGS+=(--prerelease)");
    expect(tagAndReleaseStep.run).toContain('"${RELEASE_FLAGS[@]}"');
  });
});

describe("offline publication fixtures", () => {
  const steps = publishSteps(readWorkflow(".github/workflows/publish.yml"));
  const policy = findStep(steps, "Resolve release info").run!;
  const verify = findStep(steps, "Verify published image tags").run!;
  const repo = "owner/kokpit";

  it.each([
    ["stable", "release", "main", "workflow_dispatch", "1", "v0.35.3", false, true],
    ["prerelease", "release", "main", "workflow_dispatch", "1", "v0.36.0-beta.1", true, false],
    ["GitHub prerelease flag", "release", "main", "workflow_dispatch", "1", "v0.36.0", true, false],
    ["historical recovery", "publish", "main", "workflow_dispatch", "1", "v0.30.0", false, false],
    ["current recovery", "publish", "main", "workflow_dispatch", "1", "v0.35.3", false, false],
    ["UI release", "publish", "main", "release", "1", "v0.30.0", false, false],
    ["release rerun", "release", "main", "workflow_dispatch", "2", "v0.30.0", false, false],
    ["other branch", "release", "other", "workflow_dispatch", "1", "v0.30.0", false, false],
  ] as const)("%s", (_, workflow, branch, event, attempt, tag, prerelease, promote) => {
    const runPolicy = `GITHUB_OUTPUT=$(mktemp)
      trap 'rm -f "$GITHUB_OUTPUT"' EXIT
      gh() { echo "$PRERELEASE"; }
      ${policy}
      cat "$GITHUB_OUTPUT"`;
    const result = spawnSync("bash", ["-ec", runPolicy], {
      encoding: "utf8", env: {
        NODE_ENV: "test", TAG: tag, PRERELEASE: String(prerelease), GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: event,
        DEFAULT_BRANCH: "trunk", GITHUB_SHA: "a".repeat(40),
        GITHUB_RUN_ATTEMPT: attempt, GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/${workflow}.yml@refs/heads/${branch}`,
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      `promote=${promote}`,
      `probe_ref=${event === "release" ? "refs/heads/trunk" : "a".repeat(40)}`,
    ]);
  });

  it.each(["latest", "0.35", "v0.35"])("rejects a floating name as the release tag: %s", tag => {
    const result = spawnSync("bash", ["-ec", 'gh() { exit 99; }\n' + policy], {
      env: { NODE_ENV: "test", TAG: tag }, encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Expected a versioned release tag");
  });

  it.each([
    ["1.2.3-01", 1], ["1.2.3-beta.01", 1], ["1.2.3-0.001.rc", 1],
    ["1.2.3-beta.0", 0], ["1.2.3-beta.10", 0], ["1.2.3-01a", 0], ["1.2.3", 0],
  ] as const)("checks %s at both release entry points", (version, status) => {
    const releaseSteps = readWorkflow(".github/workflows/release.yml").jobs.test.steps as WorkflowStep[];
    const validate = findStep(releaseSteps, "Validate version format").run!;
    const env: NodeJS.ProcessEnv = { NODE_ENV: "test", VERSION: version, TAG: `v${version}`, GITHUB_OUTPUT: "/dev/null" };
    for (const script of [validate, "gh() { echo false; }\n" + policy]) {
      const result = spawnSync("bash", ["-ec", script], { env, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(status);
    }
  });

  it.each([
    [false, ["v1.2.3", "1.2.3"], 0],
    [true, ["latest", "1.2.3", "1.2", "v1.2.3"], 0],
    [false, ["v1.2.3"], 1],
    [false, ["1.2.3", "1.2.3"], 1],
    [false, ["v1.2.3", "1.2.3", "latest"], 1],
    [true, ["v1.2.3", "1.2.3", "latest"], 1],
  ] as const)("checks the metadata output before build: promote=%s, tags=%j", (promote, tags, status) => {
    const script = findStep(steps, "Check expected image tags").run!;
    const result = spawnSync("bash", ["-ec", script], { encoding: "utf8", env: {
      NODE_ENV: "test", IMAGE: "fixture", TAG: "v1.2.3", PROMOTE: String(promote), TAGS: tags.map(t => `fixture:${t}`).join("\n"),
    } });
    expect(result.status, result.stderr).toBe(status);
  });

  function inspect(mode: string) {
    // Stub only the registry and delay. Run the workflow's actual shell and hash real fixture bytes.
    const stub = `
      sleep() { :; }
      docker() {
        [[ "$1 $2 $3 $4" == "buildx imagetools inspect --raw" ]] || exit 2
        echo "$5" >&2
        case "$MODE:$attempt" in
          absent:*|delayed:1) return 1 ;;
          stale:*|delayed:2) printf old ;;
          *) printf manifest ;;
        esac
      }
    `;
    return spawnSync("bash", ["-ec", stub + verify], { encoding: "utf8", env: {
      NODE_ENV: "test", TAGS: "fixture:v0.35.3\nfixture:0.35.3", MODE: mode,
      DIGEST: "sha256:" + createHash("sha256").update("manifest").digest("hex"),
    } });
  }

  it("allows an absent then stale tag to converge to the pushed digest", () => {
    const result = inspect("delayed");
    expect(result.status).toBe(0);
    expect(result.stdout.match(/Waiting for/g)).toHaveLength(4);
  });

  it.each(["absent", "stale"])("fails after six %s replies", mode => {
    const result = inspect(mode);
    expect(result.status).toBe(1);
    expect(result.stderr.trim().split("\n")).toHaveLength(6);
  });
});

describe("PR image readiness", () => {
  it("runs the image check for all changed paths with read-only access", () => {
    const workflow = readWorkflow(".github/workflows/image-readiness.yml");
    expect(workflow.on).toEqual({
      pull_request: { types: ["opened", "synchronize", "reopened", "ready_for_review"] },
    });
    expect(workflow).toHaveProperty("permissions", { contents: "read" });
    expect(workflow.jobs.readiness).not.toHaveProperty("if");
  });
});
