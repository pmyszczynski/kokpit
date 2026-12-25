import { AUTH_JSON_BODY_BYTES, readJsonObject, RequestBodyError } from "@/lib/requestBody";
import { NextResponse } from "next/server";
import { passwordExceedsBcryptLimit } from "@/auth/passwords";
import { NEW_PASSWORD_BYTE_LIMIT_MESSAGE } from "@/auth/passwordPolicy";
import { isTrustedMutation } from "@/auth/requestGuard";
import {
  countUsers,
  createUser,
  hashPassword,
  generateRecoveryCode,
  hashRecoveryCode,
  setRecoveryCodeHash,
} from "@/auth";

export async function GET(_req: Request) {
  return NextResponse.json({ setupRequired: countUsers() === 0 });
}

export async function POST(req: Request) {
  if (!isTrustedMutation(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const contentType = req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
  }

  if (countUsers() > 0) {
    return NextResponse.json(
      { error: "Setup already complete" },
      { status: 409 }
    );
  }

  let body: { username?: unknown; password?: unknown };
  try {
    body = await readJsonObject(req, AUTH_JSON_BODY_BYTES);
  } catch (error) {
    return NextResponse.json({ error: error instanceof RequestBodyError ? error.message : "Invalid JSON" },
      { status: error instanceof RequestBodyError ? error.status : 400 });
  }

  const { username, password } = body;
  if (typeof username !== "string" || typeof password !== "string") {
    return NextResponse.json(
      { error: "username and password must be strings" },
      { status: 400 }
    );
  }
  if (!username || !password) {
    return NextResponse.json(
      { error: "username and password are required" },
      { status: 400 }
    );
  }
  if (password.length < 8) {
    return NextResponse.json(
      { error: "password must be at least 8 characters" },
      { status: 400 }
    );
  }
  if (passwordExceedsBcryptLimit(password)) {
    return NextResponse.json(
      { error: NEW_PASSWORD_BYTE_LIMIT_MESSAGE, code: "password_too_long" },
      { status: 400 }
    );
  }

  const passwordHash = await hashPassword(password);
  const recoveryCode = generateRecoveryCode();
  const recoveryHash = await hashRecoveryCode(recoveryCode);
  let user;
  try {
    // Re-check right before the insert: hashPassword awaits, so a concurrent
    // request could have raced past the check above and created a user with
    // a different username in the meantime.
    if (countUsers() > 0) {
      return NextResponse.json(
        { error: "Setup already complete" },
        { status: 409 }
      );
    }
    user = await createUser(username, passwordHash, true);
  } catch {
    // Username conflict (e.g. from concurrent setup requests)
    return NextResponse.json(
      { error: "Setup already complete" },
      { status: 409 }
    );
  }

  setRecoveryCodeHash(user.id, recoveryHash);

  return NextResponse.json(
    { id: user.id, username: user.username, recoveryCode },
    { status: 201 }
  );
}
