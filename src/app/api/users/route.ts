import { account, body, enabled, reply } from "@/auth/accountRequest";
import { manage, memberAction, MemberError, members } from "@/auth/members";
import { verifySessionPassword } from "@/auth/reauthenticate";

export async function GET() {
  const session = await account(true);
  if (session instanceof Response) return session;
  try { return reply(members(session.auth)); }
  catch { return reply({error:"Could not load users."},409); }
}

export async function POST(request: Request) {
  const session = await account(true);
  if (session instanceof Response) return session;
  const input = await body(request);
  if (input instanceof Response) return input;
  const {password, ...action} = input;
  const parsed = memberAction.safeParse(action);
  if (!parsed.success) return reply({error:"Check the username and requested action."},400);
  const verified = await verifySessionPassword(session.token,password);
  if ("error" in verified) return reply({error:verified.error},verified.status);
  if (!enabled()) return reply({error:"Authentication is required."},403);
  try { return reply(manage(verified.auth,parsed.data)); }
  catch (error) { return reply({error:error instanceof MemberError ? error.message : "Could not update users."},409); }
}
