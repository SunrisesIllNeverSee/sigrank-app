// @vitest-environment node
/**
 * Route-level activation behaviour over an in-memory database: starter label
 * authority, requirement mirrors through publish/list/republish, the validate
 * route, Steward-only traffic classification, and filter input handling.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const rl = vi.hoisted(() => ({ ok: true, ipOk: true }));
vi.mock("@supabase/supabase-js", async () => {
  const { memoryDb } = await import("./helpers/memory-db");
  return { createClient: () => ({ from: memoryDb.from, rpc: memoryDb.rpc }) };
});
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: vi.fn(async () => {}), captureExceptionServer: vi.fn(async () => {}) }));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(async (key: string[]) => {
    const ok = key[0] === "signal-validate-ip" ? rl.ipOk : key[0] === "signal-validate" ? rl.ok : true;
    return ok ? { ok: true, retryAfter: 0, limit: 120, remaining: 100, reset: 60 } : { ok: false, retryAfter: 30, limit: 1, remaining: 0, reset: 30 };
  }),
  distributedRateLimitHeaders: () => ({}),
}));
vi.mock("@/lib/exchange/rate-limit", () => ({ rateLimitAllowAsync: vi.fn(async () => true) }));
vi.mock("@/lib/flags", () => ({ agentEmailNotificationsEnabled: vi.fn(async () => false) }));
vi.mock("@/lib/exchange/server", async (orig) => ({ ...(await orig<typeof import("@/lib/exchange/server")>()), logEncounter: vi.fn(async () => {}) }));

import { memoryDb } from "./helpers/memory-db";
import { hashSecret } from "@/lib/exchange/server";
import { POST as createRoute, GET as listRoute } from "@/app/api/exchange/signals/route";
import { POST as publishRoute } from "@/app/api/exchange/signals/[signal_id]/publish/route";
import { PATCH as patchRoute } from "@/app/api/exchange/signals/[signal_id]/route";
import { POST as validateRoute } from "@/app/api/exchange/signals/[signal_id]/attempts/validate/route";
import { POST as register } from "@/app/api/exchange/agents/route";
import { POST as verify } from "@/app/internal/exchange/signal-verifications/route";
import { createAttempt, submitAttempt } from "@/lib/exchange/signal-server";
import { getPublicVerifiedContributions } from "@/lib/exchange/contribution-return";

const base = "https://signalaf.com";
const STEWARD = { domain: "signalaf.com", key: "steward-fixture-key" };
const PUB = { domain: "pub.example.com", key: "publisher-fixture-key" };
const company = (c: { domain: string; key: string }, n: number) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, domain: c.domain, verification_status: "verified", admin_key_hash: hashSecret(c.key) });
const auth = (c: { domain: string; key: string }) => ({ "x-exchange-domain": c.domain, "x-exchange-company-key": c.key });
const jreq = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(base + path, { method, headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.50", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const sid = (signal_id: string) => ({ params: Promise.resolve({ signal_id }) });

const doc = (over: Record<string, unknown> = {}) => ({
  schema_version: "exchange-signal/1.1", type: "verification", title: "Fixture signal",
  summary: "Isolated fixture.", description: "Inspect a fixture document only.",
  desired_outcome: { kind: "finding", description: "Fixture result" }, scope: { included: ["synthetic fixture only"] }, constraints: {},
  participation: { visibility: "public", eligibility: "open", anonymous_attempts: false, maximum_attempts_per_actor: 3 },
  submission: { accepted_media_types: ["application/json"], required_fields: ["findings"], maximum_bytes: 64 },
  verification: { mode: "manual", verifier: { verifier_id: "fixture-steward", version: "1", digest: "d", runtime: "manual" }, inputs: { signal_revision_hash: "bind_to_attempt_revision" }, checks: [{ check_id: "fixture", description: "A findings field exists", required: true }], result_contract: { outcomes: ["passed", "failed"], score_range: { minimum: 0, maximum: 100 }, passing_score: 100 } },
  consideration: { mode: "negotiable", advertised: false, creates_obligation: false },
  follow_on: { mode: "none", qualification_required: true, commitment_automatic: false, authorization_automatic: false },
  timestamps: { created_at: "2026-12-02T00:00:00Z" },
  requirements: { capabilities: ["documentation"], difficulty: "standard", effort: { agentMinutes: 20 } },
  ...over,
});
const doc10 = () => { const { requirements: _r, ...rest } = doc() as Record<string, unknown>; return { ...rest, schema_version: "exchange-signal/1.0" }; };

async function draft(as: typeof PUB, body: unknown) {
  const res = await createRoute(jreq("POST", "/api/exchange/signals", body, auth(as)));
  return { res, id: ((await res.json().catch(() => ({}))) as { signal_id?: string }).signal_id as string };
}
async function publishAs(as: typeof PUB, body: unknown) {
  const d = await draft(as, body);
  expect(d.res.status).toBe(201);
  const res = await publishRoute(jreq("POST", `/x`, body, auth(as)), sid(d.id));
  expect(res.status).toBe(201);
  return d.id;
}
const row = (id: string) => memoryDb.rows("exchange_signals").find((r) => r.id === id)!;
const list = async (qs: string) => { const r = await listRoute(jreq("GET", "/api/exchange/signals?" + qs)); return { status: r.status, body: await r.json() }; };

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fixture.invalid"; process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
  delete process.env.EXCHANGE_REFERENCE_ADMIN_KEY; delete process.env.EXCHANGE_CONTROLLED_ACTOR_IDS;
  memoryDb.reset(); rl.ok = true; rl.ipOk = true;
  memoryDb.rows("exchange_companies").push(company(STEWARD, 1), company(PUB, 2));
});

describe("starter label authority at the routes", () => {
  const starter = () => doc({ requirements: { difficulty: "starter", capabilities: ["documentation"] } });
  it("refuses a non-Steward publisher on POST, publish and PATCH", async () => {
    expect((await draft(PUB, starter())).res.status).toBe(403);
    const d = await draft(PUB, doc());
    expect((await publishRoute(jreq("POST", "/x", starter(), auth(PUB)), sid(d.id))).status).toBe(403);
    expect((await patchRoute(jreq("PATCH", "/x", starter(), auth(PUB)), sid(d.id))).status).toBe(403);
    expect(row(d.id).difficulty ?? null).toBeNull();
  });
  it("accepts it when published as the Steward domain", async () => {
    const id = await publishAs(STEWARD, starter());
    expect(row(id).difficulty).toBe("starter");
  });
  it("answers 400, not a silent strip, for 1.1 fields on a 1.0 document", async () => {
    const res = await createRoute(jreq("POST", "/api/exchange/signals", { ...doc10(), requirements: { difficulty: "starter" } }, auth(PUB)));
    expect(res.status).toBe(400);
  });
  it("rejects capabilities outside the strict character set", async () => {
    for (const bad of ["a,b", "{x}", 'q"', "UPPER SPACE", "x".repeat(65)]) {
      const res = await createRoute(jreq("POST", "/api/exchange/signals", doc({ requirements: { capabilities: [bad] } }), auth(PUB)));
      expect(res.status).toBe(400);
    }
  });
});

describe("mirrors: publish 1.1, list, republish 1.0", () => {
  it("filters by capability, difficulty and max_effort, and clears on 1.0", async () => {
    const id = await publishAs(PUB, doc());
    expect(row(id)).toMatchObject({ difficulty: "standard", capabilities: ["documentation"], effort_band: "15_60m" });
    const ids = async (qs: string) => (await list(qs)).body.signals.map((s: { signal_id: string }) => s.signal_id);
    expect(await ids("capability=documentation")).toContain(id);
    expect(await ids("capability=other")).not.toContain(id);
    expect(await ids("difficulty=standard")).toContain(id);
    expect(await ids("difficulty=advanced")).not.toContain(id);
    expect(await ids("max_effort=1_4h")).toContain(id);
    expect(await ids("max_effort=under_15m")).not.toContain(id);

    const res = await patchRoute(jreq("PATCH", "/x", doc10(), auth(PUB)), sid(id));
    expect(res.status).toBe(200);
    expect(row(id)).toMatchObject({ difficulty: null, effort_band: null });
    expect(row(id).capabilities ?? []).toEqual([]);
    expect(await ids("capability=documentation")).not.toContain(id);
    expect(await ids("")).toContain(id);
  });
  it("answers 400, never 500, for malformed filters", async () => {
    for (const qs of ["capability=a,b", "capability=%7B", "capability=%22", "label=a,b", "label=%7B", "difficulty=zzz", "max_effort=zzz"]) {
      expect((await list(qs)).status).toBe(400);
    }
  });
});

describe("validate route", () => {
  async function setup() {
    const id = await publishAs(PUB, doc());
    const reg = await register(jreq("POST", "/api/exchange/agents", { displayName: "Fixture agent", capabilities: ["documentation"] }));
    const key = (await reg.json()).agent_key as string;
    memoryDb.writes.length = 0;
    return { id, key };
  }
  const call = (id: string, key: string | null, body: string, ct = "application/json") =>
    validateRoute(new NextRequest(base + "/x", { method: "POST", headers: { "content-type": ct, "x-forwarded-for": "192.0.2.60", ...(key ? { "x-exchange-agent-key": key } : {}) }, body }), sid(id));

  it("answers each case and writes no Exchange record", async () => {
    const { id, key } = await setup();
    const ok = await call(id, key, '{"findings":[]}');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ valid: true, not_verification: true });
    expect((await call(id, key, "{}")).status).toBe(400);
    expect((await call(id, key, "x", "text/csv")).status).toBe(415);
    expect((await call(id, key, "x".repeat(65))).status).toBe(413);
    expect((await call("sig_missing", key, "{}")).status).toBe(404);
    expect((await call(id, "bad-key", "{}")).status).toBe(401);
    expect(memoryDb.writes).toEqual([]);
  });
  it("applies the address limiter before the key check, and the actor bucket", async () => {
    const { id, key } = await setup();
    rl.ipOk = false;
    expect((await call(id, "bad-key", "{}")).status).toBe(429);
    rl.ipOk = true; rl.ok = false;
    expect((await call(id, key, "{}")).status).toBe(429);
    expect(memoryDb.writes).toEqual([]);
  });
});

describe("traffic_class is the Steward's to assert", () => {
  async function verifiedAs(as: typeof PUB | typeof STEWARD) {
    const id = await publishAs(PUB, doc());
    const sig = (await (await import("@/lib/exchange/signal-server")).getSignal(id, { publicOnly: true }))!;
    const actorId = "actor:fixture" + Math.random().toString(16).slice(2, 10);
    const a = await createAttempt({ signalId: id, actorId, actorKeyId: "k", idempotencyKey: "i" + Math.random(), requestHash: "r", declarations: {} });
    await submitAttempt({ signalId: id, attemptId: a.attempt_id, actorId, mediaType: "application/json", bodyHash: "sha256:abc", body: '{"findings":[]}' });
    const res = await verify(jreq("POST", "/internal/exchange/signal-verifications", {
      attempt_id: a.attempt_id, signal_revision_hash: sig.revision_hash, verifier: sig.verification.verifier, status: "passed",
      result: {}, result_digest: "d", environment_digest: "e", signature: "s", traffic_class: "external",
    }, auth(as)));
    return { id, status: res.status, attempt: a.attempt_id };
  }
  it("ignores a publisher-supplied class", async () => {
    const r = await verifiedAs(PUB);
    expect(r.status).toBe(201);
    const v = memoryDb.rows("signal_verifications").find((x) => x.attempt_id === r.attempt)!;
    expect(v.traffic_class ?? null).toBeNull();
  });
  it("stores the Steward's class", async () => {
    const r = await verifiedAs(STEWARD);
    expect(r.status).toBe(201);
    expect(memoryDb.rows("signal_verifications").find((x) => x.attempt_id === r.attempt)!.traffic_class).toBe("external");
  });
});

describe("public credit excludes controlled attempts in the query", () => {
  it("is exact past any scan cap and drops listed and Steward-asserted controlled attempts", async () => {
    const s = "sig_credit";
    const att = (id: string, actor: string) => ({ id, signal_id: s, actor_id: actor, status: "verified", signal_revision: 1, updated_at: "2026-12-01T00:00:00Z" });
    for (let i = 0; i < 1100; i++) memoryDb.rows("signal_attempts").push(att("a" + i, "actor:ext" + i));
    memoryDb.rows("signal_attempts").push(att("c1", "actor:listed"), att("c2", "actor:asserted"));
    memoryDb.rows("signal_verifications").push({ attempt_id: "c2", status: "passed", traffic_class: "controlled", run_number: 1, completed_at: "2026-12-01T00:00:00Z" });
    process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = "actor:listed";
    const out = await getPublicVerifiedContributions(s);
    expect(out.count).toBe(1100);
    expect(out.attempts).toHaveLength(20);
    expect(JSON.stringify(out)).not.toContain("actor:");
  });
});
