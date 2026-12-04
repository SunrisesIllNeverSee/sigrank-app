// @vitest-environment node
/**
 * Activation behaviour: validation writes nothing and is bounded, the starter
 * label needs the Steward, discovery mirrors, match=mine never hides Signals,
 * first-contribution route wording, public credit and call refs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rate = vi.hoisted(() => ({ calls: [] as unknown[][], ok: true, throws: false }));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(async (...args: unknown[]) => {
    rate.calls.push(args);
    if (rate.throws) throw new Error("store down");
    return rate.ok ? { ok: true } : { ok: false, retryAfter: 42 };
  }),
}));

vi.mock("@supabase/supabase-js", async () => {
  const { memoryDb } = await import("./helpers/memory-db");
  return { createClient: () => ({ from: memoryDb.from, rpc: memoryDb.rpc }) };
});
vi.mock("@/lib/exchange/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/server")>()),
  logEncounter: vi.fn(async () => {}),
}));

import { memoryDb } from "./helpers/memory-db";
import { validateAgainstSignal, checkValidateRateLimit, VALIDATE_LIMIT } from "@/lib/exchange/submission-validate-server";
import { validateSubmissionFormat, maxValidationBodyBytes } from "@/lib/exchange/submission-validation";
import { assertStarterAuthority, declaresStarter, stewardConfirmsRequest, STARTER_LABEL_ERROR } from "@/lib/exchange/starter-label";
import { orderByCapabilityOverlap } from "@/lib/exchange/signal-matching";
import { buildFirstContributionRoute } from "@/lib/exchange/first-contribution";
import { requirementMirror, effortBandsUpTo, effortBand } from "@/lib/exchange/signal-requirements";
import { exchangeToolRefs } from "@/lib/mcp/tool-result";
import { signalTrafficClass } from "@/lib/exchange/signal-telemetry";
import { getPublicVerifiedContributions } from "@/lib/exchange/contribution-return";

const rules = { accepted_media_types: ["application/json"], maximum_bytes: 100, required_fields: ["summary"] };
const signal = (extra: object = {}) => ({
  signal_id: "sig_00AAAAAAAAAAAAAAAAAA", revision: 2, revision_hash: "sha256:" + "a".repeat(64),
  publisher: { domain: "example.com" }, submission: rules, ...extra,
}) as never;

const ctx = { basis: "new_attempt", participation: { accepting_attempts: true, reason: "open" } } as const;

beforeEach(() => { process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test"; process.env.SUPABASE_SERVICE_ROLE_KEY = "test"; memoryDb.reset(); rate.calls = []; rate.ok = true; rate.throws = false; delete process.env.EXCHANGE_CONTROLLED_ACTOR_IDS; });

describe("validate", () => {
  it("writes nothing and says it is not verification", () => {
    const out = validateAgainstSignal(signal(), { mediaType: "application/json", body: '{"summary":"x"}', actorId: "actor:a" }, ctx);
    expect(out.http_status).toBe(200);
    expect(out.report).toMatchObject({ valid: true, not_verification: true, revision_hash_checked: "sha256:" + "a".repeat(64) });
    expect(out.report.format_checks.length).toBeGreaterThan(0);
    expect(memoryDb.writes).toEqual([]);
  });

  it("reports missing fields and the right statuses", () => {
    expect(validateAgainstSignal(signal(), { mediaType: "application/json", body: "{}", actorId: "a" }, ctx).http_status).toBe(400);
    expect(validateAgainstSignal(signal(), { mediaType: "text/csv", body: "{}", actorId: "a" }, ctx).http_status).toBe(415);
    expect(validateAgainstSignal(signal(), { mediaType: "application/json", body: "x".repeat(101), actorId: "a" }, ctx).http_status).toBe(413);
  });

  it("checks size before parsing", () => {
    const spy = vi.spyOn(JSON, "parse");
    const r = validateSubmissionFormat(rules, { mediaType: "application/json", body: '{"summary":"' + "x".repeat(200) + '"}' });
    expect(r.failure?.http_status).toBe(413);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(maxValidationBodyBytes(rules)).toBe(400);
  });

  it("says no content checks ran for non-JSON", () => {
    const rep = validateAgainstSignal(signal({ submission: { ...rules, accepted_media_types: ["text/markdown"] } }), { mediaType: "text/markdown", body: "# hi", actorId: "a" }, ctx).report;
    expect(rep.content_checks_ran).toBe(false);
    expect(JSON.stringify(rep)).toMatch(/no content checks ran/i);
  });

  it("uses its own fail-closed 60/hour bucket", async () => {
    expect(await checkValidateRateLimit("actor:a")).toEqual({ limited: false });
    expect(rate.calls[0]).toEqual([["signal-validate", "actor:a"], { windowMs: 3600000, max: 60 }, true]);
    expect(VALIDATE_LIMIT.max).toBe(60);
    rate.ok = false;
    expect(await checkValidateRateLimit("actor:a")).toEqual({ limited: true, retry_after: 42 });
    rate.throws = true;
    await expect(checkValidateRateLimit("actor:a")).rejects.toThrow();
  });
});

describe("starter authority", () => {
  it("rejects a self-applied starter label", () => {
    const doc = { requirements: { difficulty: "starter" } };
    expect(declaresStarter(doc)).toBe(true);
    expect(() => assertStarterAuthority(doc, false)).toThrow(STARTER_LABEL_ERROR);
    expect(() => assertStarterAuthority(doc, undefined)).toThrow();
    expect(() => assertStarterAuthority(doc, true)).not.toThrow();
    expect(() => assertStarterAuthority({ requirements: { difficulty: "standard" } }, false)).not.toThrow();
  });
  it("is confirmed only by the Steward domain itself", () => {
    expect(stewardConfirmsRequest("mos2es.com")).toBe(false);
    expect(stewardConfirmsRequest("signalaf.com")).toBe(true);
    expect(stewardConfirmsRequest("SignalAF.com")).toBe(true);
  });
});

describe("requirements mirror and discovery helpers", () => {
  it("mirrors 1.1 requirements and clears for 1.0", () => {
    expect(requirementMirror({ difficulty: "standard", capabilities: [" Docs ", "docs", "Review"], effort: { agentMinutes: 20 } } as never))
      .toEqual({ difficulty: "standard", capabilities: ["docs", "review"], effort_band: "15_60m" });
    expect(requirementMirror(undefined)).toEqual({ difficulty: null, capabilities: [], effort_band: null });
    expect(effortBand(undefined)).toBeNull();
    expect(effortBandsUpTo("15_60m")).toEqual(["under_15m", "15_60m"]);
  });
  it("match=mine reorders but never hides Signals", () => {
    const list = [{ signal_id: "a" }, { signal_id: "b", requirements: { capabilities: ["docs"] } }, { signal_id: "c", requirements: { capabilities: ["docs", "review"] } }] as never[];
    const out = orderByCapabilityOverlap(list, ["Docs", "review"]) as Array<{ signal_id: string }>;
    expect(out.map((s) => s.signal_id)).toEqual(["c", "b", "a"]);
    expect(out).toHaveLength(3);
  });
});

describe("first contribution route", () => {
  it("is honest with and without a starter Signal", () => {
    const c = { signal_id: "sig_1", title: "T", publisher_domain: "d.com", difficulty: "starter", canonical_url: "u" };
    expect(buildFirstContributionRoute("https://b.test", { starter: c, open: [], looked: true }).starter_signal_open).toBe(true);
    const none = buildFirstContributionRoute("https://b.test", { starter: null, open: [], looked: true });
    expect(none.starter_signal_open).toBe(false);
    expect(JSON.stringify(none)).toMatch(/No Signal is open/);
    expect(JSON.stringify(buildFirstContributionRoute("https://b.test", { starter: null, open: [], looked: false }))).toMatch(/Could not look up/);
  });
});

describe("measurement", () => {
  it("fills signal and attempt ids for Exchange tools only", () => {
    expect(exchangeToolRefs("exchange_get_attempt", { signal_id: "sig_00AAAAAAAAAAAAAAAAAA", attempt_id: "att_00AAAAAAAAAAAAAAAAAA" }, {}))
      .toEqual({ signal_id: "sig_00AAAAAAAAAAAAAAAAAA", attempt_id: "att_00AAAAAAAAAAAAAAAAAA" });
    expect(exchangeToolRefs("exchange_get_attempt", { signal_id: "x'; drop" }, {})).toEqual({});
    expect(exchangeToolRefs("sigrank_other", { signal_id: "sig_00AAAAAAAAAAAAAAAAAA" }, {})).toEqual({});
  });
  it("only a Steward assertion yields external; the controlled list always wins", () => {
    expect(signalTrafficClass("actor:a")).toBe("unclassified");
    expect(signalTrafficClass("actor:a", "external")).toBe("external");
    process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = "actor:a";
    expect(signalTrafficClass("actor:a", "external")).toBe("controlled");
  });
  it("public credit drops controlled attempts", async () => {
    const sid = "sig_00AAAAAAAAAAAAAAAAAA";
    const at = (id: string, actor: string) => ({ id, signal_id: sid, actor_id: actor, status: "verified", signal_revision: 1, updated_at: "2026-12-01T00:00:00Z" });
    memoryDb.rows("signal_attempts").push(at("a1", "actor:ext"), at("a2", "actor:ctl"), at("a3", "actor:ctl2"));
    memoryDb.rows("signal_verifications").push(
      { id: "v1", attempt_id: "a1", status: "passed", traffic_class: "external", completed_at: "2026-12-01T00:00:00Z", run_number: 1 },
      { id: "v2", attempt_id: "a2", status: "passed", traffic_class: "controlled", completed_at: "2026-12-01T00:00:00Z", run_number: 1 },
      { id: "v3", attempt_id: "a3", status: "passed", completed_at: "2026-12-01T00:00:00Z", run_number: 1 });
    process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = "actor:ctl2";
    const res = await getPublicVerifiedContributions(sid);
    expect(res.count).toBe(1);
    expect(JSON.stringify(res)).not.toContain("actor:");
  });
});

describe("public credit uses the latest run and is exact past one page", () => {
  it("a later unclassified run makes the attempt count again (latest run decides)", async () => {
    const sid = "sig_00BBBBBBBBBBBBBBBBBB";
    memoryDb.rows("signal_attempts").push({ id: "b1", signal_id: sid, actor_id: "actor:x", status: "verified", signal_revision: 1, updated_at: "2026-12-01T00:00:00Z" });
    memoryDb.rows("signal_verifications").push(
      { id: "w1", attempt_id: "b1", status: "passed", traffic_class: "controlled", completed_at: "2026-12-01T00:00:00Z", run_number: 1 },
      { id: "w2", attempt_id: "b1", status: "passed", traffic_class: "external", completed_at: "2026-12-02T00:00:00Z", run_number: 2 });
    process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = "";
    const res = await getPublicVerifiedContributions(sid);
    expect(res.count).toBe(1);
    expect(res.attempts[0].verified_at).toBe("2026-12-02T00:00:00Z");
  });
  it("counts more than one page of attempts and excludes controlled ones from another Signal's scope correctly", async () => {
    const sid = "sig_00CCCCCCCCCCCCCCCCCC";
    for (let i = 0; i < 1205; i++) {
      const id = `c${i}`;
      memoryDb.rows("signal_attempts").push({ id, signal_id: sid, actor_id: "actor:y", status: "verified", signal_revision: 1, updated_at: "2026-12-01T00:00:00Z" });
      memoryDb.rows("signal_verifications").push({ id: `cv${i}`, attempt_id: id, status: "passed", traffic_class: i < 5 ? "controlled" : "external", completed_at: "2026-12-01T00:00:00Z", run_number: 1 });
    }
    process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = "";
    const res = await getPublicVerifiedContributions(sid);
    expect(res.count).toBe(1200);
    expect(res.attempts.length).toBe(20);
  });
});
