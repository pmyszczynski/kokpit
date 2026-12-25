import { AUTH_JSON_BODY_BYTES, readJsonObject, RequestBodyError } from "@/lib/requestBody";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  generateRecoveryCode,
  hashRecoveryCode,
  verifySessionPassword,
  getAuthSession,
} from "@/auth";
import { replaceRecoveryCode } from "@/auth/users";
import { isTrustedMutation } from "@/auth/requestGuard";

async function getSessionToken() {
  const cookieStore = await cookies();
  return cookieStore.get(SESSION_COOKIE_NAME)?.value;
}

export async function POST(req: Request) {
  if (!isTrustedMutation(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const token = await getSessionToken();
  const original = await getAuthSession(token);
  if (!original) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(req, AUTH_JSON_BODY_BYTES);
  } catch (error) {
    return NextResponse.json({ error: error instanceof RequestBodyError ? error.message : "Invalid JSON" },
      { status: error instanceof RequestBodyError ? error.status : 400 });
  }

  const { password } = body as { password?: unknown };
  const verified = await verifySessionPassword(token, password);
  if (!("auth" in verified)) return NextResponse.json({ error: verified.error }, { status: verified.status });

  const recoveryCode = generateRecoveryCode();
  const recoveryHash = await hashRecoveryCode(recoveryCode);
  const current = await getAuthSession(token);
  if (!current || current.session.id !== verified.auth.session.id ||
      current.user.sessionVersion !== verified.auth.user.sessionVersion) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!replaceRecoveryCode(original.user, original.session.id, recoveryHash)) {
    return NextResponse.json({ error: "Recovery details changed. Refresh your account before trying again." },
      { status: 409 });
  }

  return NextResponse.json({ recoveryCode });
}
