import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "./passwords";
import { z } from "zod";
import { getDb } from "./db";
import { listSessions, type AuthSession } from "./sessionStore";
import { generateRecoveryCode, hashRecoveryCode } from "./recovery";
import type { Role, User } from "./users";

const role = z.enum(["admin", "viewer"]);
export const memberAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("invite"), username: z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/), role }),
  z.strictObject({ action: z.literal("cancel"), id: z.uuid() }),
  z.strictObject({ action: z.literal("role"), id: z.uuid(), role }),
  z.strictObject({ action: z.literal("revoke"), id: z.uuid(), sessionId: z.uuid().optional() }),
  z.strictObject({ action: z.enum(["block","unblock","delete"]), id: z.uuid() }),
]);
type AdminSession = { user: User; session: AuthSession };
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export class MemberError extends Error {}

function assertAdmin({ user, session }: AdminSession) {
  const valid = getDb().prepare(`SELECT 1 FROM users u JOIN sessions s ON s.user_id = u.id
    WHERE u.id = ? AND s.id = ? AND u.session_version = ? AND u.blocked = 0 AND u.role = 'admin'
    AND (s.idle_timeout_hours = 0 OR s.last_seen_at + s.idle_timeout_hours * 3600000 > ?)`)
    .get(user.id, session.id, user.sessionVersion, Date.now());
  if (!valid) throw new MemberError("Administrator session expired.");
}

export function members(actor: AdminSession) {
  const db = getDb();
  return db.transaction(() => {
    assertAdmin(actor);
    const users = db.prepare("SELECT id, username, role, blocked FROM users ORDER BY username COLLATE NOCASE")
      .all() as {id:string; username:string; role:Role; blocked:number}[];
    const invitations = db.prepare("SELECT id, username, role, expires_at AS expires FROM invitations WHERE expires_at > ? ORDER BY expires_at")
      .all(Date.now());
    return { invitations, users: users.map(user => ({
      ...user, blocked: Boolean(user.blocked), self: user.id === actor.user.id,
      sessions: listSessions(user.id).map(({id,device,lastSeenAt}) => ({id, device, lastSeenAt})),
    })) };
  }).immediate();
}

export function manage(actor: AdminSession, input: z.infer<typeof memberAction>) {
  const db = getDb();
  return db.transaction(() => {
    assertAdmin(actor);
    const now = Date.now();
    db.prepare("DELETE FROM invitations WHERE expires_at <= ?").run(now);
    if (input.action === "invite") {
      const exists = db.prepare(`SELECT 1 FROM users WHERE username = ? COLLATE NOCASE
        UNION SELECT 1 FROM invitations WHERE username = ?`).get(input.username,input.username);
      if (exists) throw new MemberError("This username is already in use or invited.");
      const token = randomBytes(32).toString("base64url");
      const expires = now + 86400000;
      db.prepare("INSERT INTO invitations (id,token_hash,username,role,issuer,expires_at) VALUES (?,?,?,?,?,?)")
        .run(randomUUID(), digest(token), input.username, input.role, actor.user.id, expires);
      return { token, expires };
    }
    const { id } = input;
    if (input.action === "cancel") {
      db.prepare("DELETE FROM invitations WHERE id=?").run(id);
      return {};
    }
    // A live admin must always remain. The writer lock serializes changes
    // even when two administrators attempt to disable one another.
    if (id === actor.user.id) throw new MemberError("Use your own account settings for this device.");
    if (!db.prepare("SELECT 1 FROM users WHERE id=?").get(id)) throw new MemberError("User no longer exists.");
    if (input.action === "revoke" && input.sessionId) {
      db.prepare("DELETE FROM sessions WHERE user_id=? AND id=?").run(id,input.sessionId);
      return {};
    }
    db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);
    db.prepare("DELETE FROM totp_challenges WHERE user_id=?").run(id);
    if (input.action !== "revoke") db.prepare("DELETE FROM invitations WHERE issuer=?").run(id);
    if (input.action === "delete") db.prepare("DELETE FROM users WHERE id=?").run(id);
    else if (input.action === "role") db.prepare("UPDATE users SET role=?,session_version=session_version+1 WHERE id=?").run(input.role,id);
    else if (input.action === "revoke") db.prepare("UPDATE users SET session_version=session_version+1 WHERE id=?").run(id);
    else db.prepare("UPDATE users SET blocked=?,session_version=session_version+1 WHERE id=?").run(Number(input.action === "block"), id);
    return {};
  }).immediate();
}

function invitation(token: string) {
  return getDb().prepare(`SELECT i.id, i.username, i.role FROM invitations i JOIN users u ON u.id = i.issuer
    WHERE i.token_hash=? AND i.expires_at>? AND u.role='admin' AND u.blocked=0`)
    .get(digest(token), Date.now()) as {id:string;username:string;role:Role} | undefined;
}

export async function acceptInvitation(token: string, password: string, stillEnabled: () => boolean) {
  if (!invitation(token)) return null;
  const recoveryCode = generateRecoveryCode();
  const passwordHash = await hashPassword(password);
  const recoveryHash = await hashRecoveryCode(recoveryCode);
  const db = getDb();
  return db.transaction(() => {
    const pending = invitation(token);
    if (!pending || !stillEnabled()) return null;
    db.prepare("DELETE FROM invitations WHERE id=?").run(pending.id);
    db.prepare("INSERT INTO users (id,username,role,password_hash,created_at,recovery_code_hash) VALUES (?,?,?,?,?,?)")
      .run(randomUUID(), pending.username, pending.role, passwordHash, Date.now(), recoveryHash);
    return { username: pending.username, recoveryCode };
  }).immediate();
}
