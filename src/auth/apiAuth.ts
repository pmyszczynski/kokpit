import { cookies } from "next/headers";
import type { KokpitConfig } from "@/config/schema";
import { getConfigSnapshot } from "@/config/server";
import { getAuthUser, SESSION_COOKIE_NAME } from "./session";

export { isAuthenticationEnabled } from "./policy";

/**
 * True when the caller may access protected API routes: either auth is
 * disabled (via config or the KOKPIT_AUTH_DISABLED env var) or the request
 * carries a valid session cookie.
 */
export async function isRequestAuthenticated(config?: KokpitConfig): Promise<boolean> {
  return (await getRequestAccess(config)) !== null;
}

export type Access = {role: "admin" | "viewer"; id?: string};
/** Public mode retains the existing shared editor. Account operations always need a live session. */
export async function getRequestAccess(config?: KokpitConfig): Promise<Access | null> {
  // This explicit operational override intentionally remains available even
  // while settings.yaml is being repaired.
  if (process.env.KOKPIT_AUTH_DISABLED === "true") return {role: "admin"};
  const snapshot = config ? undefined : getConfigSnapshot();
  if (!config && snapshot?.state === "dirty") return null;
  const activeConfig = config ?? snapshot?.config;
  if (!activeConfig) return null;
  const authEnabled = activeConfig.auth.enabled;
  if (!authEnabled) return {role: "admin"};

  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const user = await getAuthUser(token);
  return user && !user.blocked ? {id: user.id, role: user.role} : null;
}
