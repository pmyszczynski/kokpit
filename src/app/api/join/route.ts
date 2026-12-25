import { z } from "zod";
import { body, enabled, reply } from "@/auth/accountRequest";
import { acceptInvitation } from "@/auth/members";
import { passwordExceedsBcryptLimit } from "@/auth/passwords";
import { reserveLoginAttempt, releaseSuccessfulLoginAttempt } from "@/auth/loginRateLimit";

const join = z.strictObject({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/),password:z.string().min(8)});

export async function POST(request: Request) {
  const input = await body(request);
  if (input instanceof Response) return input;
  if (!enabled()) return reply({error:"Authentication is required."},403);
  const parsed = join.safeParse(input);
  if (!parsed.success || passwordExceedsBcryptLimit(parsed.data.password))
    return reply({error:"Use the full invitation and a password of at least 8 characters and at most 72 UTF-8 bytes."},400);
  const {token,password} = parsed.data;
  const reservation = reserveLoginAttempt("invite:"+token);
  if (!reservation.allowed) {
    const response = reply({error:"Try again later."},429);
    response.headers.set("Retry-After", String(reservation.retryAfterSeconds));
    return response;
  }
  const result = await acceptInvitation(token,password,() => Boolean(enabled()));
  if (!result) return reply({error:"Invitation invalid, expired or already used."},409);
  releaseSuccessfulLoginAttempt(reservation.attempt);
  return reply(result,201);
}
