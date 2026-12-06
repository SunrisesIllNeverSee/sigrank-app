import { NOT_FOUND_RECOVERY } from "@/lib/seo/not-found-recovery";

function response(body: string | null) {
  return new Response(body, {
    status: 404,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "no-store",
      Vary: "Accept",
      "X-Robots-Tag": "noindex",
    },
  });
}

export function GET() {
  return response(NOT_FOUND_RECOVERY);
}

export function HEAD() {
  return response(null);
}

// The fallback also matches unresolved requests with non-read methods.
// Preserve the missing-resource status instead of returning Next's default 405.
export { GET as POST, GET as PUT, GET as PATCH, GET as DELETE, GET as OPTIONS };
