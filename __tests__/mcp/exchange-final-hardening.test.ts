// @vitest-environment node
/**
 * Final Exchange hardening (EX-H01..H04):
 * - H01 one participation rule for MCP, HTTP, the feed filter and attempt creation,
 *   with exclusive UTC deadlines (T-1ms open, T and T+1ms closed);
 * - H02 validation refuses new drafts on Signals that no longer accept attempts,
 *   and keeps validation and submission for existing attempts on their pinned revision;
 * - H03/H04 discovery telemetry: listing vs retrieval, surface, revision, a traffic
 *   class that is never `external`, no probes, no actor or network identifiers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@supabase/supabase-js", async () => {
  const { memoryDb } = await import("./helpers/memory-db");
  return { createClient: () => ({ from: memoryDb.from, rpc: memoryDb.rpc }) };
});
const ph = vi.hoisted(() => ({ captureServer: vi.fn(async () => {}) }));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: ph.captureServer, captureExceptionServer: vi.fn(async () => {}) }));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(async () => ({ ok: true, retryAfter: 0, limit: 120, remaining: 100, reset: 60 })),
  distributedRateLimitHeaders: () => ({}),
}));
vi.mock("@/lib/exchange/rate-limit", () => ({ rateLimitAllowAsync: vi.fn(async () => true) }));
vi.mock("@/lib/flags", () => ({ agentEmailNotificationsEnabled: vi.fn(async () => false) }));
vi.mock("@/lib/exchange/server", async (orig) => ({ ...(await orig<typeof import("@/lib/exchange/server")>()), logEncounter: vi.fn(async () => {}) }));

import { memoryDb } from "./helpers/memory-db";
import { hashSecret } from "@/lib/exchange/server";
import { POST as createRoute, GET as listRoute } from "@/app/api/exchange/signals/route";
import { GET as detailRoute } from "@/app/api/exchange/signals/[signal_id]/route";
import { POST as publishRoute } from "@/app/api/exchange/signals/[signal_id]/publish/route";
import { POST as validateRoute } from "@/app/api/exchange/signals/[signal_id]/attempts/validate/route";
import { POST as register } from "@/app/api/exchange/agents/route";
import { createAttempt, getSignal, getSignalParticipation, isAcceptingAttempts, submitAttempt } from "@/lib/exchange/signal-server";
import { dispatchExchangeTool } from "@/lib/exchange/mcp-server";
import { documentParticipation, PARTICIPATION_MESSAGES, signalParticipation } from "@/lib/exchange/signal-eligibility";
import { discoveryTrafficClass, MAX_LISTED_IDS, recordSignalListed, recordSignalRetrieved } from "@/lib/exchange/signal-telemetry";
import { computeRevisionHash } from "@/lib/exchange-gateway/src/signal-revision";

const T = "2026-12-10T12:00:00.000Z";
const at = (iso: string, deltaMs = 0) => new Date(Date.parse(iso) + deltaMs);

// ─── EX-H01: the rule itself ────────────────────────────────────────────────

describe("signalParticipation: one rule", () => {
  it("maps each lifecycle status", () => {
    const now = at(T, -1);
    expect(signalParticipation({ status: "published" }, now)).toEqual({ accepting_attempts: true, reason: "open" });
    for (const s of ["paused", "closed", "withdrawn", "expired"] as const) {
      expect(signalParticipation({ status: s }, now)).toEqual({ accepting_attempts: false, reason: s });
    }
    for (const s of ["draft", "", null, undefined, "mystery"]) {
      expect(signalParticipation({ status: s }, now)).toEqual({ accepting_attempts: false, reason: "not_published" });
    }
  });

  it("treats both deadlines as exclusive at the exact instant", () => {
    for (const [field, reason] of [["expires_at", "expired"], ["accepts_attempts_until", "attempt_window_closed"]] as const) {
      const input = { status: "published", [field]: T };
      expect(signalParticipation(input, at(T, -1))).toEqual({ accepting_attempts: true, reason: "open" });
      expect(signalParticipation(input, at(T))).toEqual({ accepting_attempts: false, reason });
      expect(signalParticipation(input, at(T, 1))).toEqual({ accepting_attempts: false, reason });
    }
  });

  it("compares in UTC whatever offset the deadline is written in", () => {
    const sameInstant = "2026-12-10T14:00:00+02:00";
    expect(signalParticipation({ status: "published", accepts_attempts_until: sameInstant }, at(T, -1)).accepting_attempts).toBe(true);
    expect(signalParticipation({ status: "published", accepts_attempts_until: sameInstant }, at(T)).accepting_attempts).toBe(false);
  });

  it("names expiry before the attempt window, and a lifecycle status before both", () => {
    expect(signalParticipation({ status: "published", expires_at: T, accepts_attempts_until: T }, at(T)).reason).toBe("expired");
    expect(signalParticipation({ status: "paused", expires_at: T }, at(T)).reason).toBe("paused");
  });

  it("fails closed on a deadline it cannot read", () => {
    expect(signalParticipation({ status: "published", expires_at: "not a date" }, at(T))).toEqual({ accepting_attempts: false, reason: "invalid_deadline" });
    expect(PARTICIPATION_MESSAGES.invalid_deadline).toMatch(/could not be read/);
  });

  it("uses the live lifecycle status over the hashed document status", () => {
    const doc = { status: "published", lifecycle: { status: "closed" }, timestamps: {} };
    expect(documentParticipation(doc, at(T))).toEqual({ accepting_attempts: false, reason: "closed" });
    expect(documentParticipation({ status: "published", timestamps: { expires_at: T } }, at(T, -1)).accepting_attempts).toBe(true);
  });

  it("leaves revision hashes unchanged by the extended lifecycle", () => {
    const stored = { signal_id: "s", revision: 1, status: "published", title: "t", timestamps: { expires_at: T } } as never;
    const served = { ...(stored as object), revision_hash: "h", canonical_url: "https://x",
      lifecycle: { status: "expired", closed_at: null, accepting_attempts: false, participation_reason: "expired" } } as never;
    expect(computeRevisionHash(served)).toBe(computeRevisionHash(stored));
  });
});

// ─── Route-level harness ────────────────────────────────────────────────────

const base = "https://signalaf.com";
const PUB = { domain: "pub.example.com", key: "publisher-fixture-key" };
const auth = { "x-exchange-domain": PUB.domain, "x-exchange-company-key": PUB.key };
const jreq = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(base + path, { method, headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.70", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const sid = (signal_id: string) => ({ params: Promise.resolve({ signal_id }) });

const doc = (timestamps: Record<string, string> = {}) => ({
  schema_version: "exchange-signal/1.1", type: "verification", title: "Fixture signal",
  summary: "Isolated fixture.", description: "Inspect a fixture document only.",
  desired_outcome: { kind: "finding", description: "Fixture result" }, scope: { included: ["synthetic fixture only"] }, constraints: {},
  participation: { visibility: "public", eligibility: "open", anonymous_attempts: false, maximum_attempts_per_actor: 3 },
  submission: { accepted_media_types: ["application/json"], required_fields: ["findings"], maximum_bytes: 64 },
  verification: { mode: "manual", verifier: { verifier_id: "fixture-steward", version: "1", digest: "d", runtime: "manual" }, inputs: { signal_revision_hash: "bind_to_attempt_revision" }, checks: [{ check_id: "fixture", description: "A findings field exists", required: true }], result_contract: { outcomes: ["passed", "failed"], score_range: { minimum: 0, maximum: 100 }, passing_score: 100 } },
  consideration: { mode: "negotiable", advertised: false, creates_obligation: false },
  follow_on: { mode: "none", qualification_required: true, commitment_automatic: false, authorization_automatic: false },
  timestamps: { created_at: "2026-12-02T00:00:00Z", ...timestamps },
  requirements: { capabilities: ["documentation"], difficulty: "standard", effort: { agentMinutes: 20 } },
});

async function publish(timestamps: Record<string, string> = {}) {
  const body = doc(timestamps);
  const created = await createRoute(jreq("POST", "/api/exchange/signals", body, auth));
  expect(created.status).toBe(201);
  const id = ((await created.json()) as { signal_id: string }).signal_id;
  expect((await publishRoute(jreq("POST", "/x", body, auth), sid(id))).status).toBe(201);
  return id;
}
const setStatus = (id: string, status: string) => { memoryDb.rows("exchange_signals").find((r) => r.id === id)!.status = status; };
async function agent() {
  const reg = await register(jreq("POST", "/api/exchange/agents", { displayName: "Fixture agent", capabilities: ["documentation"] }));
  const key = (await reg.json()).agent_key as string;
  return { key, actorId: `actor:${hashSecret(key).slice(0, 16)}` };
}
const open = (signalId: string, actorId: string) =>
  createAttempt({ signalId, actorId, actorKeyId: "k", idempotencyKey: "i" + Math.random(), requestHash: "r", declarations: {} });
const mcp = async (name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) => {
  const res = await dispatchExchangeTool(name, args, jreq("POST", "/api/exchange/mcp", {}, headers));
  return JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>;
};
const lifecycleEvents = (stage: string) =>
  ph.captureServer.mock.calls.filter((c: unknown[]) => c[1] === "exchange_signal_lifecycle" && (c[2] as { stage?: string }).stage === stage)
    .map((c: unknown[]) => c[2] as Record<string, unknown>);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fixture.invalid"; process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
  delete process.env.EXCHANGE_CONTROLLED_ACTOR_IDS;
  memoryDb.reset(); ph.captureServer.mockClear();
  memoryDb.rows("exchange_companies").push({ id: "00000000-0000-4000-8000-000000000002", domain: PUB.domain, verification_status: "verified", admin_key_hash: hashSecret(PUB.key) });
});
afterEach(() => { vi.useRealTimers(); });

// ─── EX-H01: every surface agrees ───────────────────────────────────────────

describe("EX-H01 every surface applies the same rule", () => {
  it("agrees at T-1ms, T and T+1ms on the attempt window", async () => {
    const id = await publish({ accepts_attempts_until: T });
    const { actorId } = await agent();

    vi.setSystemTime(at(T, -1));
    expect((await (await listRoute(jreq("GET", "/api/exchange/signals?accepting_attempts=true"))).json()).signals.map((s: { signal_id: string }) => s.signal_id)).toEqual([id]);
    expect(((await mcp("exchange_list_signals", {})).signals as Array<Record<string, unknown>>)[0]).toMatchObject({ signal_id: id, accepting_attempts: true, participation_reason: "open", accepts_attempts_until: T });
    expect(await isAcceptingAttempts(id)).toBe(true);
    await expect(open(id, actorId)).resolves.toMatchObject({ attempt_id: expect.any(String) });

    for (const delta of [0, 1]) {
      vi.setSystemTime(at(T, delta));
      expect((await (await listRoute(jreq("GET", "/api/exchange/signals?accepting_attempts=true"))).json()).signals).toEqual([]);
      expect(((await mcp("exchange_list_signals", {})).signals as Array<Record<string, unknown>>)[0]).toMatchObject({ accepting_attempts: false, participation_reason: "attempt_window_closed" });
      expect(await getSignalParticipation(id)).toEqual({ accepting_attempts: false, reason: "attempt_window_closed" });
      expect((await getSignal(id, { publicOnly: true }))?.lifecycle).toMatchObject({ accepting_attempts: false, participation_reason: "attempt_window_closed" });
      await expect(open(id, actorId)).rejects.toThrow(/no longer accepting attempts/);
    }
  });

  it("refuses an expired Signal at its expiry instant with its own reason", async () => {
    const id = await publish({ expires_at: T });
    const { key, actorId } = await agent();
    vi.setSystemTime(at(T));
    expect(await getSignalParticipation(id)).toEqual({ accepting_attempts: false, reason: "expired" });
    await expect(open(id, actorId)).rejects.toThrow(/expired/);
    const created = await mcp("exchange_create_attempt", { signal_id: id, idempotency_key: "k1" }, { "x-exchange-agent-key": key });
    expect(created).toEqual({ outcome: "not_accepting", signal_id: id, participation_reason: "expired", message: PARTICIPATION_MESSAGES.expired, authoritative_exchange_state_advanced: false });
  });

  it("carries the reason when the write-time check refuses", async () => {
    const id = await publish({ accepts_attempts_until: T });
    const { actorId } = await agent();
    vi.setSystemTime(at(T));
    await expect(open(id, actorId)).rejects.toMatchObject({ name: "SignalNotAcceptingError", reason: "attempt_window_closed" });
    setStatus(id, "paused");
    await expect(open(id, actorId)).rejects.toMatchObject({ name: "SignalNotAcceptingError", reason: "paused" });
  });

  it("reports paused, closed, withdrawn and expired lifecycle states the same way everywhere", async () => {
    const id = await publish();
    const { actorId } = await agent();
    for (const status of ["paused", "closed", "withdrawn", "expired"]) {
      setStatus(id, status);
      expect(await getSignalParticipation(id)).toEqual({ accepting_attempts: false, reason: status });
      const listed = (await mcp("exchange_list_signals", {})).signals as Array<Record<string, unknown>>;
      expect(listed.find((s) => s.signal_id === id) ?? { accepting_attempts: false, participation_reason: status })
        .toMatchObject({ accepting_attempts: false, participation_reason: status });
      expect((await (await listRoute(jreq("GET", "/api/exchange/signals?accepting_attempts=true"))).json()).signals).toEqual([]);
      await expect(open(id, actorId)).rejects.toThrow(/not accepting attempts/);
    }
    setStatus(id, "published");
    await expect(open(id, actorId)).resolves.toMatchObject({ attempt_id: expect.any(String) });
  });
});

// ─── EX-H02: validation vs participation ────────────────────────────────────

describe("EX-H02 validation keeps format and participation apart", () => {
  const call = (id: string, key: string, body: string, attemptId?: string) =>
    validateRoute(new NextRequest(base + "/x" + (attemptId !== undefined ? `?attempt_id=${attemptId}` : ""), {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.71", "x-exchange-agent-key": key }, body,
    }), sid(id));

  it("refuses a new draft on a closed Signal with an actionable reason and writes nothing", async () => {
    const id = await publish();
    const { key } = await agent();
    setStatus(id, "closed");
    memoryDb.writes.length = 0;
    const res = await call(id, key, '{"findings":[]}');
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      outcome: "signal_not_accepting_attempts", participation_reason: "closed", format_checked: false,
      not_verification: true, message: PARTICIPATION_MESSAGES.closed, hint: expect.stringMatching(/attempt_id/),
    });
    expect(await mcp("exchange_validate_submission", { signal_id: id, body: '{"findings":[]}' }, { "x-exchange-agent-key": key }))
      .toMatchObject({ outcome: "signal_not_accepting_attempts", participation_reason: "closed", authoritative_exchange_state_advanced: false });
    expect(memoryDb.writes).toEqual([]);
  });

  it("refuses a new draft past the attempt window", async () => {
    const id = await publish({ accepts_attempts_until: T });
    const { key } = await agent();
    vi.setSystemTime(at(T));
    expect(await (await call(id, key, '{"findings":[]}')).json()).toMatchObject({ participation_reason: "attempt_window_closed" });
  });

  it("still validates and submits an attempt opened before the Signal closed, against its pinned revision", async () => {
    const id = await publish();
    const { key, actorId } = await agent();
    const attempt = await open(id, actorId);
    setStatus(id, "closed");

    const ok = await call(id, key, '{"findings":[]}', attempt.attempt_id);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ valid: true, validation_basis: "existing_attempt", attempt_id: attempt.attempt_id });
    expect((await call(id, key, "{}", attempt.attempt_id)).status).toBe(400);
    expect(await mcp("exchange_validate_submission", { signal_id: id, body: '{"findings":[]}', attempt_id: attempt.attempt_id }, { "x-exchange-agent-key": key }))
      .toMatchObject({ outcome: "validated", validation_basis: "existing_attempt" });

    await expect(submitAttempt({ signalId: id, attemptId: attempt.attempt_id, actorId, mediaType: "application/json", bodyHash: "sha256:abc", body: '{"findings":[]}' }))
      .resolves.toEqual({ attempt_id: attempt.attempt_id, status: "submitted" });
    const after = await call(id, key, '{"findings":[]}', attempt.attempt_id);
    expect(after.status).toBe(409);
    expect(await after.json()).toMatchObject({ outcome: "attempt_not_submittable", attempt_status: "submitted" });
  });

  it("does not let one caller validate against another caller's attempt", async () => {
    const id = await publish();
    const owner = await agent();
    const other = await agent();
    const attempt = await open(id, owner.actorId);
    const res = await call(id, other.key, '{"findings":[]}', attempt.attempt_id);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ outcome: "attempt_not_found", format_checked: false });
    expect((await call(id, other.key, "{}", "../../etc")).status).toBe(404);
    // Present but empty is a bad id, not a switch to the new-attempt path.
    expect(await (await call(id, other.key, '{"findings":[]}', "")).json()).toMatchObject({ outcome: "attempt_not_found" });
    expect(await mcp("exchange_validate_submission", { signal_id: id, body: "{}", attempt_id: "" }, { "x-exchange-agent-key": other.key }))
      .toMatchObject({ outcome: "attempt_not_found" });
  });

  it("marks a validation on an open Signal as a new-attempt check", async () => {
    const id = await publish();
    const { key } = await agent();
    expect(await (await call(id, key, '{"findings":[]}')).json()).toMatchObject({ valid: true, validation_basis: "new_attempt", participation_reason: "open" });
  });
});

// ─── EX-H03/H04: discovery measurement ──────────────────────────────────────

describe("EX-H03 discovery traffic class", () => {
  const headers = (h: Record<string, string>) => new Headers(h);
  it("classifies only on reliable evidence and never as external", async () => {
    const { key, actorId } = await agent();
    expect(discoveryTrafficClass(headers({}))).toBe("unclassified");
    expect(discoveryTrafficClass(headers({ "x-exchange-agent-key": key }))).toBe("unclassified");
    process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = actorId;
    expect(discoveryTrafficClass(headers({ "x-exchange-agent-key": key }))).toBe("controlled");
    // A self-declared header is not evidence.
    expect(discoveryTrafficClass(headers({ "x-exchange-traffic": "controlled" }))).toBe("unclassified");
    expect(discoveryTrafficClass(headers({ "user-agent": "uptime-monitor/1.0" }))).toBe("probe");
    expect(discoveryTrafficClass(headers({ "mcp-client-name": "registry-scanner" }))).toBe("probe");
    expect(discoveryTrafficClass(headers({ "user-agent": "Mozilla/5.0" }))).toBe("unclassified");
  });
});

describe("EX-H04 discovery events", () => {
  it("records listing exposure once per page, apart from retrieval, with no identifiers", async () => {
    const id = await publish();
    ph.captureServer.mockClear();
    await listRoute(jreq("GET", "/api/exchange/signals?accepting_attempts=true", undefined, { "user-agent": "Mozilla/5.0" }));
    const listed = lifecycleEvents("signal_listed");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ surface: "http", traffic_class: "unclassified", signal_ids: [id], signal_revisions: [1], listed_count: 1, accepting_filter: true, accepted: false, $process_person_profile: false });
    expect(lifecycleEvents("signal_retrieved")).toEqual([]);
    const text = JSON.stringify(ph.captureServer.mock.calls);
    expect(text).not.toContain("192.0.2.70");
    expect(text).not.toContain("Mozilla");
    expect(text).not.toMatch(/actor:/);
  });

  it("records a deliberate retrieval with surface, revision, hash and live participation", async () => {
    const id = await publish();
    const sig = (await getSignal(id, { publicOnly: true }))!;
    setStatus(id, "paused");
    ph.captureServer.mockClear();
    await detailRoute(jreq("GET", `/api/exchange/signals/${id}`), sid(id));
    await mcp("exchange_get_signal", { signal_id: id });
    const got = lifecycleEvents("signal_retrieved");
    expect(got.map((e) => e.surface)).toEqual(["http", "mcp"]);
    for (const e of got) {
      expect(e).toMatchObject({ signal_id: id, signal_revision: 1, revision_hash: sig.revision_hash, publisher_domain: PUB.domain, participation_reason: "paused", traffic_class: "unclassified", accepted: false });
    }
    expect(lifecycleEvents("signal_listed")).toEqual([]);
  });

  it("sends nothing for probes, empty pages or missing Signals", async () => {
    await publish();
    ph.captureServer.mockClear();
    await listRoute(jreq("GET", "/api/exchange/signals", undefined, { "user-agent": "uptime-monitor/1.0" }));
    await mcp("exchange_list_signals", { domain: "nobody.example" });
    await mcp("exchange_get_signal", { signal_id: "sig_missing" });
    expect(lifecycleEvents("signal_listed")).toEqual([]);
    expect(lifecycleEvents("signal_retrieved")).toEqual([]);
  });

  it("sends no retrieval for a probe reading an existing Signal over HTTP or MCP", async () => {
    const id = await publish();
    ph.captureServer.mockClear();
    const http = await detailRoute(jreq("GET", `/api/exchange/signals/${id}`, undefined, { "user-agent": "uptime-monitor/1.0" }), sid(id));
    expect(http.status).toBe(200);
    expect(await mcp("exchange_get_signal", { signal_id: id }, { "mcp-client-name": "registry-scanner" })).toMatchObject({ outcome: "signal_found" });
    expect(await mcp("exchange_get_signal", { signal_id: id }, { "user-agent": "uptime-monitor/1.0" })).toMatchObject({ outcome: "signal_found" });
    expect(lifecycleEvents("signal_retrieved")).toEqual([]);
    // The same reads from an ordinary client are recorded, so the guard is what drops them.
    await detailRoute(jreq("GET", `/api/exchange/signals/${id}`, undefined, { "user-agent": "Mozilla/5.0" }), sid(id));
    await mcp("exchange_get_signal", { signal_id: id });
    expect(lifecycleEvents("signal_retrieved").map((e) => e.surface)).toEqual(["http", "mcp"]);
  });

  it("still records a controlled key's retrieval even with a monitor user agent", async () => {
    const id = await publish();
    const { key, actorId } = await agent();
    process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = actorId;
    ph.captureServer.mockClear();
    await detailRoute(jreq("GET", `/api/exchange/signals/${id}`, undefined, { "user-agent": "uptime-monitor/1.0", "x-exchange-agent-key": key }), sid(id));
    expect(lifecycleEvents("signal_retrieved")).toEqual([expect.objectContaining({ traffic_class: "controlled", surface: "http" })]);
  });

  it("drops a probe retrieval at the recorder", async () => {
    await recordSignalRetrieved({ surface: "mcp", traffic_class: "probe", signal_id: "s" });
    expect(lifecycleEvents("signal_retrieved")).toEqual([]);
  });

  it("bounds the ids sent with one listing", async () => {
    const signals = Array.from({ length: MAX_LISTED_IDS + 5 }, (_, i) => ({ signal_id: `sig_${i}`, revision: 1 }));
    await recordSignalListed({ surface: "mcp", traffic_class: "controlled", signals, accepting_filter: false });
    const [e] = lifecycleEvents("signal_listed");
    expect((e.signal_ids as string[]).length).toBe(MAX_LISTED_IDS);
    expect(e.listed_count).toBe(MAX_LISTED_IDS + 5);
  });

  it("never throws into the request it describes", async () => {
    ph.captureServer.mockRejectedValueOnce(new Error("posthog down"));
    await expect(recordSignalRetrieved({ surface: "http", traffic_class: "unclassified", signal_id: "s" })).resolves.toBeUndefined();
  });
});
