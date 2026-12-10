import { createHash } from "node:crypto";
import { brotliDecompressSync } from "node:zlib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

type ReportView = "card" | "full" | "questions";
function reportView(value: string | null): ReportView | null {
  return value === "card" || value === "full" || value === "questions" ? value : null;
}
// These immutable snapshots are in a dedicated private storage bucket.
// Owner-approved public evaluation views; storage and service credentials remain server-only.
const reportFiles: Record<ReportView, { name: string; sha256: string }> = {
  questions: { name: "questions.html", sha256: "273d5d77b17f6a4d531ec47df0c2f62f8886473713e22a24573bb1db208c33d1" },
  card: { name: "weekly-card.html", sha256: "14daeb7207a0c01eaeb4fb8e3c690b91b32794720873d3e4a5168a9408d7bf32" },
  full: { name: "full-report.html", sha256: "ee935fa8c15a9c5de7df68dbe6678a677795aa7a4323ed89f1a6747bcee906e3" },
};
async function loadReport(view: ReportView): Promise<string> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Report storage not configured");
  const file = reportFiles[view];
  const endpoint = new URL("/storage/v1/object/authenticated/otel-evaluation-reports/" + file.name, url);
  if (endpoint.protocol !== "https:") throw new Error("Invalid report storage endpoint");
  const response = await fetch(endpoint, {
    headers: { apikey: key, Authorization: "Bearer " + key },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || Number(response.headers.get("content-length") ?? 0) > 1024 * 1024) throw new Error("Report unavailable");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 1024 * 1024 || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
    throw new Error("Report integrity mismatch");
  }
  return bytes.toString("utf8");
}
export async function GET(request: Request): Promise<Response> {
  const view = reportView(new URL(request.url).searchParams.get("report"));
  if (view) {
    try {
      return new Response(await loadReport(view), { status: 200, headers });
    } catch {
      return new Response("Report snapshot unavailable.", { status: 503, headers });
    }
  }
  const encoded = process.env.OTEL_CUSTOM_GTM_BROTLI;
  if (!encoded) return new Response("Report snapshot not configured.", { status: 503, headers });
  try {
    const html = brotliDecompressSync(Buffer.from(encoded, "base64"), { maxOutputLength: 1024 * 1024 }).toString("utf8");
    const fullReportLink = '<a href="/otelcustomgtm?report=full">Full report <span>↗</span></a>';
    const questionsLink = '<a href="/otelcustomgtm?report=questions">Questions &amp; capabilities <span>↗</span></a>';
    const dashboard = html.includes('href="/otelcustomgtm?report=questions"') ? html
      : html.replace(fullReportLink, fullReportLink + questionsLink);
    return new Response(dashboard, { status: 200, headers });
  } catch {
    return new Response("Report snapshot unavailable.", { status: 503, headers });
  }
}
