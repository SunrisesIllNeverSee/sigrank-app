import { NextRequest, NextResponse } from "next/server";
import { EXCHANGE_EXAMPLES, resolveExampleName } from "@/lib/exchange-gateway/examples";

/**
 * GET /schemas/exchange-signal/1.1/examples/{signal|attempt|submission}[.json]
 * Worked examples. Each is marked "example": true and is not a real Signal,
 * attempt or submission. Static content: nothing is logged or stored.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const resolved = resolveExampleName(name);
  if (!resolved) {
    return NextResponse.json(
      { error: "Unknown example", available: Object.values(EXCHANGE_EXAMPLES).map((e) => e.file) },
      { status: 404, headers: { "access-control-allow-origin": "*" } },
    );
  }
  return new NextResponse(JSON.stringify(EXCHANGE_EXAMPLES[resolved].document, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "access-control-allow-origin": "*",
    },
  });
}
