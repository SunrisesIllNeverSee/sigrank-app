/** Resource discovery. No general-purpose OAuth bearer access is advertised. */

import { NextResponse } from "next/server";

export const revalidate = 3600;

export async function GET() {
  const metadata = {
    resource: "https://signalaf.com",
    auth_md: "https://signalaf.com/auth.md",
    public_endpoints: [
      "https://signalaf.com/api/v1/leaderboard",
      "https://signalaf.com/api/v1/operators/{codename}",
      "https://signalaf.com/api/v1/metrics/leaders",
      "https://signalaf.com/api/v1/challenges",
      "https://signalaf.com/api/v1/submissions",
      "https://signalaf.com/api/v1/hall-of-signal",
      "https://signalaf.com/llms.txt",
      "https://signalaf.com/methodology",
      "https://signalaf.com/science",
      "https://signalaf.com/metrics",
    ],
    public_post_endpoints: [
      "https://signalaf.com/api/v1/ingest-parse",
      "https://signalaf.com/api/v1/contact",
    ],
    credential_notes: "Browser session cookies for account/profile writes; enrolled-device signatures for snapshots; no bearer-token requirement for the public product MCP.",
    protected_endpoints: [
      "https://signalaf.com/api/v1/snapshots",
      "https://signalaf.com/api/v1/profile",
      "https://signalaf.com/api/v1/profile/codename",
      "https://signalaf.com/api/v1/profile/avatar",
      "https://signalaf.com/api/v1/account/delete",
      "https://signalaf.com/api/v1/account/data-opt-out",
    ],
  };

  return NextResponse.json(metadata, {
    headers: {
      "Cache-Control": "public, max-age=3600",
    },
  });
}
