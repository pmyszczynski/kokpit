import { adminFailure } from "@/auth/adminAccess";
import { MULTIPART_ALLOWANCE_BYTES, readBoundedFormData, RequestBodyError } from "@/lib/requestBody";
import { NextResponse } from "next/server";
import {
  MAX_BACKGROUND_UPLOAD_BYTES,
  processBackgroundUpload,
  storeBackgroundUpload,
} from "@/lib/backgroundUploads";
import { UploadError } from "@/lib/uploads";

// Accepts a single user-uploaded background (multipart/form-data, field `file`),
// validates it, stores it hash-addressed in the persisted uploads volume, and
// returns the path the background image field should be set to.
export async function POST(request: Request) {
  const denied = await adminFailure();
  if (denied) {
    return NextResponse.json({ error: denied === 403 ? "Administrator access required" : "Unauthorized" }, { status: denied });
  }

  let form: FormData;
  try {
    form = await readBoundedFormData(request, MAX_BACKGROUND_UPLOAD_BYTES + MULTIPART_ALLOWANCE_BYTES);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof RequestBodyError && error.status === 413
        ? "File exceeds the 8 MB limit" : "Expected multipart/form-data" },
      { status: error instanceof RequestBodyError ? error.status : 400 }
    );
  }
  const bodyDenied = await adminFailure();
  if (bodyDenied) {
    return NextResponse.json({ error: bodyDenied === 403 ? "Administrator access required" : "Unauthorized" }, { status: bodyDenied });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing file field" }, { status: 400 });
  }
  // Cheap pre-check before buffering; the byte-length cap is re-enforced after
  // reading, since File.size is client-reported.
  if (file.size > MAX_BACKGROUND_UPLOAD_BYTES) {
    return NextResponse.json({ error: "File exceeds the 8 MB limit" }, { status: 413 });
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const uploadDenied = await adminFailure();
    if (uploadDenied) {
      return NextResponse.json({ error: uploadDenied === 403 ? "Administrator access required" : "Unauthorized" }, { status: uploadDenied });
    }
    const processed = processBackgroundUpload({
      bytes,
      declaredType: file.type,
      filename: file.name,
    });
    const filename = await storeBackgroundUpload(processed);
    return NextResponse.json({ path: `/api/backgrounds/user/${filename}` });
  } catch (err) {
    if (err instanceof UploadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}
