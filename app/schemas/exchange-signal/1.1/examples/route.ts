import { NextResponse } from "next/server";
import { SITE_ORIGIN } from "@/lib/seo";
import { EXCHANGE_EXAMPLES } from "@/lib/exchange-gateway/examples";

/** GET /schemas/exchange-signal/1.1/examples — index of the worked examples. */
export async function GET() {
  const base = SITE_ORIGIN ?? "https://signalaf.com";
  return NextResponse.json(
    {
      note: "Worked examples. Each document carries \"example\": true and is not a real Signal, attempt or submission.",
      schema: `${base}/schemas/exchange-signal/1.1`,
      examples: Object.values(EXCHANGE_EXAMPLES).map((e) => ({ url: `${base}/schemas/exchange-signal/1.1/examples/${e.file}`, description: e.description })),
    },
    { headers: { "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" } },
  );
}
