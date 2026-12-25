import { getRequestAccess } from "@/auth";
import type { KokpitConfig } from "@/config/schema";

/** Keep session lookup and the role decision on the same authorized read. */
export async function adminFailure(config?: KokpitConfig) {
  const identity = await getRequestAccess(config);
  if (!identity) return 401;
  return identity.role === "admin" ? null : 403;
}
