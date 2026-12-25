import { adminFailure } from "@/auth/adminAccess";
import { cookies } from "next/headers";
import { z } from "zod";
import { isAuthenticationEnabled, SESSION_COOKIE_NAME, verifySessionPassword } from "@/auth";
import { isTrustedMutation } from "@/auth/requestGuard";
import { backupSettings, writeConfigSnapshot, ConfigRevisionMismatchError, getConfigSnapshotForWrite, importSettings } from "@/config/server";
import { backupStatus, checkSchedule } from "@/config/backupScheduler";
import { BackupSchema } from "@/config/schema";
import { configRevision, CONFIG_REVISION_HEADER } from "@/config/revision";
import { UnsupportedYamlUpdateError } from "@/config/reconcileYaml";
import { InvalidBackupError } from "@/config/importSettings";
import { readJsonObject, RequestBodyError, SETTINGS_BODY_BYTES } from "@/lib/requestBody";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const input = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("schedule"), password: z.string(), schedule: z.strictObject({
    enabled: BackupSchema.shape.enabled.removeDefault(),
    directory: BackupSchema.shape.directory.removeDefault(),
    interval_hours: BackupSchema.shape.interval_hours.removeDefault(),
    keep: BackupSchema.shape.keep.removeDefault(),
  }) }),
  z.strictObject({ action: z.enum(["export", "manual"]), password: z.string() }),
  z.strictObject({ action: z.literal("import"), password: z.string(), source: z.string(), confirm: z.literal(true) }),
]);

function error(message: string, status: number) {
  return Response.json({ error: message }, { status, headers });
}
function conflict() {
  return error("Settings changed or are unavailable. Reload settings and try again.", 409);
}

async function authorize(request: Request) {
  if (!isTrustedMutation(request)) return error("Forbidden", 403);
  const initial = getConfigSnapshotForWrite();
  if (initial.state !== "ready" || !initial.config || !initial.source) return conflict();
  if (!isAuthenticationEnabled(initial.config)) return error("Enable authentication to manage backups.", 403);
  const denied = await adminFailure(initial.config);
  if (denied) return error("Administrator access required.", denied);
  if (request.headers.get("if-match") !== configRevision(initial.source)) return conflict();
  return { source: initial.source };
}

export async function GET(request: Request) {
  const initial = await authorize(request);
  if (initial instanceof Response) return initial;
  const { state, config, source } = getConfigSnapshotForWrite();
  if (state !== "ready" || !config || source !== initial.source) return conflict();
  return Response.json(backupStatus(config.backups), { headers });
}

export async function POST(request: Request) {
  const initial = await authorize(request);
  if (initial instanceof Response) return initial;
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return error("Expected JSON", 415);
  }
  try {
    // Allow escaping a YAML string in a bounded JSON envelope.
    const body = input.safeParse(await readJsonObject(request, 2 * SETTINGS_BODY_BYTES + 16_384));
    if (!body.success) return error("Check the selected operation, password and confirmation.", 400);
    const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    const verified = await verifySessionPassword(token, body.data.password);
    if ("error" in verified) return error(verified.error, verified.status);
    if (verified.auth.user.role !== "admin") return error("Administrator access required.", 403);
    const { state, config, source } = getConfigSnapshotForWrite();
    if (state !== "ready" || !config || !isAuthenticationEnabled(config) || !source || source !== initial.source) {
      return conflict();
    }
    if (body.data.action === "schedule") {
      const updated = writeConfigSnapshot({ backups: body.data.schedule }, configRevision(source), source);
      // A failed copy must not turn a committed settings change into a failed save.
      checkSchedule();
      return Response.json({ schedule: updated.config.backups }, {
        headers: { ...headers, [CONFIG_REVISION_HEADER]: configRevision(updated.source) },
      });
    }
    if (body.data.action === "export") {
      return new Response(source, { headers: {
        ...headers,
        "Content-Type": "application/yaml; charset=utf-8",
        "Content-Disposition": 'attachment; filename="settings.yaml"',
      } });
    }
    const filename = body.data.action === "import"
      ? importSettings({ config, source }, body.data.source)
      : backupSettings({ config, source }, "manual");
    return Response.json({ filename }, { headers });
  } catch (cause) {
    if (cause instanceof UnsupportedYamlUpdateError) {
      return Response.json({ error: cause.message, code: cause.code }, { status: 400, headers });
    }
    if (cause instanceof RequestBodyError) return error(cause.message, cause.status);
    if (cause instanceof InvalidBackupError) return error(cause.message, 400);
    if (cause instanceof ConfigRevisionMismatchError) return conflict();
    return error("Could not save the configuration. Check backup storage and file permissions.", 500);
  }
}
