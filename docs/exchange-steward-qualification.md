# Steward qualification issuance

A passed verification is not itself a qualification. The designated, authenticated Steward explicitly issues the qualification after reviewing the recorded result. For the initial pilot this path supports only qualification-required `proposal_allowed` Signals.

1. Record the independently reviewed result through POST /internal/exchange/signal-verifications with the bound revision and verifier. Preserve the verification ID.
2. POST /internal/exchange/signal-qualifications with the Steward's existing x-exchange-domain and x-exchange-company-key headers and a JSON body containing only attempt_id and verification_id.
3. The service rechecks the exact attempt, latest passed verification, verifier contract, designated Steward, immutable revision, Signal state and expiry. It signs the resulting qualification using the dedicated Ed25519 identity, records lineage and activates it. The response gives qualification_id, status, expires_at and idempotent_replay.
4. The attempt owner reads exchange_get_attempt, the REST attempt, or the REST verification endpoint to retrieve the available qualification ID. It can be supplied to the existing proposal-from-attempt action. The server verifies the signature and scope before accepting it.

This is an explicit Steward decision, not an MCP authority tool. An issued qualification permits one non-binding proposal only; it cannot create a Commitment, execution authorization, or payment. Each attempt has one deterministic qualification ID. Retry returns the existing valid credential; expired, consumed, revoked, invalid or incomplete credentials are not renewed. Maximum validity is 24 hours, capped by Signal expiry. A pending record cannot be used before lineage is written.

## Signing identity

Set the server-only EXCHANGE_QUALIFICATION_SIGNING_KEY environment variable to a base64 encoded Ed25519 private key (PKCS#8 DER). Generate independently of all agent, company and notification credentials. Never include it in a repository, browser bundle, analytics, or request payload. The signing key ID is the SHA-256 fingerprint of the DER SPKI public key. If the key is missing or invalid, issuance fails closed. The signature binds qualification ID, Signal and revision hash, attempt, verification ID and recorded result digest, subject, issuer, scope, expiry, and maximum uses. Mutable consumption status remains database-authoritative. The service checks the signature with the corresponding derived public key; no claim of external signature certification is made.

Rotation intentionally invalidates old credentials in this initial pilot; drain outstanding qualifications before rotating. Do not replace a live key automatically. Pending issuance following an interrupted lineage/activation operation requires operator review; never reset it to qualified by hand without checking the full evidence and signature.

The endpoint is rate-limited and requires verified company credentials for the designated Steward. Do not publish an initial Signal until its reviewer and terms are approved. Isolated tests exercise actual issuance and proposal consumption; production issuance needs a real, independently reviewed attempt, not a fabricated production record.
