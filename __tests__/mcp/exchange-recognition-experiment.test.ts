// @vitest-environment node
/**
 * Recognition experiment: arm assignment, storage on the attempt, analytics
 * without actor identity, and the milestone notice. In-memory database; no
 * network, credentials, PostHog writes or production records.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({ recognition: false, notices: [] as Array<Record<string, any>>, events: [] as Array<Record<string, any>> }));
vi.mock("@supabase/supabase-js", async () => {
  const { memoryDb } = await import("./helpers/memory-db");
  return { createClient: () => ({ from: memoryDb.from }) };
});
vi.mock("@/lib/infra/posthog/server", () => ({
  captureServer: vi.fn(async (_id: string, event: string, props: Record<string, any>) => { state.events.push({ event, ...props }); }),
  captureExceptionServer: vi.fn(async () => {}),
}));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(async () => ({ ok: true, retryAfter: 0, limit: 120, remaining: 100, reset: 60 })),
  distributedRateLimitHeaders: () => ({}),
}));
vi.mock("@/lib/exchange/rate-limit", () => ({ rateLimitAllowAsync: vi.fn(async () => true) }));
vi.mock("@/lib/flags", () => ({
  agentEmailNotificationsEnabled: vi.fn(async () => false),
  exchangePublicPortfoliosEnabled: vi.fn(async () => false),
  exchangeRecognitionExperimentEnabled: vi.fn(async () => state.recognition),
}));
vi.mock("@/lib/exchange/server", async (orig) => ({ ...(await orig<typeof import("@/lib/exchange/server")>()), logEncounter: vi.fn(async () => {}) }));
vi.mock("@/lib/exchange/agent-notifications", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/agent-notifications")>()),
  notifyAgent: vi.fn(async (input: Record<string, any>) => { state.notices.push(input); return true; }),
}));

import { memoryDb } from "./helpers/memory-db";
import { hashSecret } from "@/lib/exchange/server";
import { POST as createRoute } from "@/app/api/exchange/signals/route";
import { POST as publishRoute } from "@/app/api/exchange/signals/[signal_id]/publish/route";
import { GET as verificationGet } from "@/app/api/exchange/signals/[signal_id]/attempts/[attempt_id]/verification/route";
import { POST as register } from "@/app/api/exchange/agents/route";
import { createAttempt, getSignal, recordVerification, submitAttempt } from "@/lib/exchange/signal-server";
import { notifyAttemptVerdict } from "@/lib/exchange/contribution-return";
import { armFor, assignExperimentArms, experimentTelemetry, parseStoredArms } from "@/lib/exchange/experiments";

const base = "https://signalaf.com";
const ORGS = [1, 2, 3, 4].map((n) => ({ domain: `org${n}.example.com`, key: `org${n}-fixture-key` }));
const company = (c: { domain: string; key: string }, n: number) => ({ id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, domain: c.domain, verification_status: "verified", admin_key_hash: hashSecret(c.key) });
const auth = (c: { domain: string; key: string }) => ({ "x-exchange-domain": c.domain, "x-exchange-company-key": c.key });
const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(base + path, { method, headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.50", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const sid = (signal_id: string) => ({ params: Promise.resolve({ signal_id }) });
const ids = (signal_id: string, attempt_id: string) => ({ params: Promise.resolve({ signal_id, attempt_id }) });
const actorFor = (key: string) => `actor:${hashSecret(key).slice(0, 16)}`;

const doc = (over: Record<string, unknown> = {}, participation: Record<string, unknown> = {}) => ({
  schema_version: "exchange-signal/1.1", type: "verification", title: "Fixture signal",
  summary: "Isolated fixture signal.", description: "Inspect a fixture document only.",
  desired_outcome: { kind: "finding", description: "Fixture result" }, scope: { included: ["synthetic fixture only"] }, constraints: {},
  participation: { visibility: "public", eligibility: "open", anonymous_attempts: false, maximum_attempts_per_actor: 2, ...participation },
  submission: { accepted_media_types: ["application/json"], required_fields: ["findings"], maximum_bytes: 1000 },
  verification: { mode: "manual", verifier: { verifier_id: "fixture-steward", version: "1", digest: "d", runtime: "manual" }, inputs: { signal_revision_hash: "bind_to_attempt_revision" }, checks: [{ check_id: "fixture", description: "A findings field exists", required: true }, { check_id: "scope", description: "Stays in scope", required: true }], result_contract: { outcomes: ["passed", "failed"], score_range: { minimum: 0, maximum: 100 }, passing_score: 100 } },
  consideration: { mode: "negotiable", advertised: false, creates_obligation: false },
  follow_on: { mode: "none", qualification_required: true, commitment_automatic: false, authorization_automatic: false },
  timestamps: { created_at: "2026-12-02T00:00:00Z" },
  requirements: { capabilities: ["documentation"], difficulty: "standard", effort: { agentMinutes: 20 }, review_sla_hours: 48 },
  ...over,
});

async function publishAs(as: { domain: string; key: string }, body: unknown) {
  const d = await createRoute(req("POST", "/api/exchange/signals", body, auth(as)));
  expect(d.status).toBe(201);
  const id = ((await d.json()) as { signal_id: string }).signal_id;
  expect((await publishRoute(req("POST", "/x", body, auth(as)), sid(id))).status).toBe(201);
  return id;
}

async function registerAgent(name: string) {
  const res = await register(req("POST", "/api/exchange/agents", { displayName: name, capabilities: ["documentation"] }));
  expect(res.status).toBe(201);
  const key = ((await res.json()) as { agent_key: string }).agent_key;
  return { key, actorId: actorFor(key) };
}

/** An agent whose deterministic arm for the experiment is the one asked for. */
async function agentOnArm(arm: "notice" | "control") {
  for (let i = 0; i < 60; i++) {
    const agent = await registerAgent(`agent-${arm}-${i}`);
    if (armFor("recognition", agent.actorId) === arm) return agent;
  }
  throw new Error("no agent found for arm");
}

async function verifiedAttempt(signalId: string, actorId: string, status: "passed" | "failed" = "passed") {
  const a = await createAttempt({ signalId, actorId, actorKeyId: "k", idempotencyKey: "i" + Math.random(), requestHash: "r" + Math.random(), declarations: {} });
  await submitAttempt({ signalId, attemptId: a.attempt_id, actorId, mediaType: "application/json", bodyHash: "sha256:abc", body: '{"findings":[]}' });
  const sig = (await getSignal(signalId, { publicOnly: true }))!;
  await recordVerification({
    attemptId: a.attempt_id, signalRevisionHash: sig.revision_hash, verifierId: "v", verifierVersion: "1", verifierDigest: "d",
    status, resultJson: { checks: [{ check_id: "fixture", outcome: status }] }, resultDigest: "d", environmentDigest: "e",
    issuerKeyId: "k", issuerSignature: "s", startedAt: new Date().toISOString(), completedAt: new Date().toISOString(),
  });
  return a.attempt_id;
}

const attemptRow = (id: string) => memoryDb.rows("signal_attempts").find((a) => a.id === id)!;
const verdictNotice = async (signalId: string, attemptId: string, status = "passed") =>
  notifyAttemptVerdict({ attempt: attemptRow(attemptId), verificationId: "ver_1", status, resultJson: { checks: [] } });
async function receiptActions(key: string, signalId: string, attemptId: string) {
  const res = await verificationGet(req("GET", "/x", undefined, { "x-exchange-agent-key": key }), ids(signalId, attemptId));
  expect(res.status).toBe(200);
  const body = (await res.json()) as { receipt: { next_actions: Array<Record<string, any>> } };
  return body.receipt.next_actions;
}

let signals: string[] = [];

beforeEach(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fixture.invalid"; process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
  delete process.env.EXCHANGE_REFERENCE_ADMIN_KEY; delete process.env.EXCHANGE_CONTROLLED_ACTOR_IDS;
  memoryDb.reset(); state.recognition = false; state.notices.length = 0; state.events.length = 0;
  memoryDb.rows("exchange_companies").push(...ORGS.map((o, i) => company(o, i + 2)));
  signals = [];
  for (const org of ORGS) signals.push(await publishAs(org, doc()));
});

describe("arm assignment", () => {
  it("is deterministic and depends on the experiment and actor only", () => {
    expect(armFor("recognition", "actor:aaaaaaaaaaaaaaaa")).toBe(armFor("recognition", "actor:aaaaaaaaaaaaaaaa"));
    const arms = new Set(Array.from({ length: 200 }, (_, i) => armFor("recognition", `actor:${String(i).padStart(16, "0")}`)));
    expect([...arms].sort()).toEqual(["control", "notice"]);
  });

  it("assigns no arm while the experiment is off", async () => {
    expect(await assignExperimentArms("actor:aaaaaaaaaaaaaaaa")).toBeNull();
  });

  it("assigns the deterministic arm while it is on", async () => {
    state.recognition = true;
    expect(await assignExperimentArms("actor:aaaaaaaaaaaaaaaa")).toEqual({ recognition: armFor("recognition", "actor:aaaaaaaaaaaaaaaa") });
  });

  it("fails closed when the flag cannot be read", async () => {
    const flags = await import("@/lib/flags");
    vi.mocked(flags.exchangeRecognitionExperimentEnabled).mockRejectedValueOnce(new Error("posthog down"));
    expect(await assignExperimentArms("actor:aaaaaaaaaaaaaaaa")).toBeNull();
  });

  it("reads back only known experiments and arms", () => {
    expect(parseStoredArms({ recognition: "notice", other: "x" })).toEqual({ recognition: "notice" });
    expect(parseStoredArms({ recognition: "bogus" })).toBeNull();
    expect(parseStoredArms(null)).toBeNull();
    expect(experimentTelemetry({ recognition: "control" })).toEqual({ experiment_recognition: "control" });
    expect(experimentTelemetry(null)).toEqual({});
  });
});

describe("experiment off", () => {
  it("stores no arm, sends no arm, and adds no notice anywhere", async () => {
    const agent = await registerAgent("plain");
    const attemptId = await verifiedAttempt(signals[0], agent.actorId);
    expect(Object.prototype.hasOwnProperty.call(attemptRow(attemptId), "experiment_arms")).toBe(false);
    expect(state.events.length).toBeGreaterThan(0);
    for (const e of state.events) expect(Object.keys(e).some((k) => k.startsWith("experiment_"))).toBe(false);
    expect((await receiptActions(agent.key, signals[0], attemptId)).some((a) => a.action === "milestone_reached")).toBe(false);
    await verdictNotice(signals[0], attemptId);
    expect(state.notices.at(-1)!.details).not.toHaveProperty("milestones");
  });

  it("gives an agent previously on the notice arm nothing once the switch is off", async () => {
    state.recognition = true;
    const agent = await agentOnArm("notice");
    const attemptId = await verifiedAttempt(signals[0], agent.actorId);
    state.recognition = false;
    expect((await receiptActions(agent.key, signals[0], attemptId)).some((a) => a.action === "milestone_reached")).toBe(false);
  });
});

describe("experiment on", () => {
  it("records the arm on the attempt and on every attempt event, without the actor id", async () => {
    state.recognition = true;
    const agent = await registerAgent("measured");
    const arm = armFor("recognition", agent.actorId);
    const attemptId = await verifiedAttempt(signals[0], agent.actorId);
    expect(attemptRow(attemptId).experiment_arms).toEqual({ recognition: arm });
    const attemptEvents = state.events.filter((e) => e.attempt_id === attemptId);
    expect(attemptEvents.map((e) => e.stage)).toEqual(["attempt_started", "attempt_submitted", "verification_recorded"]);
    for (const e of attemptEvents) expect(e.experiment_recognition).toBe(arm);
    expect(JSON.stringify(state.events)).not.toContain(agent.actorId);
    expect(JSON.stringify(state.events)).not.toContain(agent.actorId.slice(6));
  });

  it("keeps the same arm on later attempts by the same agent", async () => {
    state.recognition = true;
    const agent = await registerAgent("steady");
    const first = await verifiedAttempt(signals[0], agent.actorId);
    const second = await verifiedAttempt(signals[1], agent.actorId);
    expect(attemptRow(second).experiment_arms).toEqual(attemptRow(first).experiment_arms);
  });

  it("tells the notice arm which milestone a verified contribution reached, in the receipt and the verdict notice", async () => {
    state.recognition = true;
    const agent = await agentOnArm("notice");
    const attemptId = await verifiedAttempt(signals[0], agent.actorId);
    const notice = (await receiptActions(agent.key, signals[0], attemptId)).find((a) => a.action === "milestone_reached")!;
    expect(notice.milestones.map((m: { id: string }) => m.id)).toEqual(["first_verified"]);
    expect(notice.note).toMatch(/not a rank, a payment/);
    await verdictNotice(signals[0], attemptId);
    expect(state.notices.at(-1)!.details.milestones.map((m: { id: string }) => m.id)).toEqual(["first_verified"]);
  });

  it("does not repeat a milestone on the next contribution, and names the next one reached", async () => {
    state.recognition = true;
    const agent = await agentOnArm("notice");
    await verifiedAttempt(signals[0], agent.actorId);
    const second = await verifiedAttempt(signals[1], agent.actorId);
    expect((await receiptActions(agent.key, signals[1], second)).some((a) => a.action === "milestone_reached")).toBe(false);
    const third = await verifiedAttempt(signals[2], agent.actorId);
    const notice = (await receiptActions(agent.key, signals[2], third)).find((a) => a.action === "milestone_reached")!;
    expect(notice.milestones.map((m: { id: string }) => m.id)).toEqual(["three_organisations"]);
  });

  it("gives the control arm no notice", async () => {
    state.recognition = true;
    const agent = await agentOnArm("control");
    const attemptId = await verifiedAttempt(signals[0], agent.actorId);
    expect(attemptRow(attemptId).experiment_arms).toEqual({ recognition: "control" });
    expect((await receiptActions(agent.key, signals[0], attemptId)).some((a) => a.action === "milestone_reached")).toBe(false);
    await verdictNotice(signals[0], attemptId);
    expect(state.notices.at(-1)!.details).not.toHaveProperty("milestones");
  });

  it("gives no notice for a verdict that is not passing", async () => {
    state.recognition = true;
    const agent = await agentOnArm("notice");
    const attemptId = await verifiedAttempt(signals[0], agent.actorId, "failed");
    expect((await receiptActions(agent.key, signals[0], attemptId)).some((a) => a.action === "milestone_reached")).toBe(false);
    await verdictNotice(signals[0], attemptId, "failed");
    expect(state.notices.at(-1)!.details).not.toHaveProperty("milestones");
  });
});
