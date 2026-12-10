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

function validAccess(value: string | null | undefined): boolean {
  const expected = process.env.OTEL_CUSTOM_GTM_ACCESS_SHA256;
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value) || !expected || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return timingSafeEqual(createHash("sha256").update(value).digest(), Buffer.from(expected, "hex"));
}

function accessPage(message = ""): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>Tokenpull | Evaluation report</title><style>body{background:#e8ddc6;color:#263a32;font:15px system-ui;margin:0;display:grid;place-items:center;min-height:100vh}main{width:min(420px,85vw);padding:28px;border:1px solid #b6a787;background:#f8f1e3;border-radius:10px}h1{font-size:24px}input,button{box-sizing:border-box;width:100%;font:inherit;padding:11px;margin-top:10px;border:1px solid #a89b7c;border-radius:5px}button{background:#263a32;color:white}small{display:block;margin-top:20px;color:#666}p{line-height:1.5}</style></head><body><main><h1>Tokenpull · Workforce reporting</h1><p>Private evaluation snapshot. Use the share link provided by SignalAF or enter its access code.</p><form method="post" action="${PATH}" id="access"><label for="code">Access code</label><input id="code" name="access" type="password" autocomplete="off" required maxlength="43"><button>Open report</button></form><p role="status">${message}</p><small>© 2026 Deric J. McHenry / Ello Cello LLC</small></main><script>const v=location.hash.slice(1);if(/^[A-Za-z0-9_-]{43}$/.test(v)){history.replaceState(null,'',location.pathname);document.getElementById('code').value=v;document.getElementById('access').submit()}</script></body></html>`, { status: message ? 403 : 200, headers });
}

export async function GET(request: Request): Promise<Response> {
  const cookie = request.headers.get("cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
  if (!validAccess(cookie)) return accessPage();
  const encoded = process.env.OTEL_CUSTOM_GTM_BROTLI;
  if (!encoded) return new Response("Report snapshot not configured.", { status: 503, headers });
  try {
    const html = brotliDecompressSync(Buffer.from(encoded, "base64"), { maxOutputLength: 1024 * 1024 }).toString("utf8");
    return new Response(html, { status: 200, headers });
  } catch {
    return new Response("Report snapshot unavailable.", { status: 503, headers });
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return accessPage("Invalid access request.");
  const size = Number(request.headers.get("content-length") ?? "0");
  if (size > 256) return accessPage("Invalid access request.");
  const body = await request.text();
  if (body.length > 256) return accessPage("Invalid access request.");
  const key = new URLSearchParams(body).get("access");
  if (!validAccess(key)) return accessPage("Invalid access code.");
  return new Response(null, {
    status: 303,
    headers: { ...headers, Location: PATH, "Set-Cookie": `${COOKIE}=${key}; Path=${PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=604800` },
  });
}
