// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const io = vi.hoisted(() => ({
  fetchPostHogCounts: vi.fn(),
  countSupabaseRows: vi.fn(),
  loadState: vi.fn(),
  saveState: vi.fn(async () => true),
  deliverAlert: vi.fn(async () => ({ email: true, posthog: true })),
}));
vi.mock("@/lib/exchange/mcp-persistence-io", async () => {
  const actual = await vi.importActual<typeof import("@/lib/exchange/mcp-persistence-io")>("@/lib/exchange/mcp-persistence-io");
  return { ...actual, ...io, getDb: () => ({}) };
});

import { GET } from "@/app/api/cron/mcp-persistence-check/route";

const req = (auth?: string) => new Request("http://x/api/cron/mcp-persistence-check", { headers: auth ? { authorization: auth } : {} });
const closed = { open: false, incidentKey: null, openedAtMs: null, lastAlertAtMs: null };

function phAll(n: number) {
  // every hour in range reports n events for both servers
  return {
    calls: new Proxy(new Map(), { get: (t, p) => (p === "get" ? () => n : (t as never)[p as never]) }),
    failures: new Map(),
  };
}

describe("cron route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = "s3cret";
    io.loadState.mockResolvedValue(closed);
  });

  it("rejects missing/incorrect auth and unset secret", async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer nope"))).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await GET(req("Bearer s3cret"))).status).toBe(500);
  });

  it("incident replay: posthog normal, supabase 0 -> alert delivered and state opened", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phAll(1500));
    io.countSupabaseRows.mockResolvedValue(0);
    const res = await GET(req("Bearer s3cret"));
    const body = await res.json();
    expect(body.servers.sigrank.action).toBe("alert");
    expect(io.deliverAlert).toHaveBeenCalledTimes(2);
    expect(io.saveState).toHaveBeenCalled();
  });

  it("legitimate inactivity: no alert, nothing delivered", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phAll(1));
    io.countSupabaseRows.mockResolvedValue(0);
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.action).toBe("none");
    expect(io.deliverAlert).not.toHaveBeenCalled();
  });

  it("supabase unreachable and state unavailable still alerts (fail open)", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phAll(1500));
    io.countSupabaseRows.mockResolvedValue(null);
    io.loadState.mockResolvedValue("unavailable");
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.action).toBe("alert");
    expect(body.servers.sigrank.stateAvailable).toBe(false);
  });

  it("open incident is not re-alerted", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phAll(1500));
    io.countSupabaseRows.mockResolvedValue(0);
    io.loadState.mockResolvedValue({ open: true, incidentKey: "k", openedAtMs: 1, lastAlertAtMs: 1 });
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.action).toBe("none");
    expect(io.deliverAlert).not.toHaveBeenCalled();
  });

  it("no PostHog key: degraded mode, zero with no baseline does not alert", async () => {
    io.fetchPostHogCounts.mockResolvedValue(null);
    io.countSupabaseRows.mockResolvedValue(0);
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.posthogReader).toBe(false);
    expect(body.servers.sigrank.action).toBe("none");
  });
});
