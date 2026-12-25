// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateRecoveryCode, hashRecoveryCode, verifyRecoveryCode } from "../../auth/recovery";

describe("recovery code helpers", () => {
  it("generates a code in the xxxxxxxx-xxxxxxxx-xxxxxxxx-xxxxxxxx format", () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{8}){3}$/);
  });

  it("generates unique codes", () => {
    const a = generateRecoveryCode();
    const b = generateRecoveryCode();
    expect(a).not.toBe(b);
  });

  it("salts new codes and reads pre-upgrade digests", async () => {
    const code = generateRecoveryCode();
    const hash = await hashRecoveryCode(code);
    expect(hash).not.toEqual(await hashRecoveryCode(code));
    const legacy = createHash("sha256").update(code.replace(/-/g,"")).digest("hex");
    expect(await verifyRecoveryCode(code, legacy)).toBe(true);
    expect(await verifyRecoveryCode(generateRecoveryCode(), legacy)).toBe(false);
  });

  it("verifies a code against its own hash", async () => {
    const code = generateRecoveryCode();
    const hash = await hashRecoveryCode(code);
    expect(await verifyRecoveryCode(code, hash)).toBe(true);
  });

  it("rejects an incorrect code", async () => {
    const hash = await hashRecoveryCode(generateRecoveryCode());
    expect(await verifyRecoveryCode(generateRecoveryCode(), hash)).toBe(false);
  });

  it("is case-insensitive", async () => {
    const code = generateRecoveryCode();
    const hash = await hashRecoveryCode(code);
    expect(await verifyRecoveryCode(code.toUpperCase(), hash)).toBe(true);
  });

  it("tolerates surrounding whitespace", async () => {
    const code = generateRecoveryCode();
    const hash = await hashRecoveryCode(code);
    expect(await verifyRecoveryCode(`  ${code}  `, hash)).toBe(true);
  });

  it("tolerates missing dashes", async () => {
    const code = generateRecoveryCode();
    const hash = await hashRecoveryCode(code);
    expect(await verifyRecoveryCode(code.replace(/-/g, ""), hash)).toBe(true);
  });

  it("tolerates internal whitespace typed in place of dashes", async () => {
    const code = generateRecoveryCode();
    const hash = await hashRecoveryCode(code);
    expect(await verifyRecoveryCode(code.replace(/-/g, " "), hash)).toBe(true);
  });
});
