/**
 * app/indexnow-key.txt/route.ts — IndexNow key verification file.
 *
 * IndexNow engines verify site ownership by fetching this key file.
 * The key must match the `key` field in the POST to /api/indexnow.
 * Served as text/plain at /indexnow-key.txt.
 */

import { INDEXNOW_KEY as KEY } from "@/lib/indexnow";

export const revalidate = 86400; // 24h (key doesn't change often)

export async function GET() {
  return new Response(KEY, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=86400",
    },
  });
}
