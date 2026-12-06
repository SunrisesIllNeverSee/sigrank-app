// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
const state = vi.hoisted(() => ({
  session: null as null | { operatorId: string; codename: string },
  device: null as null | Record<string, unknown>,
  valid: false,
  service: true,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/infra/supabase/auth-server", () => ({ getSessionOperator: vi.fn(async () => state.session) }));
vi.mock("@/lib/ingest/signature", () => ({ verifySignature: vi.fn(() => state.valid) }));
vi.mock("@/lib/infra/supabase/server", () => ({
  getSupabaseService: () => state.service ? {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.device, error: null }) }) }) }),
  } : null,
}));
import { resolveAuth, requireSession } from "@/lib/infra/api-auth";
const request = (headers?: Record<string, string>) => new NextRequest("https://signalaf.com/api/v1/challenges", { headers });

describe("write authentication identity boundaries", () => {
  beforeEach(() => { state.session = null; state.device = null; state.valid = false; state.service = true; });
  it("rejects anonymous, body-asserted identities and arbitrary bearer tokens", async () => {
    for (const req of [request(), request({ authorization: "Bearer invalid-test-token" })]) {
      expect(await resolveAuth(req, { operator_codename: "someone-else" })).toMatchObject({ ok: false, status: 401 });
    }
    expect(await requireSession()).toMatchObject({ ok: false, status: 401 });
  });
  it("resolves ownership from the verified session, not the payload", async () => {
    state.session = { operatorId: "owner-a", codename: "owner" };
    expect(await resolveAuth(request(), { operator_id: "owner-b", operator_codename: "other" }))
      .toMatchObject({ ok: true, method: "session", operatorId: "owner-a", codename: "owner" });
  });
  it("does not fall back to a session when a supplied signature is invalid", async () => {
    state.session = { operatorId: "owner-a", codename: "owner" };
    const req = request({ "x-agent-signature": "invalid-test-signature" });
    expect(await resolveAuth(req, {})).toMatchObject({ ok: false, status: 401 });
    state.device = { device_id: "device-a", operator_id: "owner-a", agent_public_key: "public-test-key", trust_status: "trusted" };
    expect(await resolveAuth(req, { device_id: "device-a" })).toMatchObject({ ok: false, status: 401 });
  });
  it("rejects revoked devices even with a valid signature result", async () => {
    state.valid = true;
    state.device = { device_id: "device-a", operator_id: "owner-a", trust_status: "revoked" };
    expect(await resolveAuth(request({ "x-agent-signature": "test-signature" }), { device_id: "device-a" }))
      .toMatchObject({ ok: false, status: 401 });
  });
  it("binds a valid signature to the enrolled device owner", async () => {
    state.valid = true;
    state.device = { device_id: "device-a", operator_id: "owner-a", agent_public_key: "public-test-key", trust_status: "trusted", operators: { codename: "owner" } };
    expect(await resolveAuth(request({ "x-agent-signature": "test-signature" }), { device_id: "device-a", operator_id: "owner-b" }))
      .toMatchObject({ ok: true, method: "signature", operatorId: "owner-a", codename: "owner", deviceId: "device-a" });
    expect(await requireSession()).toMatchObject({ ok: false, status: 401 });
  });
});
