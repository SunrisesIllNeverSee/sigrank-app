import index from "@/lib/agent-docs/skill-index.json";

const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=3600",
  "Access-Control-Allow-Origin": "*",
};

export function GET() {
  return Response.json(index, { headers });
}

export function HEAD() {
  return new Response(null, { headers });
}
