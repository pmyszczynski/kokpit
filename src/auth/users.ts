import { getDb } from "./db";

export type Role = "admin" | "viewer";
export type User = {
  role: Role;
  blocked: boolean;
  id: string;
  username: string;
  passwordHash: string;
  totpSecret: string | null;
  recoveryCodeHash: string | null;
  sessionVersion: number;
  createdAt: Date;
};

type UserRow = {
  role: Role;
  blocked: number;
  id: string;
  username: string;
  password_hash: string;
  totp_secret: string | null;
  recovery_code_hash: string | null;
  session_version: number;
  created_at: number;
};

function rowToUser(row: UserRow): User {
  return {
    id: row.id,
    role: row.role, blocked: row.blocked !== 0,
    username: row.username,
    passwordHash: row.password_hash,
    totpSecret: row.totp_secret,
    recoveryCodeHash: row.recovery_code_hash,
    sessionVersion: row.session_version,
    createdAt: new Date(row.created_at),
  };
}

export async function createUser(
  username: string,
  passwordHash: string,
  initialSetup = false
): Promise<User> {
  const db = getDb();
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const inserted = db.prepare(`
    INSERT INTO users (id, username, password_hash, totp_secret, created_at, role)
    SELECT ?, ?, ?, NULL, ?, 'admin' WHERE ? = 0 OR NOT EXISTS (SELECT 1 FROM users)
  `).run(id, username, passwordHash, createdAt, Number(initialSetup));
  if (!inserted.changes) throw new Error("Setup already complete");
  return {
    id,
    username,
    role: "admin", blocked: false,
    passwordHash,
    totpSecret: null,
    recoveryCodeHash: null,
    sessionVersion: 0,
    createdAt: new Date(createdAt),
  };
}

export function getUserByUsername(username: string): User | null {
  const row = getDb()
    .prepare("SELECT * FROM users WHERE username = ?")
    .get(username) as UserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function getUserById(id: string): User | null {
  const row = getDb()
    .prepare("SELECT * FROM users WHERE id = ?")
    .get(id) as UserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function countUsers(): number {
  const result = getDb()
    .prepare("SELECT COUNT(*) as count FROM users")
    .get() as { count: number };
  return result.count;
}

export function setTotpSecret(userId: string, secret: string): void {
  getDb()
    .prepare("UPDATE users SET totp_secret = ?, session_version = session_version + 1 WHERE id = ?")
    .run(secret, userId);
}

export function clearTotpSecret(userId: string): void {
  getDb()
    .prepare("UPDATE users SET totp_secret = NULL, session_version = session_version + 1 WHERE id = ?")
    .run(userId);
}

/**
 * Change 2FA state and remove every other device in one SQLite transaction.
 * The current session remains usable after its user generation changes.
 */
export function updateTotpSecretAndRevokeOtherSessions(
  userId: string,
  currentSessionId: string,
  expectedSessionVersion: number,
  expectedTotpSecret: string | null,
  secret: string | null
): "updated" | "session-revoked" | "conflict" {
  const db = getDb();
  return db.transaction(() => {
    const active = db.prepare("SELECT 1 FROM sessions WHERE id = ? AND user_id = ?")
      .get(currentSessionId, userId);
    if (!active) return "session-revoked";
    const result = expectedTotpSecret === null
      ? db.prepare(
        "UPDATE users SET totp_secret = ?, session_version = session_version + 1 WHERE id = ? AND session_version = ? AND totp_secret IS NULL"
      ).run(secret, userId, expectedSessionVersion)
      : db.prepare(
        "UPDATE users SET totp_secret = ?, session_version = session_version + 1 WHERE id = ? AND session_version = ? AND totp_secret = ?"
      ).run(secret, userId, expectedSessionVersion, expectedTotpSecret);
    if (result.changes !== 1) return "conflict";
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?")
      .run(userId, currentSessionId);
    return "updated";
  })();
}

export function setRecoveryCodeHash(userId: string, hash: string): void {
  getDb()
    .prepare("UPDATE users SET recovery_code_hash = ? WHERE id = ?")
    .run(hash, userId);
}

/** Issue only if the originally authorized proof and session are still current.
 * SQLite IS also matches the first issuance, when no hash exists yet. */
export function replaceRecoveryCode(user: User, sessionId: string, hash: string): boolean {
  return getDb().prepare(`UPDATE users SET recovery_code_hash = ?
    WHERE id = ? AND blocked = 0 AND session_version = ? AND recovery_code_hash IS ?
      AND EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id AND s.id = ?
        AND (s.idle_timeout_hours = 0 OR s.last_seen_at + s.idle_timeout_hours * 3600000 > ?))`)
    .run(hash, user.id, user.sessionVersion, user.recoveryCodeHash, sessionId, Date.now()).changes === 1;
}

export function clearRecoveryCodeHash(userId: string): void {
  getDb()
    .prepare("UPDATE users SET recovery_code_hash = NULL WHERE id = ?")
    .run(userId);
}

export function updatePasswordHash(userId: string, passwordHash: string): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare("UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?")
      .run(passwordHash, userId);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  })();
}

/** Atomically consume a recovery code while replacing credentials. */
export function updatePasswordWithRecoveryCode(
  userId: string,
  expectedRecoveryCodeHash: string,
  passwordHash: string
): boolean {
  const db = getDb();
  return db.transaction(() => {
    const result = db.prepare(
      "UPDATE users SET password_hash = ?, recovery_code_hash = NULL, session_version = session_version + 1 WHERE id = ? AND recovery_code_hash = ? AND blocked = 0"
    ).run(passwordHash, userId, expectedRecoveryCodeHash);
    if (result.changes !== 1) return false;
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    return true;
  })();
}
