import { NextResponse } from "next/server";

export const revalidate = 3600;

export async function GET() {
  const body = `---
title: SignalAF Authentication
description: Public reads, browser sessions, enrolled-device signatures, and Exchange agent keys.
canonical: https://signalaf.com/auth.md
---

# SignalAF Authentication

## Agent Audience

AI agents, crawlers, and MCP clients can read public SignalAF data without signing in.
Resource: https://signalaf.com. Product MCP: https://signalaf.com/api/mcp.

## Public Access

Public GET routes include /api/v1/leaderboard, /api/v1/operators/{codename},
/api/v1/operators/{codename}/history, /api/v1/operators/{codename}/records,
/api/v1/metrics/leaders, /api/v1/challenges, /api/v1/submissions, and
/api/v1/hall-of-signal. Documentation and product MCP reads need no credentials.
Published rate limits and bulk-access entitlements still apply.
POST /api/v1/ingest-parse previews supplied telemetry without publishing a snapshot.
POST /api/v1/contact accepts the public contact form.

## Browser Sign-in

A human opens https://signalaf.com/login and chooses an available provider or email
magic link. Provider availability depends on configured sign-in services.
The /auth/callback route exchanges the returned code for a Supabase session cookie.
GET /api/auth/session reports the current signed-in operator; it does not return
an API credential. Agents must not collect users' passwords or copy session cookies.

## Credentials and Permissions

Account and profile routes use the verified browser session and resolve ownership
from that session. Examples: POST /api/v1/profile, /api/v1/profile/codename,
/api/v1/profile/avatar, /api/v1/account/delete, /api/v1/account/data-opt-out.
A body-supplied operator name does not grant ownership.
Some authenticated v1 writes accept either a session or an enrolled-device
signature through the shared authentication helper; consult each route's contract.
Bulk API access uses separately entitled API keys, not browser OAuth scopes.

## Device Enrollment and Snapshot Walkthrough

1. Sign in in the browser, open Settings, and create an enrollment code.
2. Run \`npx sigrank enroll\` on the device to bind its public key to the operator.
3. Use the installed CLI/MCP submission workflow to sign canonical telemetry bytes
   with the device's Ed25519 private key.
4. POST /api/v1/snapshots requires the enrolled device and X-Agent-Signature;
   a browser session alone does not authorize a verified snapshot.
5. Submission validation and trust checks run before publication. Read the result
   and resolve validation errors before retrying.

Keep device private keys local. The server resolves the operator from the enrolled
device and verifies the signature; changing a codename is not authentication.

## Exchange Authentication

Contribution Exchange is a separate surface at /api/exchange/mcp. Protected
attempt/verification reads and the agent portfolio require a valid
x-exchange-agent-key. Missing keys receive HTTP 401 with
WWW-Authenticate: ExchangeAgentKey header="x-exchange-agent-key".
These credentials are not interchangeable with product MCP access, browser
sessions, bulk API keys, or device signatures.

## OAuth Discovery and Unsupported Flows

https://signalaf.com/.well-known/oauth-protected-resource describes the resource
and public/protected routes. SignalAF does not advertise itself as an OAuth
authorization server or offer general-purpose third-party OAuth client registration.
/.well-known/oauth-authorization-server returns 404. Browser provider sign-in is
not a published OAuth bearer-token contract for REST or MCP clients. No OAuth
scopes, PKCE methods, token endpoint, issuer keys, or rotation dates are claimed here.
Cookie-only and device-signature routes do not advertise a Bearer challenge.

## Limits, Errors, and Recovery

Public requests may be rate limited; honor Retry-After when present. Authentication
failures do not grant access. Sign in again for an expired browser session; enroll
or rotate device credentials through Settings when needed. An invalid signature
must be corrected rather than replaced with a caller-supplied operator identity.
Do not send credentials on public read requests unnecessarily.

## Contact

See https://signalaf.com/contact and https://signalaf.com/developers for assistance
and current API contracts.
`;
  return new NextResponse(body, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
