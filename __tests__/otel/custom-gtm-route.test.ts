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
  it("keeps both views behind the gate and preserves the requested report on entry", async () => {
    setup();
    const card = "<!doctype html><title>Weekly card fixture</title>";
    const full = "<!doctype html><title>Full report fixture</title>";
    vi.stubEnv("OTEL_CUSTOM_GTM_CARD_BROTLI", brotliCompressSync(Buffer.from(card)).toString("base64"));
    vi.stubEnv("OTEL_CUSTOM_GTM_FULL_BROTLI", brotliCompressSync(Buffer.from(full)).toString("base64"));
    for (const [view, expected] of [["card",card],["full",full]]) {
      const target = url + "?report=" + view;
      const page = await (await GET(new Request(target))).text();
      expect(page).toContain('name="report" value="' + view + '"');
      expect(page).not.toContain(expected);
      const entered = await POST(new Request(url,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({email,report:view})}));
      expect(entered.headers.get("location")).toBe("/otelcustomgtm?report="+view);
      const cookie = entered.headers.get("set-cookie")!.split(";")[0];
      const response = await GET(new Request(target,{headers:{cookie}}));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(expected);
      expect(response.headers.get("x-robots-tag")).toContain("noindex");
    }
  });
  it("rejects unknown report destinations and fails closed for an absent report", async () => {
    setup();
    const entered = await POST(new Request(url,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({email,report:"https://example.com"})}));
    expect(entered.headers.get("location")).toBe("/otelcustomgtm");
    const cookie = entered.headers.get("set-cookie")!.split(";")[0];
    vi.stubEnv("OTEL_CUSTOM_GTM_CARD_BROTLI","");
    expect((await GET(new Request(url+"?report=card",{headers:{cookie}}))).status).toBe(503);
  });
});
