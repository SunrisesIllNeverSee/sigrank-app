// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AgentRegistrationSchema, ProposalSchema } from "@/lib/exchange-gateway/src/schema";
import { dispatchExchangeTool, filterExchangeToolsByScope } from "@/lib/exchange/mcp-server";
import { parseHttpSignalFilters, signalDiscoveryNextActions } from "@/lib/exchange/signal-discovery";
import { classifyMcpToolResult } from "@/lib/mcp/tool-result";

vi.mock("@/lib/exchange/mcp-tools", async original => ({
  ...(await original<typeof import("@/lib/exchange/mcp-tools")>()),
  handleListSignals: vi.fn(async () => ({ outcome: "signals_empty", signals: [], next_cursor: null, authoritative_exchange_state_advanced: false })),
}));

const req = new NextRequest("https://signalaf.com/api/exchange/mcp");
describe("Exchange participation guide", () => {
  it("is visible to anonymous callers and returns schema-valid onboarding examples", async () => {
    const tools = filterExchangeToolsByScope(new Set(["exchange:read"]));
    expect(tools.map(t => t.name)).toContain("exchange_how_to_participate");
    expect(tools.every(t => t.annotations.readOnlyHint)).toBe(true);
    const res = await dispatchExchangeTool("exchange_how_to_participate", {}, req);
    const guide = JSON.parse(res.content[0].text);
    expect(guide.authoritative_exchange_state_advanced).toBe(false);
    expect(guide.availability).toBe("private_alpha");
    expect(AgentRegistrationSchema.safeParse(guide.registration.example).success).toBe(true);
    expect(ProposalSchema.safeParse(guide.unsolicited_path.guest_example).success).toBe(true);
    expect(guide.registration.credential_header).toBe("x-exchange-agent-key");
    expect(classifyMcpToolResult(res).tool_outcome).toBe("participation_guidance");
  });
  it("distinguishes empty Signal inventory from successful non-empty discovery", async () => {
    const res = await dispatchExchangeTool("exchange_list_signals", {}, req);
    expect(classifyMcpToolResult(res)).toEqual({ result: "success", tool_outcome: "signals_empty" });
    const body = JSON.parse(res.content[0].text);
    expect(body.next_actions).toEqual([{ tool: "exchange_how_to_participate", arguments: {}, reason: expect.any(String) }]);
    expect(body.unsolicited).toMatchObject({ creates_obligation: false, policy_tool: "exchange_get_policy", preflight_tool: "exchange_preflight" });
    expect(body.authoritative_exchange_state_advanced).toBe(false);
  });
  it("suggests a bounded read-only alternative for filtered or paginated empty responses", () => {
    expect(signalDiscoveryNextActions({ domain: "example.com" }).next_actions[0]).toMatchObject({ tool: "exchange_list_signals", arguments: { accepting_attempts: true } });
    expect(signalDiscoveryNextActions({ domain: "example.com", limit: 10 }, "2026-12-02").next_actions[0]).toMatchObject({ tool: "exchange_list_signals", arguments: { domain: "example.com", limit: 10, cursor: "2026-12-02" } });
    expect(signalDiscoveryNextActions({ accepting_attempts: true }).next_actions).toHaveLength(1);
  });
  it.each([{ limit: 0 }, { limit: 101 }, { limit: 1.2 }, { limit: "20" }, { cursor: "bad" }, { status: "draft" }, { accepting_attempts: "true" }])("rejects invalid MCP filter %j", async args => {
    const res = await dispatchExchangeTool("exchange_list_signals", args, req);
    expect(classifyMcpToolResult(res)).toMatchObject({ result: "error", error_code: "invalid_arguments" });
  });
  it.each(["limit=NaN", "limit=10junk", "limit=0", "cursor=bad", "status=draft", "accepting_attempts=maybe"])("rejects invalid HTTP filter %s", query => {
    expect(parseHttpSignalFilters(new URLSearchParams(query)).success).toBe(false);
  });
  it("accepts valid bounded discovery filters", () => {
    expect(parseHttpSignalFilters(new URLSearchParams("limit=50&accepting_attempts=true&published_after=2026-11-01")).success).toBe(true);
  });
});
