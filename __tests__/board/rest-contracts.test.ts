// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/mcp/tools", () => ({ REMOTE_TOOL_COUNT: 16 }));
import { GET as openapi } from "@/app/openapi.json/route";
import { GET as catalog, HEAD as catalogHead } from "@/app/.well-known/api-catalog/route";

describe("REST contracts", () => {
  it("describes actual history envelope and signed snapshot inputs/status", async () => {
    const spec = await (await openapi()).json();
    expect(spec.paths["/operators/{codename}/history"].get.responses[200].content["application/json"].schema.$ref).toBe("#/components/schemas/OperatorHistory");
    expect(spec.components.schemas.Snapshot.required).toContain("device_id");
    expect(spec.components.schemas.Snapshot.required).toContain("raw_telemetry");
    expect(spec.components.schemas.Snapshot.additionalProperties).toBe(false);
    expect(spec.paths["/snapshots"].post.responses[202]).toBeDefined();
    expect(spec.paths["/snapshots"].post.responses[200]).toBeUndefined();
    expect(spec.paths["/ingest-paste"].post["x-browser-session-required"]).toBe(true);
  });
  it("declares the Idempotency-Key header on the compare-bump POST", async () => {
    const spec = await (await openapi()).json();
    const op = spec.paths["/stats/compare-bump"].post;
    const header = op.parameters.find((p: { name: string; in: string }) => p.name === "Idempotency-Key" && p.in === "header");
    expect(header).toBeDefined();
    expect(header.schema.type).toBe("string");
    expect(op.responses[409]).toBeDefined();
    expect(op.responses[503]).toBeDefined();
  });
  it("serves a pure RFC 9264 Linkset representation for RFC 9727 discovery", async () => {
    const response = await catalog(new Request("https://signalaf.com/.well-known/api-catalog", { headers: { Accept: "application/linkset+json" } }));
    expect(response.headers.get("content-type")).toContain("application/linkset+json");
    expect(response.headers.get("vary")).toBe("Accept");
    const result = await response.json();
    expect(Object.keys(result)).toEqual(["linkset"]);
    for (const context of result.linkset) {
      expect(new URL(context.anchor).protocol).toBe("https:");
      for (const [relation, links] of Object.entries(context)) {
        if (relation === "anchor") continue;
        expect(Array.isArray(links)).toBe(true);
        for (const link of links as { href: string }[]) expect(new URL(link.href).protocol).toBe("https:");
      }
    }
    const legacy = await (await catalog(new Request("https://signalaf.com", { headers: { Accept: "application/linkset+json;q=0" } }))).json();
    expect(legacy.endpoints).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "/api/v1/submissions", description: expect.stringContaining("public corpus") }),
      expect.objectContaining({ path: "/api/v1/snapshots", description: expect.stringContaining("signed by an enrolled device") }),
    ]));
    expect(legacy.linkset).toBeDefined();
    const preferredJson = await catalog(new Request("https://signalaf.com", { headers: { Accept: "application/json;q=1,application/linkset+json;q=0.2" } }));
    expect(preferredJson.headers.get("content-type")).toBe("application/json");
    const head = await catalogHead(new Request("https://signalaf.com/.well-known/api-catalog", { method: "HEAD" }));
    expect(head.headers.get("link")).toContain('rel="api-catalog"');
    expect(await head.text()).toBe("");
  });
});
