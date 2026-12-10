// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { brotliCompressSync } from "node:zlib";
import { GET } from "../../app/otelcustomgtm/route";
const url = "https://signalaf.com/otelcustomgtm";
const html = "<!doctype html><title>Evaluation fixture</title>";
function setup() {
  vi.stubEnv("OTEL_CUSTOM_GTM_BROTLI", brotliCompressSync(Buffer.from(html)).toString("base64"));
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("public, non-indexed workforce dashboard", () => {
  it("serves the dashboard without email, password or cookie", async () => {
    setup();
    vi.stubEnv("OTEL_CUSTOM_GTM_EMAILS", "");
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(html);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it("does not depend on previously issued access cookies", async () => {
    setup();
    expect(await (await GET(new Request(url,{headers:{cookie:"otel_gtm_access=invalid"}}))).text()).toBe(html);
  });
  it("fails closed when dashboard configuration is missing or corrupted", async () => {
    for (const encoded of ["", "invalid"]) {
      vi.stubEnv("OTEL_CUSTOM_GTM_BROTLI",encoded);
      expect((await GET(new Request(url))).status).toBe(503);
    }
  });
  it("fetches the three allowlisted snapshots without a cookie and rejects altered content", async () => {
    setup();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://storage.example.com");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-fixture");
    const fetcher = vi.fn(async () => new Response("altered report"));
    vi.stubGlobal("fetch", fetcher);
    for (const [view,filename] of [["card","weekly-card.html"],["full","full-report.html"],["questions","questions.html"]]) {
      const result = await GET(new Request(url+"?report="+view));
      expect(result.status).toBe(503);
      expect(fetcher).toHaveBeenLastCalledWith(new URL("https://storage.example.com/storage/v1/object/authenticated/otel-evaluation-reports/"+filename), expect.objectContaining({cache:"no-store",redirect:"error",headers:{apikey:"test-fixture",Authorization:"Bearer test-fixture"}}));
      expect(await result.text()).not.toContain("altered report");
      expect(result.headers.get("x-robots-tag")).toContain("noindex");
    }
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("never fetches unknown report paths and fails closed if storage is unavailable", async () => {
    setup();
    const fetcher = vi.fn();
    vi.stubGlobal("fetch",fetcher);
    expect(await (await GET(new Request(url+"?report=../../other"))).text()).toBe(html);
    expect(fetcher).not.toHaveBeenCalled();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY","");
    expect((await GET(new Request(url+"?report=card"))).status).toBe(503);
  });
  it("preserves all three report links", async () => {
    const anchor = '<a href="/otelcustomgtm?report=card">Report card</a><a href="/otelcustomgtm?report=full">Full report <span>↗</span></a>';
    vi.stubEnv("OTEL_CUSTOM_GTM_BROTLI",brotliCompressSync(Buffer.from(anchor)).toString("base64"));
    const body = await (await GET(new Request(url))).text();
    expect(body).toContain(anchor);
    expect(body.match(/href="\/otelcustomgtm\?report=questions"/g)).toHaveLength(1);
  });
});
