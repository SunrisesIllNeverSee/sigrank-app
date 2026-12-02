// @vitest-environment node
/**
 * Correction round 2026-12-02 (GPT conditional acceptance), recorder-level and
 * SigRank-route checks:
 *   item 1  server/discover successes are their own operation (server_discover);
 *           legacy initialize / tools_list keep their meaning.
 *   item 2  the recorder writes the host bucket into Supabase metadata, so the
 *           monitor can select the same population on both sides; probe
 *           discovery (incl. server_discover) is excluded from PostHog exactly
 *           as the Supabase filter assumes.
 *   item 6  served-but-unadvertised versions get their own attribution bucket,
 *           from one version list (lib/mcp/contract.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test-double.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-double-service-role";
  return {
    inserts: [] as Array<Record<string, unknown>>,
    capture: vi.fn(async (_id: string, _event: string, _props: Record<string, unknown>) => {}),
  };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({
      insert: async (row: Record<string, unknown>) => { h.inserts.push(row); return { error: null }; },
    }),
  }),
}));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: h.capture }));

import { recordMcpCall, bucketProtocolVersion, DISCOVERY_OPERATIONS } from "@/lib/exchange/mcp-observability";
import { attributeClient, bucketProtocolRevision, PROTOCOL_REVISIONS } from "@/lib/mcp/client-attribution";
import {
  MCP_ADVERTISED_PROTOCOL_VERSIONS,
  MCP_SERVED_PROTOCOL_VERSIONS,
  MCP_SERVED_UNADVERTISED_PROTOCOL_VERSIONS,
} from "@/lib/mcp/contract";

beforeEach(() => { h.inserts.length = 0; h.capture.mockClear(); });

const base = { server_id: "sigrank" as const, transport: "remote_mcp" as const, result: "success" as const };

describe("item 1: server_discover is a separate operation", () => {
  it("is recorded under its own operation name, never initialize/tools_list", async () => {
    await recordMcpCall({ ...base, operation: "server_discover", protocol_version: "2026-07-28", host: "signalaf.com", user_agent: "MyAgent/1.0" });
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0].operation).toBe("server_discover");
    expect((h.inserts[0].metadata as Record<string, unknown>).protocol_version).toBe("2026-07-28");
  });
  it("is a discovery operation: probe server_discover stays out of PostHog like probe initialize/tools_list", async () => {
    expect(DISCOVERY_OPERATIONS).toEqual(["initialize", "tools_list", "server_discover"]);
    for (const operation of DISCOVERY_OPERATIONS) {
      h.capture.mockClear();
      await recordMcpCall({ ...base, operation, user_agent: "Googlebot/2.1", host: "signalaf.com" });
      expect(h.capture).not.toHaveBeenCalled();
    }
    // A probe tools_call is still exported (unchanged historical semantics).
    await recordMcpCall({ ...base, operation: "tools_call", user_agent: "Googlebot/2.1", host: "signalaf.com" });
    expect(h.capture).toHaveBeenCalledTimes(1);
  });
});

describe("item 2: host bucket is persisted for population matching", () => {
  it("writes the same host to Supabase metadata and PostHog", async () => {
    await recordMcpCall({ ...base, operation: "tools_call", host: "www.signalaf.com", user_agent: "MyAgent/1.0" });
    expect((h.inserts[0].metadata as Record<string, unknown>).host).toBe("www.signalaf.com");
    expect(h.capture.mock.calls[0][2].host).toBe("www.signalaf.com");
  });
  it("an absent host is absent on both sides (null), which the monitor counts on both sides", async () => {
    await recordMcpCall({ ...base, operation: "tools_call", user_agent: "MyAgent/1.0" });
    expect((h.inserts[0].metadata as Record<string, unknown>).host).toBeNull();
    expect(h.capture.mock.calls[0][2].host).toBeNull();
  });
  it("caller metadata cannot override the host bucket", async () => {
    await recordMcpCall({ ...base, operation: "tools_call", host: "preview", metadata: { host: "signalaf.com" }, user_agent: "MyAgent/1.0" });
    expect((h.inserts[0].metadata as Record<string, unknown>).host).toBe("preview");
  });
});

describe("item 6: served-but-unadvertised versions are attributed; one version list", () => {
  it("2024-era versions the SDK serves get their own bucket, not 'other'", () => {
    for (const v of MCP_SERVED_UNADVERTISED_PROTOCOL_VERSIONS) {
      expect(bucketProtocolRevision(v)).toBe(v);
      expect(bucketProtocolVersion(v)).toBe(v);
      expect(attributeClient({ protocolVersion: v, userAgent: "curl/8", result: "success" }).protocol_revision).toBe(v);
    }
    expect(bucketProtocolRevision("2099-01-01")).toBe("other");
    expect(bucketProtocolRevision(undefined)).toBe("unspecified");
  });
  it("attribution and recorder buckets come from the contract's served list (no duplicate lists)", () => {
    expect(PROTOCOL_REVISIONS).toBe(MCP_SERVED_PROTOCOL_VERSIONS);
    expect(bucketProtocolVersion).toBe(bucketProtocolRevision);
    expect([...MCP_SERVED_PROTOCOL_VERSIONS].sort()).toEqual(
      [...MCP_ADVERTISED_PROTOCOL_VERSIONS, ...MCP_SERVED_UNADVERTISED_PROTOCOL_VERSIONS].sort(),
    );
  });
  it("no other module keeps a hand-written protocol version list", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(__dirname, "..", "..");
    for (const f of ["lib/mcp/client-attribution.ts", "lib/exchange/mcp-observability.ts"]) {
      const src = readFileSync(join(root, f), "utf8");
      expect(src, f).not.toMatch(/\[\s*"20\d\d-\d\d-\d\d"\s*,\s*"20\d\d-\d\d-\d\d"/);
    }
  });
});
