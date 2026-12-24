import { cookies } from "next/headers";
import { z } from "zod";
import { isAuthenticationEnabled, isRequestAuthenticated, SESSION_COOKIE_NAME, verifySessionPassword } from "@/auth";
import { isTrustedMutation } from "@/auth/requestGuard";
import { backupSettings, ConfigRevisionMismatchError, getConfigSnapshotForWrite, importSettings } from "@/config/server";
import { configRevision } from "@/config/revision";
import { InvalidBackupError } from "@/config/importSettings";
import { readJsonObject, RequestBodyError, SETTINGS_BODY_BYTES } from "@/lib/requestBody";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const input = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["export", "manual"]), password: z.string() }),
  z.strictObject({ action: z.literal("import"), password: z.string(), source: z.string(), confirm: z.literal(true) }),
]);

function error(message: string, status: number) {
  return Response.json({ error: message }, { status, headers });
}
function conflict() {
  return error("Settings changed or are unavailable. Reload settings and try again.", 409);
}

export async function POST(request: Request) {
  if (!isTrustedMutation(request)) return error("Forbidden", 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return error("Expected JSON", 415);
  }
  const initial = getConfigSnapshotForWrite();
  if (initial.state !== "ready" || !initial.config || !initial.source) return conflict();
  if (!isAuthenticationEnabled(initial.config)) return error("Enable authentication to manage backups.", 403);
  if (!await isRequestAuthenticated(initial.config)) return error("Sign in to manage backups.", 401);
  if (request.headers.get("if-match") !== configRevision(initial.source)) return conflict();
  try {
    // Allow escaping a YAML string in a bounded JSON envelope.
    const body = input.safeParse(await readJsonObject(request, 2 * SETTINGS_BODY_BYTES + 16_384));
    if (!body.success) return error("Check the selected operation, password and confirmation.", 400);
    const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    const verified = await verifySessionPassword(token, body.data.password);
    if ("error" in verified) return error(verified.error, verified.status);
    const { state, config, source } = getConfigSnapshotForWrite();
    if (state !== "ready" || !config || !isAuthenticationEnabled(config) || !source || source !== initial.source) {
      return conflict();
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
    if (cause instanceof RequestBodyError) return error(cause.message, cause.status);
    if (cause instanceof InvalidBackupError) return error(cause.message, 400);
    if (cause instanceof ConfigRevisionMismatchError) return conflict();
    return error("Could not save the configuration. Check backup storage and file permissions.", 500);
  }
}
