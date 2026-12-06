// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextFetchEvent } from "next/server";

vi.mock("@/lib/infra/posthog/server", () => ({
  captureServer: vi.fn(async () => {}),
}));

const domain = "d698deaf-623c-4e2a-81da-86d9b28d6e76";
function event() {
  const jobs: Promise<unknown>[] = [];
  return {
    value: { waitUntil: (job: Promise<unknown>) => { jobs.push(job); } } as NextFetchEvent,
    async flush() { for (let i = 0; i < jobs.length; i++) await jobs[i]; },
  };
}
function request(path: string, init?: ConstructorParameters<typeof NextRequest>[1], host = "signalaf.com") {
  return new NextRequest(`https://${host}${path}`, init);
}
async function setup(configured: boolean) {
  vi.resetModules();
  vi.stubEnv("ORA_INGEST_KEY", configured ? "test-not-a-real-key" : "");
  vi.stubEnv("ORA_SALT", configured ? "test-salt" : "");
  vi.stubEnv("ORA_DOMAIN_ID", domain);
  vi.stubEnv("ORA_POLICY_URL", "https://edge.ora.ai/v1/policy");
  vi.stubEnv("ORA_INGEST_URL", "https://ingest.ora.ai/v1/events");
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith("https://edge.ora.ai/")) return Response.json({
      schemaVersion: 1, mode: "autopilot", ttlSeconds: 3600,
      artifacts: [{ path: "/llms.txt", action: "block" }],
      reporting: { requestOnly: true },
    });
    if (url.startsWith("https://ingest.ora.ai/")) return Response.json({ accepted: 1 }, { status: 202 });
    throw new Error("Unexpected network call");
  });
  vi.stubGlobal("fetch", fetch);
  return { ...(await import("@/agent-front")), ...(await import("@/proxy")), fetch };
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("Ora Agent Front installation", () => {
  it("is inert without all production credentials; status contains no secrets", async () => {
    const { handleAgentFront, fetch } = await setup(false);
    const e = event();
    const status = await handleAgentFront(request("/__ora/status"), e.value);
    expect(await status!.json()).toMatchObject({ reporting: false, servingEnabled: false, domainId: domain });
    expect(await handleAgentFront(request("/"), e.value)).toBeNull();
    await e.flush();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reports known public requests, with no query, referer path, cookies or visitor credentials", async () => {
    const { handleAgentFront, fetch } = await setup(true);
    const e = event();
    const req = request("/contact?token=secret-query", { headers: { cookie: "session=private", authorization: "Bearer private", referer: "https://example.com/private/path?secret=1", "user-agent": "test-agent" } });
    expect(await handleAgentFront(req, e.value)).toBeNull();
    await e.flush();
    const sent = fetch.mock.calls.find(([url]) => url.startsWith("https://ingest.ora.ai/"));
    expect(sent).toBeDefined();
    const body = JSON.parse(String(sent![1]!.body));
    expect(body).toMatchObject({ path: "/contact", host: "signalaf.com", referer: "https://example.com" });
    expect(body).not.toHaveProperty("query");
    expect(JSON.stringify(body)).not.toMatch(/secret-query|session=private|Bearer private|private\/path/);
    expect(body.vh).toMatch(/^[a-f0-9]{64}$/);
  });
  it("does not report private, unknown, prefetch or write requests", async () => {
    const { handleAgentFront, fetch } = await setup(true);
    const e = event();
    for (const path of ["/me", "/settings", "/login", "/auth/callback", "/user/private", "/api/mcp", "/not-a-known-route"]) {
      expect(await handleAgentFront(request(path), e.value)).toBeNull();
    }
    await handleAgentFront(request("/", { method: "POST" }), e.value);
    await handleAgentFront(request("/", { headers: { purpose: "prefetch" } }), e.value);
    await e.flush();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("leaves native discovery and homepage responses intact even if portal requests serving", async () => {
    const { proxy, fetch } = await setup(true);
    const e = event();
    const homepage = await proxy(request("/", { headers: { accept: "text/markdown" } }), e.value);
    expect(homepage.headers.get("content-type")).toContain("text/markdown");
    await e.flush();
    const discovery = await proxy(request("/llms.txt"), e.value);
    expect(discovery.headers.get("x-middleware-next")).toBe("1");
    const status = await proxy(request("/__ora/status"), e.value);
    expect(await status.json()).toMatchObject({ reporting: true, domainId: domain, mode: "autopilot", servingEnabled: false });
    await e.flush();
    expect(fetch.mock.calls.every(([url]) => url.startsWith("https://edge.ora.ai/") || url.startsWith("https://ingest.ora.ai/"))).toBe(true);
  });
});
