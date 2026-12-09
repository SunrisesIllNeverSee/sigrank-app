// @vitest-environment node
/**
 * Unit tests for the registry pre-publish live gate. Fixtures only: nothing
 * here touches the network or production.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { claimsFromManifest, compareClaimsToLive, runGate, probeLive } from "../../scripts/mcp-registry-live-gate.mjs";

const root = resolve(__dirname, "..", "..");
const manifest = (n: string) => JSON.parse(readFileSync(resolve(root, `mcp-registry/${n}.server.json`), "utf8"));
const exchange = manifest("contribution-exchange");
const sigrank = manifest("sigrank");

const allVersions = (tools: string[]) =>
  Object.fromEntries(claimsFromManifest(exchange).protocolVersions.map((v: string) => [v, { negotiated: v, tools }]));

describe("compareClaimsToLive", () => {
  const claims = claimsFromManifest(exchange);
  it("passes when every era serves exactly the manifest tools", () => {
    expect(compareClaimsToLive(claims, allVersions(claims.tools))).toEqual([]);
  });
  it("flags a manifest tool the live server does not serve", () => {
    const p = compareClaimsToLive(claims, allVersions(claims.tools.filter((t: string) => t !== "exchange_discover_domain")));
    expect(p.join("\n")).toMatch(/not served live: exchange_discover_domain/);
  });
  it("flags live tools missing from the manifest (e.g. mutation tools leaking to anonymous)", () => {
    const p = compareClaimsToLive(claims, allVersions([...claims.tools, "exchange_propose"]));
    expect(p.join("\n")).toMatch(/missing from manifest: exchange_propose/);
  });
  it("flags an era that errors live (the old modern-era 400)", () => {
    const live = allVersions(claims.tools);
    live["2026-07-28"] = { error: "tools/list -> -32602 Unsupported protocol version" };
    expect(compareClaimsToLive(claims, live).join("\n")).toMatch(/2026-07-28 failed live/);
  });
  it("flags a version that negotiates down", () => {
    const live = allVersions(claims.tools);
    live["2025-11-25"] = { negotiated: "2025-06-18", tools: claims.tools };
    expect(compareClaimsToLive(claims, live).join("\n")).toMatch(/negotiated down to 2025-06-18/);
  });
  it("flags missing live result and inconsistent tool_count", () => {
    expect(compareClaimsToLive(claims, {}).length).toBe(claims.protocolVersions.length);
    expect(compareClaimsToLive({ ...claims, toolCount: 99 }, allVersions(claims.tools)).join("\n")).toMatch(/tool_count 99/);
  });
});

describe("server version lock (sigrank only)", () => {
  const sc = claimsFromManifest(sigrank);
  const live = (serverVersion?: string) =>
    Object.fromEntries(sc.protocolVersions.map((v: string) => [v, { negotiated: v, tools: sc.tools, ...(serverVersion ? { serverVersion } : {}) }]));
  it("passes when live serverInfo.version equals the manifest version", () => {
    expect(compareClaimsToLive(sc, live(sigrank.version))).toEqual([]);
  });
  it("flags a live server that reports a different version", () => {
    expect(compareClaimsToLive(sc, live("1.0.0")).join("\n")).toMatch(/manifest version 2\.0\.0 != live serverInfo\.version 1\.0\.0/);
  });
  it("does not lock the Exchange manifest, which has its own version line", () => {
    const ec = claimsFromManifest(exchange);
    expect(ec.versionLocked).toBe(false);
    const l = Object.fromEntries(ec.protocolVersions.map((v: string) => [v, { negotiated: v, tools: ec.tools, serverVersion: "1.0.0" }]));
    expect(compareClaimsToLive(ec, l)).toEqual([]);
  });
  it("probeLive reports serverInfo.version from initialize", async () => {
    const f = async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      const result = b.method === "initialize" ? { protocolVersion: b.params.protocolVersion, serverInfo: { version: "2.0.0" } } : b.method === "tools/list" ? { tools: [] } : undefined;
      return new Response(result ? JSON.stringify({ jsonrpc: "2.0", id: b.id, result }) : "", { status: result ? 200 : 202 });
    };
    expect(((await probeLive("https://signalaf.com/api/mcp", "2025-11-25", f as any)) as any).serverVersion).toBe("2.0.0");
  });
});

describe("runGate", () => {
  it("accepts a fully matching production for both manifests", async () => {
    const probe = async (url: string) => ({
      negotiated: undefined,
      tools: (url.endsWith("/api/mcp") ? sigrank : exchange)._meta["io.modelcontextprotocol.registry/publisher-provided"].tools,
    });
    expect(await runGate([sigrank, exchange], probe)).toEqual([]);
  });
  it("refuses when production lags the manifest (not yet deployed)", async () => {
    const probe = async () => ({ error: "tools/list -> -32602 Unsupported protocol version" });
    const problems = await runGate([exchange], probe);
    expect(problems.length).toBeGreaterThan(0);
  });
  it("refuses to probe a non-production host", async () => {
    const m = { ...exchange, remotes: [{ type: "streamable-http", url: "https://evil.example/api/mcp" }] };
    let called = false;
    const problems = await runGate([m], async () => { called = true; return { tools: [] }; });
    expect(called).toBe(false);
    expect(problems.join("\n")).toMatch(/non-production host/);
  });
});

describe("probeLive request shapes (mock fetch)", () => {
  const tools = [{ name: "a" }, { name: "b" }];
  const seen: Array<{ method: string; headers: Record<string, string>; body: any }> = [];
  const mockFetch = async (_u: string, init: any) => {
    const body = JSON.parse(init.body);
    seen.push({ method: body.method, headers: init.headers, body });
    const result =
      body.method === "initialize" ? { protocolVersion: body.params.protocolVersion }
      : body.method === "tools/list" ? { tools } : undefined;
    return new Response(result ? `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n` : "", { status: result ? 200 : 202 });
  };
  it("legacy era: initialize echoes version, then tools/list with the version header", async () => {
    seen.length = 0;
    const r = await probeLive("https://signalaf.com/api/x", "2025-11-25", mockFetch as any);
    expect(r).toEqual({ negotiated: "2025-11-25", tools: ["a", "b"] });
    expect(seen.map((s) => s.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(seen[2].headers["mcp-protocol-version"]).toBe("2025-11-25");
    expect(seen.every((s) => !("x-exchange-agent-key" in s.headers))).toBe(true);
  });
  it("stateless era: single tools/list with the per-request envelope and no initialize", async () => {
    seen.length = 0;
    const r = await probeLive("https://signalaf.com/api/x", "2026-07-28", mockFetch as any);
    expect(r).toEqual({ tools: ["a", "b"] });
    expect(seen.map((s) => s.method)).toEqual(["tools/list"]);
    expect(seen[0].body.params._meta["io.modelcontextprotocol/protocolVersion"]).toBe("2026-07-28");
  });
  it("refuses redirects: fetch is called with redirect manual and a 3xx is a reported error", async () => {
    const calls: any[] = [];
    const redirecting = async (_u: string, init: any) => {
      calls.push(init);
      return new Response(null, { status: 302, headers: { location: "https://evil.example/x" } });
    };
    for (const v of ["2025-06-18", "2026-07-28"]) {
      const r = await probeLive("https://signalaf.com/api/x", v, redirecting as any);
      expect(r.error).toMatch(/redirect refused/);
    }
    expect(calls.every((c) => c.redirect === "manual")).toBe(true);
  });
  it("network failure becomes a reported error, not a throw", async () => {
    const r = await probeLive("https://signalaf.com/api/x", "2025-06-18", (async () => { throw new Error("boom"); }) as any);
    expect(r.error).toMatch(/boom/);
  });
});

describe("publish workflow guards (static check of .github/workflows/mcp-registry-publish.yml)", () => {
  const wf = readFileSync(resolve(__dirname, "..", "..", ".github/workflows/mcp-registry-publish.yml"), "utf8");
  const step = (name: string) => {
    const i = wf.indexOf(`- name: ${name}`);
    expect(i, `step "${name}" exists`).toBeGreaterThan(-1);
    const next = wf.indexOf("\n      - name:", i + 1);
    return wf.slice(i, next === -1 ? undefined : next);
  };
  const job = (name: string) => {
    const i = wf.indexOf(`\n  ${name}:\n`);
    expect(i, `job "${name}" exists`).toBeGreaterThan(-1);
    const next = wf.slice(i + 1).search(/\n {2}[a-z_-]+:\n/);
    return wf.slice(i, next === -1 ? undefined : i + 1 + next);
  };
  it("validation and the dry run run in an ungated job (no Environment, no secret)", () => {
    const v = job("validate");
    expect(v).not.toMatch(/environment:/);
    expect(v).not.toMatch(/secrets\./);
    expect(v).toMatch(/- name: Validate server files/);
  });
  it("only the publish job enters the mcp-registry-publish Environment, after validate, for a real publish from main", () => {
    const p = job("publish");
    expect(p).toMatch(/needs: validate/);
    expect(p).toMatch(/if: \$\{\{ !inputs\.dry_run && inputs\.production_verified && github\.ref == 'refs\/heads\/main' \}\}/);
    expect(p).toMatch(/\n {4}environment: mcp-registry-publish\n/);
    expect(p).toMatch(/- name: Log in with the signalaf\.com domain key/);
    expect(p).toMatch(/- name: Publish\n/);
    expect(p).toMatch(/- name: Live production gate, strict[\s\S]*mcp-registry-live-gate\.mjs/);
    expect(p).not.toMatch(/continue-on-error/);
  });
  it("a real publish from a non-main ref, or without production_verified, fails the job", () => {
    expect(step("Refuse real publish from a non-main ref")).toMatch(/github\.ref != 'refs\/heads\/main'[\s\S]*exit 1/);
    expect(step("Refuse real publish without production_verified")).toMatch(/!inputs\.production_verified[\s\S]*exit 1/);
  });
  it("the live gate cannot fail soft on a real publish, and a dry-run failure is annotated", () => {
    expect(step("Live production gate (tools/list per protocol era vs manifest)")).toMatch(/continue-on-error: \$\{\{ inputs\.dry_run \}\}/);
    expect(step("Live production gate (tools/list per protocol era vs manifest)")).toMatch(/id: gate/);
    const warn = step("Report dry-run gate failure");
    expect(warn).toMatch(/inputs\.dry_run && steps\.gate\.outcome == 'failure'/);
    expect(warn).toMatch(/::warning/);
    expect(warn).toMatch(/GITHUB_STEP_SUMMARY/);
  });
});
