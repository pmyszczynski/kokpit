import { SETTINGS_BODY_BYTES } from "@/lib/requestBody";
import { account, body, reply } from "@/auth/accountRequest";
import { preferencesSchema, savePreferences } from "@/auth/preferences";

export async function POST(request: Request) {
  const initial = await account();
  if (initial instanceof Response) return initial;
  const input = await body(request, SETTINGS_BODY_BYTES);
  if (input instanceof Response) return input;
  const values = preferencesSchema.safeParse(input);
  if (!values.success) return reply({error:"Invalid layout."},400);
  const fresh = await account();
  if (fresh instanceof Response) return fresh;
  const {user,session} = fresh.auth;
  if (session.id !== initial.auth.session.id ||
      !savePreferences(user.id,session.id,request.headers.get("if-match"),values.data,fresh.config))
    return reply({error:"Layout changed. Reload your account and try again."},409);
  return reply({saved:true});
}
