import { isMap, isScalar, parseDocument, visit } from "yaml";
import { KokpitConfigSchema, type KokpitConfig } from "./schema";
import { SETTINGS_BODY_BYTES } from "@/lib/requestBody";

export class InvalidBackupError extends Error {
  constructor() {
    super("Choose a valid, current schema-v2 settings.yaml (up to 2 MiB). Expand YAML aliases before import.");
  }
}

/** Treat the file as untrusted. Never return parser errors containing source excerpts. */
export function prepareImport(source: string, current: KokpitConfig) {
  try {
    if (Buffer.byteLength(source) > SETTINGS_BODY_BYTES || source.includes("\0")) throw new InvalidBackupError();
    const doc = parseDocument(source, { prettyErrors: false });
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) throw new InvalidBackupError();
    visit(doc, {
      Alias() { throw new InvalidBackupError(); },
      Pair(_, pair, path) {
        if (path.length > 64 || !isScalar(pair.key) || typeof pair.key.value !== "string"
          || ["__proto__", "prototype", "constructor"].includes(pair.key.value)) throw new InvalidBackupError();
      },
    });
    const parsed = doc.toJS({ maxAliasCount: 0 });
    KokpitConfigSchema.parse(parsed);
    // A settings transfer cannot change login policy or redirect future backups.
    for (const key of ["auth", "backups"] as const) {
      if (current[key] === undefined) doc.delete(key);
      else doc.set(key, doc.createNode(current[key]));
    }
    const replacement = doc.toString();
    if (Buffer.byteLength(replacement) > SETTINGS_BODY_BYTES) throw new InvalidBackupError();
    return replacement;
  } catch {
    throw new InvalidBackupError();
  }
}
