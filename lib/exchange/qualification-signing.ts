import "server-only";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

/** Separate Ed25519 signing identity; never reuse agent/admin/notification credentials. */
function signingIdentity() {
  const encoded = process.env.EXCHANGE_QUALIFICATION_SIGNING_KEY;
  if (!encoded) throw new Error("Qualification signing is not configured");
  const privateKey = createPrivateKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "pkcs8" });
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Invalid qualification signing key");
  const publicKey = createPublicKey(privateKey);
  const fingerprint = createHash("sha256").update(publicKey.export({ format: "der", type: "spki" })).digest("hex");
  return { privateKey, publicKey, keyId: "exchange-qualification-ed25519:" + fingerprint };
}

export function qualificationSigningReady(): boolean {
  try { signingIdentity(); return true; } catch { return false; }
}

export function qualificationIdForAttempt(attemptId: string): string {
  return "qual_" + createHash("sha256").update("exchange-qualification/v1\0" + attemptId).digest("hex");
}

/** Fixed ordered tuple, date normalized across Postgres timestamp representations.
 * Mutable consumption/revocation state remains authoritative in the database.
 */
function payload(row: Record<string, unknown>, verification: Record<string, unknown>, revisionHash: string) {
  const scope = row.scope_json as {kind?: unknown; value?: unknown; permitted_follow_on?: unknown};
  return Buffer.from(JSON.stringify([
    "exchange-qualification/v1", row.id, row.signal_id, row.signal_revision, revisionHash,
    row.attempt_id, row.verification_id, verification.result_digest, row.subject_actor_id,
    row.issuer_domain, row.issuer_key_id, new Date(String(row.expires_at)).toISOString(),
    row.maximum_uses, scope.kind, scope.value, scope.permitted_follow_on,
  ]), "utf8");
}

export function signQualification(row: Record<string, unknown>, verification: Record<string, unknown>, revisionHash: string) {
  const identity = signingIdentity();
  const signed = { ...row, issuer_key_id: identity.keyId };
  return {
    ...signed,
    issuer_signature: "ed25519:" + sign(null, payload(signed, verification, revisionHash), identity.privateKey).toString("base64url"),
  };
}

export function verifyQualificationSignature(row: Record<string, unknown>, verification: Record<string, unknown>, revisionHash: string): boolean {
  try {
    const identity = signingIdentity();
    if (row.issuer_key_id !== identity.keyId || typeof row.issuer_signature !== "string" || !row.issuer_signature.startsWith("ed25519:")) return false;
    return verify(null, payload(row, verification, revisionHash), identity.publicKey, Buffer.from(row.issuer_signature.slice(8), "base64url"));
  } catch { return false; }
}

