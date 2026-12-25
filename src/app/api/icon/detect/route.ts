import { adminFailure } from "@/auth/adminAccess";
import { ICON_DETECTION_BODY_BYTES, readJsonObject, RequestBodyError } from "@/lib/requestBody";
import { NextResponse } from "next/server";
import { detectServiceIcon } from "@/lib/iconDetect";

// Detects a service's icon from its URL, server-side — mirrors /api/ping:
// the dashboard's own server does the outbound request (it can reach
// LAN-only hosts a browser or third-party favicon API can't).
//
// POST + JSON body (not GET + query param) is deliberate: a GET endpoint
// keyed off a query string can be triggered by a plain top-level
// navigation (a link, an auto-redirect) even with a SameSite=Lax session
// cookie, since Lax cookies still ride along on top-level GET navigations.
// A JSON POST can only be issued by same-origin script, which closes that
// CSRF path without weakening the feature itself — but only if the server
// actually requires the application/json content type. A plain HTML form
// can set Content-Type to text/plain (still a CORS-simple request, no
// preflight) with a body that happens to parse as JSON; browsers can't set
// application/json from a form, only from script, so rejecting anything
// else closes that gap.
export async function POST(request: Request) {
  const denied = await adminFailure();
  if (denied) {
    return NextResponse.json({ icon: null, source: null, error: denied === 403 ? "Administrator access required" : "Unauthorized" }, { status: denied });
  }

  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
  }

  let body: unknown;
  try {
    body = await readJsonObject(request, ICON_DETECTION_BODY_BYTES);
  } catch (error) {
    return NextResponse.json({ error: error instanceof RequestBodyError ? error.message : "Invalid JSON" },
      { status: error instanceof RequestBodyError ? error.status : 400 });
  }

  const { url: raw, name } = (body ?? {}) as { url?: unknown; name?: unknown };
  if (typeof raw !== "string" || raw === "") {
    return NextResponse.json({ error: "Missing url" }, { status: 400 });
  }

  try {
    const target = new URL(raw);
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      return NextResponse.json({ error: "Invalid url" }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "Invalid url" }, { status: 400 });
  }

  // The bounded body read yielded; authorize again before starting server-side
  // discovery with a URL supplied by that now-complete request.
  const bodyDenied = await adminFailure();
  if (bodyDenied) {
    return NextResponse.json({ icon: null, source: null, error: bodyDenied === 403 ? "Administrator access required" : "Unauthorized" }, { status: bodyDenied });
  }
  const result = await detectServiceIcon(raw, typeof name === "string" ? name : undefined);
  return NextResponse.json(result);
}
