// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.KOKPIT_DB_PATH = ":memory:";
process.env.KOKPIT_SESSION_SECRET = "test-secret-32-chars-minimum-length-xx";

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    set: vi.fn(),
    delete: vi.fn(),
    get: vi.fn(),
  }),
}));

describe("GET /api/auth/me", () => {
  beforeEach(() => vi.resetModules());

  it("returns 401 when no session cookie is present", async () => {
    const { cookies } = await import("next/headers");
    (cookies as ReturnType<typeof vi.fn>).mockResolvedValue({
      set: vi.fn(),
      delete: vi.fn(),
      get: vi.fn().mockReturnValue(undefined),
    });

    const { GET } = await import("../../app/api/auth/me/route");
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns 401 for an invalid session token", async () => {
    const { cookies } = await import("next/headers");
    (cookies as ReturnType<typeof vi.fn>).mockResolvedValue({
      set: vi.fn(),
      delete: vi.fn(),
      get: vi.fn().mockReturnValue({ value: "invalid.token.here" }),
    });

    const { GET } = await import("../../app/api/auth/me/route");
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns 200 with user data for a valid session token", async () => {
    const { createUser, createSession, hashPassword } = await import("@/auth");
    const hash = await hashPassword("password123");
    const user = await createUser("admin", hash);
    const token = createSession(user.id).token;

    const { cookies } = await import("next/headers");
    (cookies as ReturnType<typeof vi.fn>).mockResolvedValue({
      set: vi.fn(),
      delete: vi.fn(),
      get: vi.fn().mockReturnValue({ value: token }),
    });

    const { GET } = await import("../../app/api/auth/me/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.id).toBe(user.id);
    expect(json.username).toBe("admin");
    expect(json.role).toBe("admin");
  });

  it("returns 401 when the token references a non-existent user", async () => {
    const { createSession, createUser, getDb } = await import("@/auth");
    const user = await createUser("deleted-user", "hash");
    const token = createSession(user.id).token;
    getDb().prepare("DELETE FROM users WHERE id = ?").run(user.id);

    const { cookies } = await import("next/headers");
    (cookies as ReturnType<typeof vi.fn>).mockResolvedValue({
      set: vi.fn(),
      delete: vi.fn(),
      get: vi.fn().mockReturnValue({ value: token }),
    });

    const { GET } = await import("../../app/api/auth/me/route");
    const res = await GET();
    expect(res.status).toBe(401);
  });
});
