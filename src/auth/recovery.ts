import { hashPassword, verifyPassword, DUMMY_PASSWORD_HASH } from "./passwords";
import { randomBytes, createHash, timingSafeEqual } from "crypto";

const GROUP_COUNT = 4;
const GROUP_LENGTH = 8;

export function generateRecoveryCode(): string {
  const hex = randomBytes(GROUP_COUNT * GROUP_LENGTH * 0.5).toString("hex");
  const groups: string[] = [];
  for (let i = 0; i < GROUP_COUNT; i++) {
    groups.push(hex.slice(i * GROUP_LENGTH, (i + 1) * GROUP_LENGTH));
  }
  return groups.join("-");
}

function normalize(code: string): string {
  return code.replace(/[-\s]/g, "").toLowerCase();
}

export function hashRecoveryCode(code: string): Promise<string> {
  return hashPassword(normalize(code));
}

export async function verifyRecoveryCode(code: string, hash: string): Promise<boolean> {
  const value = normalize(code);
  if (!/^[a-f0-9]{32}$/.test(value)) return false;
  const legacy = /^[a-f0-9]{64}$/.test(hash);
  // Match bcrypt work for legacy, unknown and current accounts. Old digests
  // are read only for migration and consumed atomically on successful reset.
  const valid = await verifyPassword(value, legacy ? DUMMY_PASSWORD_HASH : hash);
  if (!legacy) return valid;
  const expected = Buffer.from(hash, "hex");
  return timingSafeEqual(createHash("sha256").update(value).digest(), expected);
}
