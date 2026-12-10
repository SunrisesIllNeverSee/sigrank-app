// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { brotliCompressSync } from "node:zlib";
import { GET, POST } from "../../app/otelcustomgtm/route";

const url = "https://signalaf.com/otelcustomgtm";
const key = "a".repeat(43);
const html = "<!doctype html><title>Private fixture</title>";
function setup() {
  vi.stubEnv("OTEL_CUSTOM_GTM_ACCESS_SHA256", createHash("sha256").update(key).digest("hex"));
  vi.stubEnv("OTEL_CUSTOM_GTM_BROTLI", brotliCompressSync(Buffer.from(html)).toString("base64"));
}
afterEach(() => vi.unstubAllEnvs());
describe("private workforce report", () => {
  it("never serves the snapshot without access and prevents indexing/caching", async () => {
    setup();
    const res = await GET(new Request(url));
    expect(await res.text()).not.toContain(html);
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
  it("requires correct access and exchanges it for a scoped secure cookie", async () => {
    setup();
    const post = (access: string) => POST(new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({access}) }));
    expect((await post("b".repeat(43))).status).toBe(403);
    const res = await post(key);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/otelcustomgtm");
    expect(res.headers.get("set-cookie")).toContain("HttpOnly; Secure; SameSite=Lax");
  });
  it("serves the exact snapshot with the correct cookie", async () => {
    setup();
    const res = await GET(new Request(url, {headers: {cookie: "otel_gtm_access=" + key}}));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(html);
  });
  it("fails closed when config is absent or invalid", async () => {
    setup();
    vi.stubEnv("OTEL_CUSTOM_GTM_BROTLI", "invalid");
    expect((await GET(new Request(url, {headers: {cookie: "otel_gtm_access=" + key}}))).status).toBe(503);
    vi.stubEnv("OTEL_CUSTOM_GTM_ACCESS_SHA256", "");
    expect(await (await GET(new Request(url, {headers: {cookie: "otel_gtm_access=" + key}}))).text()).not.toContain(html);
  });
});
