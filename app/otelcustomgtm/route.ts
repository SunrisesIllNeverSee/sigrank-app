import { createHash, timingSafeEqual } from "node:crypto";
import { brotliDecompressSync } from "node:zlib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PATH = "/otelcustomgtm";
const COOKIE = "otel_gtm_access";
const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

// Owner-approved email-only entry: deliberately not identity authentication.
function validEmail(value: string | null | undefined): boolean {
  const email = value?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
  const allowed = (process.env.OTEL_CUSTOM_GTM_EMAILS ?? "").split(",").map(v => v.trim().toLowerCase());
  return allowed.includes(email);
}

function accessDigest(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function validAccess(value: string | null | undefined): boolean {
  if (!value || !/^[a-f0-9]{64}$/.test(value)) return false;
  return (process.env.OTEL_CUSTOM_GTM_EMAILS ?? "").split(",").some(email =>
    validEmail(email) && timingSafeEqual(Buffer.from(value, "hex"), Buffer.from(accessDigest(email), "hex")));
}

type ReportView = "card" | "full" | "questions";
function reportView(value: string | null): ReportView | null {
  return value === "card" || value === "full" || value === "questions" ? value : null;
}
// These immutable snapshots are in a dedicated private storage bucket.
// The service credential never leaves the server, and downloads occur only after the email gate.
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
function accessPage(message = "", view: ReportView | null = null): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>Tokenpull | Evaluation report</title><style>body{background:#e8ddc6;color:#263a32;font:15px system-ui;margin:0;display:grid;place-items:center;min-height:100vh}main{width:min(420px,85vw);padding:28px;border:1px solid #b6a787;background:#f8f1e3;border-radius:10px}h1{font-size:24px}input,button{box-sizing:border-box;width:100%;font:inherit;padding:11px;margin-top:10px;border:1px solid #a89b7c;border-radius:5px}button{background:#263a32;color:white}small{display:block;margin-top:20px;color:#666}p{line-height:1.5}</style></head><body><main><h1>Tokenpull · Workforce reporting</h1><p>Evaluation dashboard. Enter your approved email address to continue.</p><form method="post" action="${PATH}" id="access">${view ? `<input type="hidden" name="report" value="${view}">` : ""}<label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" required maxlength="254"><button>Open report</button></form><p role="status">${message}</p><small>© 2026 Deric J. McHenry / Ello Cello LLC</small></main></body></html>`, { status: message ? 403 : 200, headers });
}

export async function GET(request: Request): Promise<Response> {
  const cookie = request.headers.get("cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
  const view = reportView(new URL(request.url).searchParams.get("report"));
  if (!validAccess(cookie)) return accessPage("", view);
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

export async function POST(request: Request): Promise<Response> {
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return accessPage("Invalid access request.");
  const size = Number(request.headers.get("content-length") ?? "0");
  if (size > 1024) return accessPage("Invalid access request.");
  const body = await request.text();
  if (body.length > 1024) return accessPage("Invalid access request.");
  const params = new URLSearchParams(body);
  const email = params.get("email");
  const view = reportView(params.get("report"));
  if (!email || !validEmail(email)) return accessPage("This email address is not approved for access.", view);
  const key = accessDigest(email);
  return new Response(null, {
    status: 303,
    headers: { ...headers, Location: view ? `${PATH}?report=${view}` : PATH, "Set-Cookie": `${COOKIE}=${key}; Path=${PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=604800` },
  });
}
