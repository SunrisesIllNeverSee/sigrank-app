import { NextResponse } from "next/server";

/** SignalAF is a resource application, not a third-party OAuth issuer. */
export async function GET() {
  return NextResponse.json(
    {
      error: "oauth_authorization_server_not_supported",
      error_description: "Use browser sign-in for account operations or enrolled-device signatures for telemetry. See auth.md for supported credentials.",
      auth_md: "https://signalaf.com/auth.md",
    },
    { status: 404, headers: { "Cache-Control": "public, max-age=300" } },
  );
}
