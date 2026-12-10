// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { brotliCompressSync } from "node:zlib";
import { GET, POST } from "../../app/otelcustomgtm/route";
const url = "https://signalaf.com/otelcustomgtm";
const email = "owner@example.com";
const html = "<!doctype html><title>Evaluation fixture</title>";
function setup() {
  vi.stubEnv("OTEL_CUSTOM_GTM_EMAILS", email);
  vi.stubEnv("OTEL_CUSTOM_GTM_BROTLI", brotliCompressSync(Buffer.from(html)).toString("base64"));
}
const post = (value: string) => POST(new Request(url, {method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({email:value})}));
afterEach(() => vi.unstubAllEnvs());
describe("approved email-only dashboard entry", () => {
  it("shows email entry and prevents indexing/caching", async () => {
    setup(); const res = await GET(new Request(url)); const page = await res.text();
    expect(page).not.toContain(html); expect(page).toContain('type="email"'); expect(page).not.toContain('type="password"');
    expect(res.headers.get("x-robots-tag")).toContain("noindex"); expect(res.headers.get("cache-control")).toContain("no-store");
  });
  it("rejects unapproved addresses and accepts normalized approved addresses", async () => {
    setup(); expect((await post("other@example.com")).status).toBe(403);
    const res=await post(" OWNER@EXAMPLE.COM "); expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/otelcustomgtm");
    expect(res.headers.get("set-cookie")).toContain("HttpOnly; Secure; SameSite=Lax");
  });
  it("serves the exact snapshot and denies revoked addresses", async () => {
    setup();const res=await post(email);const cookie=res.headers.get("set-cookie")!.split(";")[0];
    expect(await (await GET(new Request(url,{headers:{cookie}}))).text()).toBe(html);
    vi.stubEnv("OTEL_CUSTOM_GTM_EMAILS","other@example.com");
    expect(await (await GET(new Request(url,{headers:{cookie}}))).text()).not.toContain(html);
  });
  it("fails closed when configuration is missing or corrupted", async () => {
    setup();const res=await post(email);const cookie=res.headers.get("set-cookie")!.split(";")[0];
    vi.stubEnv("OTEL_CUSTOM_GTM_BROTLI","invalid");
    expect((await GET(new Request(url,{headers:{cookie}}))).status).toBe(503);
    vi.stubEnv("OTEL_CUSTOM_GTM_EMAILS","");
    expect((await post(email)).status).toBe(403);
  });
});

describe("individual report navigation", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("does not fetch private reports before approved email entry and preserves the destination", async () => {
    setup();
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const view of ["card", "full", "questions"]) {
      const target = url + "?report=" + view;
      const page = await (await GET(new Request(target))).text();
      expect(page).toContain('name="report" value="' + view + '"');
      const entered = await POST(new Request(url,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({email,report:view})}));
      expect(entered.headers.get("location")).toBe("/otelcustomgtm?report="+view);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("fetches only the allowlisted private report and rejects altered bytes", async () => {
    setup();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://storage.example.com");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-fixture");
    const fetcher = vi.fn(async () => new Response("altered report"));
    vi.stubGlobal("fetch", fetcher);
    const entered = await post(email);
    const cookie = entered.headers.get("set-cookie")!.split(";")[0];
    for (const [view,filename] of [["card","weekly-card.html"],["full","full-report.html"],["questions","questions.html"]]) {
      const result = await GET(new Request(url+"?report="+view,{headers:{cookie}}));
      expect(result.status).toBe(503);
      expect(fetcher).toHaveBeenLastCalledWith(new URL("https://storage.example.com/storage/v1/object/authenticated/otel-evaluation-reports/"+filename), expect.objectContaining({cache:"no-store",redirect:"error",headers:{apikey:"test-fixture",Authorization:"Bearer test-fixture"}}));
      expect(await result.text()).not.toContain("altered report");
    }
    vi.stubEnv("OTEL_CUSTOM_GTM_EMAILS", "revoked@example.com");
    fetcher.mockClear();
    await GET(new Request(url+"?report=card",{headers:{cookie}}));
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects unknown report destinations and fails closed for missing storage configuration", async () => {
    setup();
    const entered = await POST(new Request(url,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({email,report:"https://example.com"})}));
    expect(entered.headers.get("location")).toBe("/otelcustomgtm");
    const cookie = entered.headers.get("set-cookie")!.split(";")[0];
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY","");
    expect((await GET(new Request(url+"?report=card",{headers:{cookie}}))).status).toBe(503);
  });
});

it("adds the questions link once alongside the existing reports", async () => {
  setup();
  const anchor = '<a href="/otelcustomgtm?report=full">Full report <span>↗</span></a>';
  vi.stubEnv("OTEL_CUSTOM_GTM_BROTLI", brotliCompressSync(Buffer.from(anchor)).toString("base64"));
  const entered = await post(email);
  const cookie = entered.headers.get("set-cookie")!.split(";")[0];
  const response = await GET(new Request(url,{headers:{cookie}}));
  const body = await response.text();
  expect(body).toContain(anchor);
  expect(body.match(/href="\/otelcustomgtm\?report=questions"/g)).toHaveLength(1);
});
