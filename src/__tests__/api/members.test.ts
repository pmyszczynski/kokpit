// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KokpitConfigSchema } from "@/config/schema";
import { closeDb } from "@/auth/db";
import { createUser, getUserByUsername } from "@/auth/users";
import { createSession } from "@/auth/sessionStore";
import { hashPassword } from "@/auth/passwords";
import { GET, POST } from "@/app/api/users/route";
import { POST as join } from "@/app/api/join/route";
import { POST as preferences } from "@/app/api/preferences/route";
import { preferencesFor } from "@/auth/preferences";
import { adminFailure } from "@/auth/adminAccess";
import { GET as revision } from "@/app/api/config/revision/route";

const mock = vi.hoisted(() => ({cookie:"", snapshot:vi.fn()}));
vi.mock("next/headers",() => ({cookies:async () => ({get:()=>({value:mock.cookie})})}));
vi.mock("@/config/server",() => ({getConfigSnapshot:mock.snapshot,getPublishedConfigSnapshot:mock.snapshot}));
const password="example-pass";
const invite={action:"invite",username:"alex",role:"viewer",password};
const request=(data:object,extra:Record<string,string>={}) => new Request("https://kokpit.test/api",{
  method:"POST",body:JSON.stringify(data),headers:{"Content-Type":"application/json","X-Kokpit-Request":"1",...extra},
});
beforeEach(() => {
  vi.stubEnv("KOKPIT_DB_PATH",":memory:");
  vi.stubEnv("KOKPIT_AUTH_DISABLED","false");
  vi.stubEnv("KOKPIT_SESSION_SECRET","test-secret-32-chars-minimum-length-xx");
  mock.snapshot.mockReturnValue({state:"ready",source:"auth",config:KokpitConfigSchema.parse({schema_version:2})});
  mock.cookie="";
});
afterEach(() => {closeDb();vi.unstubAllEnvs();});
async function login() {
  const user=await createUser("owner",await hashPassword(password));
  mock.cookie=createSession(user.id).token;
  return mock.cookie;
}
describe("account routes with real SQLite, session tokens and password hashes",() => {
  it("requires authentication, same-origin proof and admin confirmation",async () => {
    expect((await GET()).status).toBe(401);
    await login();
    expect((await POST(request(invite,{"Sec-Fetch-Site":"cross-site"}))).status).toBe(403);
    expect((await POST(request({...invite,password:"incorrect"}))).status).toBe(401);
    expect((await POST(request({...invite,role:"root"}))).status).toBe(400);
    expect((await (await GET()).json()).invitations).toHaveLength(0);
    vi.stubEnv("KOKPIT_AUTH_DISABLED","true");
    expect((await GET()).status).toBe(403);
    expect((await POST(request(invite))).status).toBe(403);
  });
  it("allows SQLite-only management during YAML migration and reports the invitation retry delay", async () => {
    await login();
    mock.snapshot.mockReturnValue({...mock.snapshot(),state:"migration-required"});
    expect((await GET()).status).toBe(200);
    const token="x".repeat(43);
    for(let i=0;i<10;i++) expect((await join(request({token,password}))).status).toBe(409);
    const limited=await join(request({token,password}));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });
  it("binds identity and role to the invite, blocks replay and restricts viewers",async () => {
    const admin=await login();
    const {token}=await (await POST(request(invite))).json();
    expect((await join(request({token,password,role:"admin"}))).status).toBe(400);
    expect((await join(request({token,password:"x".repeat(73)}))).status).toBe(400);
    expect((await join(request({token,password}))).status).toBe(201);
    expect((await join(request({token,password}))).status).toBe(409);
    const viewer=getUserByUsername("alex")!;
    mock.cookie=createSession(viewer.id).token;
    expect(await adminFailure()).toBe(403);
    expect((await GET()).status).toBe(403);
    expect((await POST(request(invite))).status).toBe(403);
    expect(await (await revision()).json()).toMatchObject({editable:false,reason:"viewer"});
    const headers={"If-Match":preferencesFor(viewer.id).revision};
    expect((await preferences(request({start:"home",id:"someone-else"},headers))).status).toBe(400);
    expect((await preferences(request({start:"home"},headers))).status).toBe(200);
    expect((await preferences(request({},headers))).status).toBe(409);
    mock.cookie=admin;
    const result=await (await GET()).text();
    expect(result).not.toContain(token);
    expect(result).not.toContain(viewer.passwordHash);
    expect(result).not.toContain(viewer.recoveryCodeHash);
  });
});
