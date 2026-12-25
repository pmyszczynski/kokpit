import { cookies } from "next/headers";
import { getConfigSnapshot } from "@/config/server";
import { getAuthSession, SESSION_COOKIE_NAME } from "./session";
import { isAuthenticationEnabled } from "./policy";
import { isTrustedMutation } from "./requestGuard";
import { readJsonObject, RequestBodyError, AUTH_JSON_BODY_BYTES } from "@/lib/requestBody";

export function reply(payload: object, status = 200) {
  return Response.json(payload, {status, headers:{"Cache-Control":"private, no-store"}});
}

export function enabled() {
  const current = getConfigSnapshot();
  return (current.state === "ready" || current.state === "migration-required") && current.config && isAuthenticationEnabled(current.config) ? current.config : null;
}

export async function account(admin = false) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  const auth = await getAuthSession(token);
  if (!auth) return reply({error:"Sign in again."},401);
  const config = enabled();
  if (!config || (admin && auth.user.role !== "admin")) return reply({error:"Access denied."},403);
  return { auth, token, config };
}

export async function body(request: Request, limit = AUTH_JSON_BODY_BYTES) {
  if (!isTrustedMutation(request)) return reply({error:"Forbidden"},403);
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return reply({error:"Expected JSON."},415);
  try { return await readJsonObject(request,limit); }
  catch (error) { return reply({error:"Invalid request."}, error instanceof RequestBodyError ? error.status : 400); }
}
