// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, getAuthSession } from "@/auth/sessionStore";
import { closeDb, getDb } from "@/auth/db";
import { createUser, getUserById, getUserByUsername, setRecoveryCodeHash, updatePasswordWithRecoveryCode } from "@/auth/users";
import { acceptInvitation, manage, members, memberAction } from "@/auth/members";
import { preferencesFor, savePreferences, personalized, preferenceGroups } from "@/auth/preferences";
import { KokpitConfigSchema } from "@/config/schema";
import { verifyPassword } from "@/auth/passwords";
import { schemaV2Fixtures } from "../../../e2e/helpers/schema-v2";

beforeEach(() => vi.stubEnv("KOKPIT_DB_PATH",":memory:"));
afterEach(() => { closeDb(); vi.unstubAllEnvs(); });
async function owner(name="owner") {
  const user = await createUser(name,"hash");
  return {user,...createSession(user.id)};
}
const invitation = {action:"invite",username:"alex",role:"viewer"} as const;
const accept = (token:string) => acceptInvitation(token,"passphrase",() => true);
describe("account and invitation lifecycle", () => {
  it("limits fields, roles and username syntax", () => {
    expect(memberAction.safeParse(invitation).success).toBe(true);
    for (const patch of [{username:" "},{role:"root"},{username:"A/B"},{blocked:false}])
      expect(memberAction.safeParse({...invitation,...patch}).success).toBe(false);
  });
  it("issues only a digest and consumes one invitation once under concurrent redemption", async () => {
    const actor = await owner();
    const {token} = manage(actor,invitation);
    expect(token).toHaveLength(43);
    expect(JSON.stringify(getDb().prepare("SELECT * FROM invitations").all())).not.toContain(token);
    expect(JSON.stringify(members(actor))).not.toContain(token);
    expect(() => manage(actor,{...invitation,username:"ALEX"})).toThrow(/already/);
    const results = await Promise.all([accept(token!),accept(token!)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const user = getUserByUsername("alex")!;
    expect(user.role).toBe("viewer");
    expect(user.recoveryCodeHash).toMatch(/^\$2[aby]\$/);
    expect(await verifyPassword(results.find(Boolean)!.recoveryCode.replace(/-/g,""),user.recoveryCodeHash!)).toBe(true);
    expect(members(actor).invitations).toHaveLength(0);
    const other = {user,...createSession(user.id)};
    expect(() => manage(other,{action:"delete",id:actor.user.id})).toThrow();
    expect(() => members(other)).toThrow();
    expect(() => manage(actor,{action:"role",id:actor.user.id,role:"viewer"})).toThrow();
    await expect(createUser("second","pass",true)).rejects.toThrow();
  });
  it("expires invitations and cancels them on blocking, deletion or a role change", async () => {
    const actor = await owner();
    const second = await owner("second");
    const id = second.user.id;
    const first = manage(second,invitation);
    getDb().prepare("UPDATE invitations SET expires_at=0").run();
    expect(await accept(first.token!)).toBeNull();
    const next = manage(second,invitation);
    manage(actor,{action:"role",id,role:"viewer"});
    expect(await accept(next.token!)).toBeNull();
    expect(await getAuthSession(second.token)).toBeNull();
    expect(() => manage(second,{action:"block",id:actor.user.id})).toThrow();
    expect(getUserById(id)?.role).toBe("viewer");
    const device = createSession(id);
    manage(actor,{action:"block",id});
    expect(await getAuthSession(device.token)).toBeNull();
    expect(() => createSession(id)).toThrow();
    manage(actor,{action:"unblock",id});
    const one = createSession(id), two = createSession(id);
    manage(actor,{action:"revoke",id,sessionId:one.session.id});
    expect(await getAuthSession(one.token)).toBeNull();
    expect(await getAuthSession(two.token)).toBeTruthy();
    manage(actor,{action:"revoke",id});
    expect(await getAuthSession(two.token)).toBeNull();
    manage(actor,{action:"delete",id});
    expect(getUserById(id)).toBeNull();
  });
  it.each(["block","delete"] as const)("cancels live invitations on %s", async (action) => {
    const actor = await owner(), issuer = await owner("issuer");
    const pending = manage(issuer,invitation);
    const id = issuer.user.id;
    setRecoveryCodeHash(id,"original");
    manage(actor,{action,id});
    if (action === "block") {
      expect(updatePasswordWithRecoveryCode(id,"original","changed")).toBe(false);
      expect(getUserById(id)?.recoveryCodeHash).toBe("original");
      manage(actor,{action:"unblock",id});
    }
    expect(await accept(pending.token!)).toBeNull();
    expect(members(actor).invitations).toHaveLength(0);
  });
  it("hides, sorts and resets personal layouts without changing shared settings or another account", async () => {
    const a = await owner(), b = await owner("second");
    const config = KokpitConfigSchema.parse({schema_version:2,...schemaV2Fixtures([{name:"A"},{name:"B"},{name:"C"}])});
    const [one,two,three] = config.service_tiles.map(t => t.id);
    const prefs = {order:[three,one],hidden:[two],start:"home"};
    const revision = preferencesFor(a.user.id).revision;
    const save = (values:typeof prefs) => savePreferences(a.user.id,a.session.id,revision,values,config);
    expect(save({...prefs,start:"unknown"})).toBe(false);
    expect(save(prefs)).toBe(true);
    expect(save(prefs)).toBe(false);
    expect(preferenceGroups(config,prefs)[0].tiles.map(t => t.name)).toEqual(["C","A","B"]);
    expect(personalized(config,preferencesFor(a.user.id).values).service_tiles.map(t => t.id)).toEqual([three,one]);
    expect(personalized(config,preferencesFor(b.user.id).values)).toBe(config);
    expect(config.service_tiles).toHaveLength(3);
    expect(savePreferences(a.user.id,a.session.id,preferencesFor(a.user.id).revision,{},config)).toBe(true);
    expect(preferencesFor(a.user.id).values).toEqual({});
  });
});
