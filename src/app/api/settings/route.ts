import { adminFailure } from "@/auth/adminAccess";
import { SETTINGS_BODY_BYTES, readJsonObject, RequestBodyError } from "@/lib/requestBody";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { cookies } from "next/headers";
import { isAuthenticationEnabled, SESSION_COOKIE_NAME } from "@/auth";
import { isTrustedMutation } from "@/auth/requestGuard";
import { verifySessionPassword } from "@/auth/reauthenticate";
import {
  ConfigRevisionMismatchError,
  ConfigUnavailableError,
  getConfigSnapshot,
  getPublishedConfigSnapshot,
  getConfigSnapshotForWrite,
  writeConfigSnapshot,
} from "@/config/server";
import {
  BackgroundSchema,
  BookmarkGroupsSchema,
  GroupsSchema,
  PagesSchema,
  ServiceSchema,
  ServiceTileSchema,
  KokpitConfigSchema,
  type KokpitConfig,
} from "@/config/schema";
import { CONFIG_REVISION_HEADER, configRevision } from "@/config/revision";
import { pruneOrphanedUploads } from "@/lib/uploadGc";
import { UnsupportedYamlUpdateError } from "@/config/reconcileYaml";
import {
  toClientSafeSettings,
  resolveServiceIntegrationSecrets,
  resolveServiceTileWidgetConfigs,
  assertRetainedWidgetCredentialScopes,
  WidgetSecretResolutionError,
} from "@/widgets/configSecrets";

const PatchBodySchema = z.object({
  appearance: z
    .object({
      theme: z.enum(["dark", "light", "oled", "high-contrast"]),
      custom_css: z.string().optional(),
      card_blur: z.number().min(0).max(40).optional(),
      background: BackgroundSchema.optional(),
    })
    .optional(),
  layout: z
    .object({
      ungrouped: z.enum(["first", "last"]).optional(),
    })
    .optional(),
  auth: z
    .object({
      enabled: z.boolean(),
      session_idle_timeout_hours: z.number().int().min(0).max(8760),
    })
    .optional(),
  auth_password: z.string().optional(),
  services: z.array(ServiceSchema).optional(),
  service_tiles: z.array(ServiceTileSchema).optional(),
  pages: PagesSchema.optional(),
  groups: GroupsSchema.optional(),
  bookmarks: BookmarkGroupsSchema.optional(),
});

let pendingSettingsWrite: Promise<void> = Promise.resolve();

async function serializeSettingsWrite<T>(work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const previous = pendingSettingsWrite;
  pendingSettingsWrite = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    return await work();
  } finally {
    release();
  }
}

export async function GET() {
  const snapshot = getConfigSnapshot();
  const readDenied = await adminFailure(snapshot.state === "dirty" ? undefined : snapshot.config ?? undefined);
  if (readDenied) {
    return NextResponse.json({ error: readDenied === 403 ? "Administrator access required" : "Unauthorized" }, { status: readDenied });
  }
  if (snapshot.state === "dirty" || !snapshot.config || !snapshot.source) {
    return NextResponse.json(
      { error: "settings.yaml is being updated; retry once the change is complete", code: "config_unavailable" },
      { status: 409 }
    );
  }
  const config = snapshot.config;
  // The revision is derived from the real config while the browser receives
  // opaque references for registry-declared password fields.
  return NextResponse.json(toClientSafeSettings(config), {
    headers: { [CONFIG_REVISION_HEADER]: configRevision(snapshot.source) },
  });
}

export async function PATCH(request: NextRequest) {
  // A slow/large body must not be parsed by an unauthorized caller or hold the
  // write queue. This read cannot initialize/migrate YAML. The queue below
  // still authorizes a fresh exact source after the awaited body read.
  const preliminary = getPublishedConfigSnapshot();
  if (preliminary.state === "cold") {
    return NextResponse.json(
      { error: "settings.yaml is being updated; reload before saving.", code: "config_unavailable" },
      { status: 409 }
    );
  }
  const preflightDenied = await adminFailure(preliminary.state === "dirty" ? undefined : preliminary.config ?? undefined);
  if (preflightDenied) {
    return NextResponse.json({ error: preflightDenied === 403 ? "Administrator access required" : "Unauthorized" }, { status: preflightDenied });
  }
  if (preliminary.state === "dirty" || !preliminary.config || !preliminary.source) {
    return NextResponse.json(
      { error: "settings.yaml is being updated; reload before saving.", code: "config_unavailable" },
      { status: 409 }
    );
  }
  let body: unknown;
  try {
    body = await readJsonObject(request, SETTINGS_BODY_BYTES);
  } catch (error) {
    return NextResponse.json({ error: error instanceof RequestBodyError ? error.message : "Invalid JSON" },
      { status: error instanceof RequestBodyError ? error.status : 400 });
  }

  const result = PatchBodySchema.safeParse(body);
  if (!result.success) {
    return NextResponse.json({ error: result.error.message }, { status: 400 });
  }

  const updates: Partial<KokpitConfig> = {};
  if (result.data.appearance !== undefined)
    updates.appearance = result.data.appearance;
  if (result.data.layout !== undefined) updates.layout = result.data.layout;
  if (result.data.auth !== undefined) updates.auth = result.data.auth;
  if (result.data.services !== undefined)
    updates.services = result.data.services;
  if (result.data.service_tiles !== undefined)
    updates.service_tiles = result.data.service_tiles;
  if (result.data.pages) updates.pages = result.data.pages;
  if (result.data.groups !== undefined) updates.groups = result.data.groups;
  if (result.data.bookmarks !== undefined)
    updates.bookmarks = result.data.bookmarks;

  const ifMatch = request.headers.get("If-Match");
  return serializeSettingsWrite(async () => {
    // The write queue obtains one exact, already-stable source. Authorization
    // and CAS below intentionally use this same snapshot; an external edit is
    // never promoted to writable by a PATCH request.
    const snapshot = getConfigSnapshotForWrite();
    if (snapshot.state === "dirty" || !snapshot.config || !snapshot.source) {
      return NextResponse.json(
        { error: "settings.yaml is being updated; reload before saving.", code: "config_unavailable" },
        { status: 409 }
      );
    }
    const current = snapshot.config;
    const writeDenied = await adminFailure(current);
    if (writeDenied) {
      return NextResponse.json({ error: writeDenied === 403 ? "Administrator access required" : "Unauthorized" }, { status: writeDenied });
    }
    if (result.data.auth !== undefined) {
      if (!isTrustedMutation(request)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      if (isAuthenticationEnabled(current)) {
        const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
        const proof = await verifySessionPassword(token, result.data.auth_password);
        if ("error" in proof) {
          return NextResponse.json({ error: proof.error }, { status: proof.status });
        }
        if (proof.auth.user.role !== "admin") {
          return NextResponse.json({ error: "Administrator access required" }, { status: 403 });
        }
      }
    }
    if (snapshot.state === "migration-required") {
      return NextResponse.json(
        { error: "settings.yaml requires migration before it can be edited.", code: "migration_required" },
        { status: 409 }
      );
    }
    const currentRevision = configRevision(snapshot.source);
    if (ifMatch !== null && ifMatch !== currentRevision) {
      return NextResponse.json(
        { error: "settings.yaml changed since you started editing; reload before saving.", code: "revision_mismatch" },
        { status: 409, headers: { [CONFIG_REVISION_HEADER]: currentRevision } }
      );
    }
    try {
      if (result.data.services !== undefined) {
        updates.services = resolveServiceIntegrationSecrets(result.data.services, current.services);
      }
      if (result.data.service_tiles !== undefined) {
        updates.service_tiles = resolveServiceTileWidgetConfigs(result.data.service_tiles, current.service_tiles);
      }
      if (result.data.services !== undefined || result.data.service_tiles !== undefined) {
        assertRetainedWidgetCredentialScopes(current, {
          services: updates.services ?? current.services,
          service_tiles: updates.service_tiles ?? current.service_tiles,
        }, result.data);
      }
    } catch (error) {
      if (error instanceof WidgetSecretResolutionError) {
        return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
      }
      return NextResponse.json({ error: "Failed to save settings" }, { status: 500 });
    }
    const candidate = KokpitConfigSchema.safeParse({ ...current, ...updates });
    if (!candidate.success) {
      return NextResponse.json({
        error: candidate.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(", "),
        code: "config_invalid",
      }, { status: 400 });
    }
    try {
      const updated = writeConfigSnapshot(
        updates as Parameters<typeof writeConfigSnapshot>[0],
        currentRevision,
        snapshot.source
      );
      await pruneOrphanedUploads(updated.config);
      return NextResponse.json(toClientSafeSettings(updated.config), {
        headers: { [CONFIG_REVISION_HEADER]: configRevision(updated.source) },
      });
    } catch (error) {
      if (error instanceof UnsupportedYamlUpdateError) {
        return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
      }
      if (error instanceof ConfigUnavailableError) {
        return NextResponse.json(
          { error: "settings.yaml is being updated; reload before saving.", code: "config_unavailable" },
          { status: 409 }
        );
      }
      if (error instanceof ConfigRevisionMismatchError) {
        return NextResponse.json(
          { error: "settings.yaml changed since you started editing; reload before saving.", code: "revision_mismatch" },
          {
            status: 409,
            headers: error.currentRevision
              ? { [CONFIG_REVISION_HEADER]: error.currentRevision }
              : undefined,
          }
        );
      }
      return NextResponse.json({ error: "Failed to save settings" }, { status: 500 });
    }
  });
}
