// @vitest-environment node
/**
 * Reading an attempt without an agent key. Attempts made with a key are only
 * visible to that key, so a keyless miss must say a key is needed (without
 * saying whether the attempt exists), while a keyed miss stays "not found".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({ actorKey: undefined as string | undefined }));

vi.mock("@/lib/exchange/signal-server", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/signal-server")>()),
  getAttempt: vi.fn(async () => null),
  getVerification: vi.fn(async () => null),
}));
vi.mock("@/lib/infra/distributed-rate-limit", async (orig) => ({
  ...(await orig<typeof import("@/lib/infra/distributed-rate-limit")>()),
  checkDistributedRateLimit: vi.fn(async () => ({ ok: true, limit: 100, remaining: 99, retryAfter: 0, resetAt: Date.now() + 60_000 })),
}));

vi.mock("@/lib/exchange/mcp-tools", async (orig) => {
  const real = await orig<typeof import("@/lib/exchange/mcp-tools")>();
  return {
    ...real,
    resolveValidatedActor: async (...a: Parameters<typeof real.resolveValidatedActor>) =>
      h.actorKey ? { ok: true, actorId: "actor:abc", actorKey: h.actorKey } : real.resolveValidatedActor(...a),
  };
});

delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

import { handleGetAttempt, ATTEMPT_AUTH_REQUIRED } from "@/lib/exchange/mcp-tools";
import { GET as getAttemptRoute } from "@/app/api/exchange/signals/[signal_id]/attempts/[attempt_id]/route";
import { GET as getVerificationRoute } from "@/app/api/exchange/signals/[signal_id]/attempts/[attempt_id]/verification/route";

const params = Promise.resolve({ signal_id: "sig-1", attempt_id: "att_1" });
const req = (url: string) => new NextRequest(url, { headers: { "x-forwarded-for": "203.0.113.7" } });

describe("keyless attempt reads", () => {
  beforeEach(() => { h.actorKey = undefined; });

  it("MCP exchange_get_attempt returns auth_required, not not_found", async () => {
    const out = await handleGetAttempt(req("https://signalaf.com/api/exchange/mcp"), { signal_id: "sig-1", attempt_id: "att_1" });
    expect(out.outcome).toBe("auth_required");
    expect(out.message).toBe(ATTEMPT_AUTH_REQUIRED.message);
    expect(out.attempt_id).toBe("att_1");
  });

  it("HTTP attempt detail returns 401 with the key guidance", async () => {
    const res = await getAttemptRoute(req("https://signalaf.com/api/exchange/signals/sig-1/attempts/att_1"), { params });
    expect(res.status).toBe(401);
    expect((await res.json()).outcome).toBe("auth_required");
  });

  it("HTTP verification read returns 401 with the key guidance", async () => {
    const res = await getVerificationRoute(req("https://signalaf.com/api/exchange/signals/sig-1/attempts/att_1/verification"), { params });
    expect(res.status).toBe(401);
    expect((await res.json()).outcome).toBe("auth_required");
  });

  it("a keyed miss is still a plain 404", async () => {
    h.actorKey = "k";
    const res = await getAttemptRoute(req("https://signalaf.com/api/exchange/signals/sig-1/attempts/att_1"), { params });
    expect(res.status).toBe(404);
  });
});
