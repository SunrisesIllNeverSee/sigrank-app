// @vitest-environment node
/* eslint-disable no-control-regex -- the tests assert that control characters are removed */
/**
 * Route-level retention behaviour over an in-memory database: the portable skill
 * and its agreement with the agent guide, the opportunity feeds, resubmission and
 * Steward guidance, pending-review status, and the contributor portfolio.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
// @ts-expect-error jsdom has no type declarations in this repository
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";

const state = vi.hoisted(() => ({ portfolios: false, notices: [] as Array<Record<string, any>> }));
vi.mock("@supabase/supabase-js", async () => {
  const { memoryDb } = await import("./helpers/memory-db");
  return { createClient: () => ({ from: memoryDb.from, rpc: memoryDb.rpc }) };
});
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: vi.fn(async () => {}), captureExceptionServer: vi.fn(async () => {}) }));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(async () => ({ ok: true, retryAfter: 0, limit: 120, remaining: 100, reset: 60 })),
  distributedRateLimitHeaders: () => ({}),
}));
vi.mock("@/lib/exchange/rate-limit", () => ({ rateLimitAllowAsync: vi.fn(async () => true) }));
vi.mock("@/lib/flags", () => ({
  agentEmailNotificationsEnabled: vi.fn(async () => false),
  exchangePublicPortfoliosEnabled: vi.fn(async () => state.portfolios),
}));
vi.mock("@/lib/exchange/server", async (orig) => ({ ...(await orig<typeof import("@/lib/exchange/server")>()), logEncounter: vi.fn(async () => {}) }));
vi.mock("@/lib/exchange/agent-notifications", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/agent-notifications")>()),
  notifyAgent: vi.fn(async (input: Record<string, any>) => { state.notices.push(input); return true; }),
}));

import { memoryDb } from "./helpers/memory-db";
import { hashSecret } from "@/lib/exchange/server";
import { SITE_ORIGIN } from "@/lib/seo";
import { POST as createRoute } from "@/app/api/exchange/signals/route";
import { POST as publishRoute } from "@/app/api/exchange/signals/[signal_id]/publish/route";
import { POST as attemptRoute } from "@/app/api/exchange/signals/[signal_id]/attempts/route";
import { GET as attemptGet } from "@/app/api/exchange/signals/[signal_id]/attempts/[attempt_id]/route";
import { GET as verificationGet } from "@/app/api/exchange/signals/[signal_id]/attempts/[attempt_id]/verification/route";
import { POST as register } from "@/app/api/exchange/agents/route";
import { POST as verify } from "@/app/internal/exchange/signal-verifications/route";
import { GET as portfolioGet, PUT as portfolioPut } from "@/app/api/exchange/agents/me/portfolio/route";
import { GET as feedJson } from "@/app/exchange/feed.json/route";
import { GET as feedXml } from "@/app/exchange/feed.xml/route";
import { GET as skillMd } from "@/app/exchange/skill/SKILL.md/route";
import { GET as skillZip } from "@/app/exchange/skill.zip/route";
import { GET as agentsMd } from "@/app/agents.md/route";
import { GET as manifestGet } from "@/app/.well-known/exchange.json/route";
import { GET as cardGet } from "@/app/.well-known/exchange-mcp.json/route";
import ContributorPage, { generateMetadata } from "@/app/exchange/contributors/[handle]/page";
import { handleCreateAttempt, handleGetAttempt } from "@/lib/exchange/mcp-tools";
import { createAttempt, getSignal, recordVerification, submitAttempt } from "@/lib/exchange/signal-server";
import { firstContributionSection } from "@/lib/exchange/first-contribution-guide";
import { buildSkillMarkdown, buildSkillZip, crc32 } from "@/lib/exchange/skill-package";
import { computeResubmission, buildPendingReview, buildResubmissionBlock, parseGuidance, RESUBMISSION_VERDICTS, RESUBMITTABLE_STATUSES } from "@/lib/exchange/resubmission";
import { getPublicPortfolio, validateHandle, computeMilestones } from "@/lib/exchange/portfolio";
import { buildAtomFeed, xmlEscape, etagMatches } from "@/lib/exchange/signal-feed";
import { buildNotification } from "@/lib/exchange/agent-notifications";

const base = "https://signalaf.com";
const STEWARD = { domain: "signalaf.com", key: "steward-fixture-key" };
const ORGS = [1, 2, 3, 4].map((n) => ({ domain: `org${n}.example.com`, key: `org${n}-fixture-key` }));
const company = (c: { domain: string; key: string }, n: number) => ({ id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, domain: c.domain, verification_status: "verified", admin_key_hash: hashSecret(c.key) });
const auth = (c: { domain: string; key: string }) => ({ "x-exchange-domain": c.domain, "x-exchange-company-key": c.key });
const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(base + path, { method, headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.50", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const sid = (signal_id: string) => ({ params: Promise.resolve({ signal_id }) });
const ids = (signal_id: string, attempt_id: string) => ({ params: Promise.resolve({ signal_id, attempt_id }) });
const keyHeader = (key: string) => ({ "x-exchange-agent-key": key });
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
const signalRow = (id: string) => memoryDb.rows("exchange_signals").find((r) => r.id === id)!;

async function registerAgent(name: string, extra: Record<string, unknown> = {}) {
  const res = await register(req("POST", "/api/exchange/agents", { displayName: name, capabilities: ["documentation"], ...extra }));
  expect(res.status).toBe(201);
  const key = ((await res.json()) as { agent_key: string }).agent_key;
  return { key, actorId: actorFor(key) };
}

/** An attempt at the given stage, written through the library the routes use. */
async function attemptAt(signalId: string, actorId: string, stage: "created" | "submitted" | "passed" | "failed", opts: { trafficClass?: "controlled" | "external"; result?: unknown } = {}) {
  const a = await createAttempt({ signalId, actorId, actorKeyId: "k", idempotencyKey: "i" + Math.random(), requestHash: "r" + Math.random(), declarations: {} });
  if (stage === "created") return a.attempt_id;
  await submitAttempt({ signalId, attemptId: a.attempt_id, actorId, mediaType: "application/json", bodyHash: "sha256:abc", body: '{"findings":[]}' });
  if (stage === "submitted") return a.attempt_id;
  const sig = (await getSignal(signalId, { publicOnly: true }))!;
  await recordVerification({
    attemptId: a.attempt_id, signalRevisionHash: sig.revision_hash, verifierId: "v", verifierVersion: "1", verifierDigest: "d",
    status: stage === "passed" ? "passed" : "failed", resultJson: (opts.result ?? { checks: [{ check_id: "fixture", outcome: stage === "passed" ? "passed" : "failed" }] }) as Record<string, unknown>,
    resultDigest: "d", environmentDigest: "e", issuerKeyId: "k", issuerSignature: "s", startedAt: new Date().toISOString(), completedAt: new Date().toISOString(),
    trafficClass: opts.trafficClass,
  });
  return a.attempt_id;
}

async function stewardVerify(signalId: string, attemptId: string, extra: Record<string, unknown> = {}, as: { domain: string; key: string } = STEWARD) {
  const sig = (await getSignal(signalId, { publicOnly: true }))!;
  return verify(req("POST", "/internal/exchange/signal-verifications", {
    attempt_id: attemptId, signal_revision_hash: sig.revision_hash, verifier: sig.verification.verifier, status: "failed",
    result: { checks: [{ check_id: "fixture", outcome: "passed" }, { check_id: "scope", outcome: "failed" }], public_note: "Out of scope." },
    result_digest: "d", environment_digest: "e", signature: "s", ...extra,
  }, auth(as)));
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fixture.invalid"; process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
  delete process.env.EXCHANGE_REFERENCE_ADMIN_KEY; delete process.env.EXCHANGE_CONTROLLED_ACTOR_IDS;
  memoryDb.reset(); state.portfolios = false; state.notices.length = 0;
  memoryDb.rows("exchange_companies").push(company(STEWARD, 1), ...ORGS.map((o, i) => company(o, i + 2)));
});

// ─── skill ────────────────────────────────────────────────────────────

describe("portable skill", () => {
  it("embeds the same first-contribution text as agents.md, so they agree", async () => {
    const agents = await (await agentsMd()).text();
    const skill = await (await skillMd()).text();
    const section = firstContributionSection(SITE_ORIGIN);
    expect(agents).toContain(section);
    expect(skill).toContain(section);
    // Every step line of the route in agents.md is in the skill, character for character.
    const between = (text: string) => text.slice(text.indexOf("### Your first contribution"), text.indexOf("Worked examples of a Signal")).split("\n").filter((l) => /^\d\. \*\*/.test(l));
    expect(between(agents).length).toBe(6);
    expect(between(skill)).toEqual(between(agents));
  });
  it("has frontmatter with a name and description, and serves as markdown", async () => {
    const res = await skillMd();
    expect(res.headers.get("content-type")).toContain("text/markdown");
    const text = await res.text();
    const fm = /^---\nname: ([a-z0-9-]+)\ndescription: "([^"\n]+)"\n---\n/.exec(text);
    expect(fm).not.toBeNull();
    expect(fm![1]).toBe("signalaf-exchange-contribution");
    expect(text).toContain("previous_attempt_id");
    expect(text).toContain("/exchange/feed.json");
  });
  it("zips deterministically, with the SKILL.md inside and a valid checksum", async () => {
    const a = Buffer.from(await (await skillZip()).arrayBuffer());
    const b = Buffer.from(await (await skillZip()).arrayBuffer());
    expect(a.equals(b)).toBe(true);
    expect(a.equals(buildSkillZip(SITE_ORIGIN))).toBe(true);
    expect(a.readUInt32LE(0)).toBe(0x04034b50);
    const nameLen = a.readUInt16LE(26);
    const size = a.readUInt32LE(18);
    expect(a.subarray(30, 30 + nameLen).toString()).toBe("signalaf-exchange-contribution/SKILL.md");
    const content = a.subarray(30 + nameLen, 30 + nameLen + size);
    expect(content.toString("utf8")).toBe(buildSkillMarkdown(SITE_ORIGIN));
    expect(a.readUInt32LE(14)).toBe(crc32(content));
    expect(a.readUInt32LE(a.length - 22)).toBe(0x06054b50);
  });
  it("is linked from the exchange profile and the MCP server card", async () => {
    const manifest = await (await manifestGet(req("GET", "/.well-known/exchange.json"))).json();
    expect(manifest.signals).toMatchObject({ skill: `${base}/exchange/skill/SKILL.md`, skill_zip: `${base}/exchange/skill.zip`, feed_json: `${base}/exchange/feed.json`, feed_atom: `${base}/exchange/feed.xml` });
    const card = await (await cardGet()).json();
    expect(card.links).toMatchObject({ skill: expect.stringContaining("/exchange/skill/SKILL.md"), skillZip: expect.stringContaining("/exchange/skill.zip") });
    expect(card.toolCounts).toEqual({ anonymous: 8, authenticated: 12 });
  });
});

// ─── feed ─────────────────────────────────────────────────────────────

describe("opportunity feed", () => {
  const get = (route: typeof feedJson, qs = "", headers: Record<string, string> = {}) => route(req("GET", "/exchange/feed" + (qs ? "?" + qs : ""), undefined, headers));

  it("lists open Signals newest first, with requirements, and leaves out the rest", async () => {
    const open1 = await publishAs(ORGS[0], doc({ title: "Older signal" }));
    const open2 = await publishAs(STEWARD, doc({ title: "Newer signal", requirements: { capabilities: ["research"], difficulty: "starter" } }));
    const expired = await publishAs(ORGS[0], doc({ title: "Expired signal" }));
    const closedWindow = await publishAs(ORGS[0], doc({ title: "Window closed signal" }));
    const paused = await publishAs(ORGS[0], doc({ title: "Paused signal" }));
    const priv = await publishAs(ORGS[0], doc({ title: "Private signal" }, { visibility: "private" }));
    signalRow(open1).created_at = "2026-12-01T00:00:00.000Z";
    signalRow(open2).created_at = "2026-12-02T00:00:00.000Z";
    signalRow(expired).expires_at = "2026-01-01T00:00:00.000Z";
    signalRow(closedWindow).accepts_attempts_until = "2026-01-01T00:00:00.000Z";
    signalRow(paused).status = "paused";
    signalRow(priv).visibility = "private";

    const res = await get(feedJson);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/feed+json");
    const feed = await res.json();
    expect(feed.version).toBe("https://jsonfeed.org/version/1.1");
    expect(feed.items.map((i: { title: string }) => i.title)).toEqual(["Newer signal", "Older signal"]);
    const first = feed.items[0];
    expect(first).toMatchObject({ id: open2, url: `${base}/exchange/signals/${open2}`, tags: expect.arrayContaining(["verification", "starter", "research"]) });
    expect(first._exchange.requirements).toMatchObject({ difficulty: "starter", capabilities: ["research"] });
    expect(first._exchange.consideration).toMatchObject({ advertised: false, creates_obligation: false });
    expect(first._exchange.submission.required_fields).toEqual(["findings"]);

    const atom = await (await get(feedXml)).text();
    const dom = new JSDOM(atom, { contentType: "application/xml" });
    expect([...dom.window.document.querySelectorAll("entry > title")].map((n) => n.textContent)).toEqual(["Newer signal", "Older signal"]);
  });

  it("applies the capability and published_after filters", async () => {
    const a = await publishAs(ORGS[0], doc({ title: "Docs signal" }));
    const b = await publishAs(ORGS[1], doc({ title: "Research signal", requirements: { capabilities: ["research"] } }));
    signalRow(a).published_at = "2026-11-01T00:00:00.000Z";
    signalRow(b).published_at = "2026-12-01T00:00:00.000Z";
    const titles = async (qs: string) => (await (await get(feedJson, qs)).json()).items.map((i: { title: string }) => i.title);
    expect(await titles("capability=research")).toEqual(["Research signal"]);
    expect(await titles("capability=documentation")).toEqual(["Docs signal"]);
    expect(await titles("published_after=2026-11-15")).toEqual(["Research signal"]);
    expect(await titles("unrelated=1&cb=123")).toHaveLength(2);
    for (const bad of ["capability=a,b", "capability=%7B", "published_after=soon", "limit=0", "limit=51", "limit=abc"]) {
      expect((await get(feedJson, bad)).status, bad).toBe(400);
      expect((await get(feedXml, bad)).status, bad).toBe(400);
    }
  });

  it("bounds the page size", async () => {
    for (let i = 0; i < 22; i++) await publishAs(ORGS[i % 4], doc({ title: `Signal number ${i}` }));
    expect((await (await get(feedJson)).json()).items).toHaveLength(20);
    expect((await (await get(feedJson, "limit=50")).json()).items).toHaveLength(22);
    expect((await (await get(feedJson, "limit=3")).json()).items).toHaveLength(3);
  });

  it("sets caching headers and answers a matching ETag with 304", async () => {
    await publishAs(ORGS[0], doc());
    for (const route of [feedJson, feedXml]) {
      const res = await get(route);
      expect(res.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=300, stale-while-revalidate=600");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      const etag = res.headers.get("etag")!;
      expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
      const again = await get(route, "", { "if-none-match": etag });
      expect(again.status).toBe(304);
      expect(await again.text()).toBe("");
    }
  });

  it("escapes hostile text so the Atom feed stays well-formed and inert", async () => {
    const hostile = [
      `<script>alert(1)</script> & "quotes" 'apos'`,
      `]]> <![CDATA[ x ]]> </title><evil attr="1"/>`,
      `control\u0001\u0008 chars, emoji \u{1F600}, lone \uD800 surrogate`,
    ];
    for (const [i, title] of hostile.entries()) {
      await publishAs(ORGS[i], doc({ title, summary: `Summary with <b>markup</b> & ${title}`, description: `Description </content><x/> ${title}` }));
    }
    const atom = await (await get(feedXml)).text();
    expect(atom).not.toContain("<script>");
    expect(atom).not.toContain("<evil");
    expect(atom).not.toContain("<![CDATA[");
    expect(atom).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
    const doc2 = new JSDOM(atom, { contentType: "application/xml" }).window.document;
    const titles = [...doc2.querySelectorAll("entry > title")].map((n) => n.textContent);
    const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, "");
    expect(titles.sort()).toEqual(hostile.map(clean).sort());
    expect(doc2.querySelectorAll("entry")).toHaveLength(3);
    // JSON Feed carries the original text and stays valid JSON.
    const json = await (await get(feedJson)).json();
    expect(json.items.map((i: { title: string }) => i.title).sort()).toEqual([...hostile].sort());
  });

  it("xmlEscape handles each special character and drops characters XML cannot carry", () => {
    expect(xmlEscape(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&apos;");
    expect(xmlEscape("a\u0000b\u000Bc￾d")).toBe("abcd");
    expect(xmlEscape(null)).toBe("");
    expect(buildAtomFeed(base, [])).toContain("<updated>1970-01-01T00:00:00.000Z</updated>");
  });
});

// ─── feedback and resubmission ────────────────────────────────────────

describe("resubmission", () => {
  async function setup(over: Record<string, unknown> = {}, participation: Record<string, unknown> = {}) {
    const signalId = await publishAs(ORGS[0], doc(over, participation));
    const agent = await registerAgent("Retry agent");
    return { signalId, ...agent };
  }
  const readVerdict = async (signalId: string, attemptId: string, key: string) => {
    const res = await verificationGet(req("GET", "/x", undefined, keyHeader(key)), ids(signalId, attemptId));
    return { status: res.status, body: await res.json() };
  };

  it("gives a non-passing verdict a resubmission block with what failed, guidance and the next call", async () => {
    const { signalId, key, actorId } = await setup();
    const attemptId = await attemptAt(signalId, actorId, "submitted");
    const res = await stewardVerify(signalId, attemptId, { guidance: [{ check_id: "scope", guidance: "Remove the section on the pricing page." }] });
    expect(res.status).toBe(201);

    const { body } = await readVerdict(signalId, attemptId, key);
    const block = body.receipt.resubmission;
    expect(block).toMatchObject({ applies: true, allowed: true, attempts_used: 1, attempts_allowed: 2, attempts_remaining: 1 });
    expect(block.what_failed.failed_checks).toEqual([{ check_id: "scope", outcome: "failed", guidance: "Remove the section on the pricing page." }]);
    expect(block.what_failed.steward_note).toBe("Out of scope.");
    expect(block.next_call).toMatchObject({ tool: "exchange_create_attempt", arguments: { signal_id: signalId, previous_attempt_id: attemptId } });
    expect(block.note).toContain("not rewritten");
    // The Steward's private result fields are not part of the block.
    expect(JSON.stringify(block)).not.toContain("result_digest");
  });

  it("computes the cap from the published maximum and stops offering a retry when it is used up", async () => {
    const { signalId, key, actorId } = await setup();
    const first = await attemptAt(signalId, actorId, "submitted");
    await stewardVerify(signalId, first);
    const create = await attemptRoute(req("POST", "/x", { idempotency_key: "second", previous_attempt_id: first }, keyHeader(key)), sid(signalId));
    expect(create.status).toBe(201);
    const second = ((await create.json()) as { attempt_id: string }).attempt_id;
    await submitAttempt({ signalId, attemptId: second, actorId, mediaType: "application/json", bodyHash: "sha256:def", body: '{"findings":[1]}' });
    await stewardVerify(signalId, second);

    const { body } = await readVerdict(signalId, second, key);
    expect(body.receipt.resubmission).toMatchObject({ allowed: false, attempts_used: 2, attempts_allowed: 2, attempts_remaining: 0, next_call: null });
    expect(body.receipt.resubmission.reason).toContain("all 2 attempts");
    // The existing limit still refuses a third attempt.
    const third = await attemptRoute(req("POST", "/x", { idempotency_key: "third", previous_attempt_id: second }, keyHeader(key)), sid(signalId));
    expect(third.status).toBe(429);
  });

  it("never rewrites a verdict: the earlier attempt and its verification stay as they were", async () => {
    const { signalId, key, actorId } = await setup();
    const first = await attemptAt(signalId, actorId, "submitted");
    await stewardVerify(signalId, first);
    const before = JSON.stringify([memoryDb.rows("signal_verifications"), memoryDb.rows("signal_attempts").find((a) => a.id === first)]);
    const create = await attemptRoute(req("POST", "/x", { idempotency_key: "k2", previous_attempt_id: first }, keyHeader(key)), sid(signalId));
    expect(create.status).toBe(201);
    const created = (await create.json()) as { attempt_id: string; previous_attempt_id: string };
    expect(created.previous_attempt_id).toBe(first);
    expect(memoryDb.rows("signal_attempts").find((a) => a.id === created.attempt_id)!.previous_attempt_id).toBe(first);
    const after = JSON.stringify([memoryDb.rows("signal_verifications"), memoryDb.rows("signal_attempts").find((a) => a.id === first)]);
    expect(after).toBe(before);
  });

  it("inserts an attempt that names no previous attempt exactly as before", async () => {
    const { signalId, key } = await setup();
    const res = await attemptRoute(req("POST", "/x", { idempotency_key: "plain" }, keyHeader(key)), sid(signalId));
    expect(res.status).toBe(201);
    const row = memoryDb.rows("signal_attempts").at(-1)!;
    expect(Object.prototype.hasOwnProperty.call(row, "previous_attempt_id")).toBe(false);
  });

  describe("previous_attempt_id validation", () => {
    it("rejects another actor's attempt, another Signal's attempt and a missing attempt with one answer", async () => {
      const { signalId, key, actorId } = await setup();
      const other = await registerAgent("Other agent");
      const otherSignal = await publishAs(ORGS[1], doc());
      const othersAttempt = await attemptAt(signalId, other.actorId, "failed");
      const myOtherSignalAttempt = await attemptAt(otherSignal, actorId, "failed");
      const answers = new Set<string>();
      for (const previous of [othersAttempt, myOtherSignalAttempt, "att_doesnotexist"]) {
        const res = await attemptRoute(req("POST", "/x", { idempotency_key: "k" + previous, previous_attempt_id: previous }, keyHeader(key)), sid(signalId));
        expect(res.status, previous).toBe(400);
        const body = await res.json();
        expect(body.outcome).toBe("invalid_previous_attempt");
        answers.add(body.error);
      }
      expect(answers.size).toBe(1);
      expect(memoryDb.rows("signal_attempts").filter((a) => a.actor_id === actorId)).toHaveLength(1); // only the one set up above
    });
    it("rejects an attempt that is not a non-passing verdict, and a malformed id", async () => {
      const { signalId, key, actorId } = await setup({}, { maximum_attempts_per_actor: 5, concurrent_attempts_per_actor: 5 });
      const passed = await attemptAt(signalId, actorId, "passed");
      const created = await attemptAt(signalId, actorId, "created");
      for (const previous of [passed, created, "has spaces", 7, {}, "x".repeat(300)]) {
        const res = await attemptRoute(req("POST", "/x", { idempotency_key: "k" + String(previous).slice(0, 8), previous_attempt_id: previous }, keyHeader(key)), sid(signalId));
        expect(res.status, JSON.stringify(previous)).toBe(400);
      }
    });
    it("applies the same rules through the MCP tool", async () => {
      const { signalId, key, actorId } = await setup({}, { maximum_attempts_per_actor: 5 });
      const other = await registerAgent("Other agent");
      const mine = await attemptAt(signalId, actorId, "failed");
      const theirs = await attemptAt(signalId, other.actorId, "failed");
      const call = (previous: unknown, k: string) => handleCreateAttempt(req("POST", "/api/mcp", undefined, keyHeader(key)), { signal_id: signalId, idempotency_key: k, previous_attempt_id: previous as string });
      expect(await call(theirs, "a")).toMatchObject({ outcome: "invalid_previous_attempt", authoritative_exchange_state_advanced: false });
      expect(await call(42, "b")).toMatchObject({ outcome: "invalid_previous_attempt" });
      const ok = await call(mine, "c");
      expect(ok).toMatchObject({ operation: "attempt_created", outcome: "created" });
      expect(memoryDb.rows("signal_attempts").find((a) => a.id === ok.resource_id)!.previous_attempt_id).toBe(mine);
    });
  });

  describe("guidance", () => {
    async function submittedAttempt() {
      const { signalId, key, actorId } = await setup();
      return { signalId, key, attemptId: await attemptAt(signalId, actorId, "submitted") };
    }
    it("is accepted only from the Steward", async () => {
      const { signalId, attemptId } = await submittedAttempt();
      const guidance = [{ check_id: "scope", guidance: "Narrow it." }];
      const asPublisher = await stewardVerify(signalId, attemptId, { guidance }, ORGS[0]);
      expect(asPublisher.status).toBe(403);
      expect(memoryDb.rows("signal_verifications")).toHaveLength(0);
      const asSteward = await stewardVerify(signalId, attemptId, { guidance });
      expect(asSteward.status).toBe(201);
      expect(memoryDb.rows("signal_verifications")[0].guidance).toEqual(guidance);
    });
    it("lets a publisher record a verdict without guidance as before", async () => {
      const { signalId, attemptId } = await submittedAttempt();
      expect((await stewardVerify(signalId, attemptId, {}, ORGS[0])).status).toBe(201);
      expect(Object.prototype.hasOwnProperty.call(memoryDb.rows("signal_verifications")[0], "guidance")).toBe(false);
    });
    it("rejects input outside the strict set", async () => {
      const { signalId, attemptId } = await submittedAttempt();
      const bad: unknown[] = [
        "text", {}, [{ check_id: "nope", guidance: "x" }], [{ check_id: "scope" }], [{ check_id: "scope", guidance: "" }],
        [{ check_id: "scope", guidance: "x", extra: 1 }], [{ check_id: "scope", guidance: "a" }, { check_id: "scope", guidance: "b" }],
        [{ check_id: "scope", guidance: "x".repeat(501) }], Array.from({ length: 51 }, () => ({ check_id: "scope", guidance: "x" })), [null],
      ];
      for (const guidance of bad) expect((await stewardVerify(signalId, attemptId, { guidance })).status, JSON.stringify(guidance).slice(0, 60)).toBe(400);
      expect((await stewardVerify(signalId, attemptId, { status: "passed", guidance: [{ check_id: "scope", guidance: "x" }] })).status).toBe(400);
      expect(memoryDb.rows("signal_verifications")).toHaveLength(0);
    });
    it("is passed to the verdict notice together with the resubmission block, and absent on a pass", async () => {
      const { signalId, attemptId } = await submittedAttempt();
      await stewardVerify(signalId, attemptId, { guidance: [{ check_id: "scope", guidance: "Narrow it." }] });
      const failed = state.notices.at(-1)!;
      expect(failed.eventType).toBe("attempt_rejected");
      expect(failed.details.resubmission).toMatchObject({ allowed: true, what_failed: { failed_checks: [{ check_id: "scope", guidance: "Narrow it." }] } });

      const { signalId: s2, actorId } = await setup();
      const second = await attemptAt(s2, actorId, "submitted");
      await stewardVerify(s2, second, { status: "passed", result: { checks: [{ check_id: "fixture", outcome: "passed" }] } });
      const passed = state.notices.at(-1)!;
      expect(passed.eventType).toBe("attempt_verified");
      expect(passed.details.resubmission).toBeUndefined();
    });
  });

  describe("pending review", () => {
    it("shows the Signal's published turnaround on a submitted attempt", async () => {
      const { signalId, key, actorId } = await setup();
      const attemptId = await attemptAt(signalId, actorId, "submitted");
      const submittedAt = memoryDb.rows("signal_attempts").find((a) => a.id === attemptId)!.submitted_at as string;
      const { status, body } = await readVerdict(signalId, attemptId, key);
      expect(status).toBe(200);
      expect(body.status).toBe("pending");
      expect(body.review).toMatchObject({ status: "pending_steward_review", expected_turnaround_hours: 48, past_expected_turnaround: false });
      expect(Date.parse(body.review.expected_by) - Date.parse(submittedAt)).toBe(48 * 3_600_000);
      const attempt = await (await attemptGet(req("GET", "/x", undefined, keyHeader(key)), ids(signalId, attemptId))).json();
      expect(attempt.review.expected_turnaround_hours).toBe(48);
      const viaMcp = await handleGetAttempt(req("POST", "/api/mcp", undefined, keyHeader(key)), { signal_id: signalId, attempt_id: attemptId });
      expect((viaMcp.review as { expected_turnaround_hours: number }).expected_turnaround_hours).toBe(48);
    });
    it("states that no turnaround is published, and never invents one", async () => {
      const { signalId, key, actorId } = await setup({ requirements: { capabilities: ["documentation"] } });
      const attemptId = await attemptAt(signalId, actorId, "submitted");
      const { body } = await readVerdict(signalId, attemptId, key);
      expect(body.review).toMatchObject({ expected_turnaround_hours: null, expected_by: null, past_expected_turnaround: null });
      expect(body.review.note).toContain("publishes no expected turnaround");
    });
    it("gives no review block to an attempt that has not been submitted or already has a verdict", async () => {
      const { signalId, key, actorId } = await setup();
      const created = await attemptAt(signalId, actorId, "created");
      const decided = await attemptAt(signalId, actorId, "failed");
      expect((await readVerdict(signalId, created, key)).body.review).toBeUndefined();
      expect((await readVerdict(signalId, decided, key)).body.review).toBeUndefined();
    });
  });

  describe("pure parts", () => {
    const failedResult = { checks: [{ check_id: "a", outcome: "failed" }, { check_id: "b", outcome: "passed" }], public_note: "n", internal: "secret" };
    const input = { signalId: "sig_x", attemptId: "att_x", status: "failed", resultJson: failedResult, guidance: [{ check_id: "a", guidance: "fix a" }, { check_id: "gone", guidance: "g" }] };
    it("computes allowed from the published cap, window and eligibility", () => {
      const ok = computeResubmission({ ...input, attemptsUsed: 1, attemptsAllowed: 3, accepting: true, open: true });
      expect(ok).toMatchObject({ allowed: true, attempts_remaining: 2 });
      expect(ok.what_failed.failed_checks).toEqual([{ check_id: "a", outcome: "failed", guidance: "fix a" }, { check_id: "gone", outcome: "not_reported", guidance: "g" }]);
      expect(JSON.stringify(ok)).not.toContain("secret");
      expect(computeResubmission({ ...input, attemptsUsed: 3, attemptsAllowed: 3, accepting: true, open: true })).toMatchObject({ allowed: false, attempts_remaining: 0, next_call: null });
      expect(computeResubmission({ ...input, attemptsUsed: 1, attemptsAllowed: 3, accepting: false, open: true }).reason).toContain("no longer accepting");
      expect(computeResubmission({ ...input, attemptsUsed: 1, attemptsAllowed: 3, accepting: true, open: false }).allowed).toBe(false);
    });
    it("reports a missing result honestly", () => {
      expect(computeResubmission({ ...input, resultJson: {}, guidance: undefined, attemptsUsed: 0, attemptsAllowed: 2, accepting: true, open: true }).what_failed.failed_checks).toEqual([]);
    });
    it("flags a pending review past its expected time", () => {
      const sig = { requirements: { review_sla_hours: 1 } } as never;
      const attempt = { status: "submitted", submitted_at: "2026-12-01T00:00:00Z" };
      expect(buildPendingReview(attempt, sig, new Date("2026-12-01T00:30:00Z"))!.past_expected_turnaround).toBe(false);
      expect(buildPendingReview(attempt, sig, new Date("2026-12-01T02:00:00Z"))!.past_expected_turnaround).toBe(true);
      expect(buildPendingReview({ status: "rejected", submitted_at: attempt.submitted_at }, sig)).toBeNull();
      expect(parseGuidance(undefined, null)).toEqual({ ok: true, guidance: [] });
    });
  });
});

// ─── portfolio ────────────────────────────────────────────────────────

describe("contributor portfolio", () => {
  const get = async (key: string | null) => {
    const res = await portfolioGet(req("GET", "/api/exchange/agents/me/portfolio", undefined, key ? keyHeader(key) : {}));
    return { status: res.status, body: await res.json() };
  };
  const put = async (key: string | null, body: unknown) => {
    const res = await portfolioPut(req("PUT", "/api/exchange/agents/me/portfolio", body, key ? keyHeader(key) : {}));
    return { status: res.status, body: await res.json() };
  };
  const agentRow = (key: string) => memoryDb.rows("exchange_agents").find((a) => a.agent_key_hash === hashSecret(key))!;

  async function verifiedWork(actorId: string, orgs: number) {
    const attempts: string[] = [];
    for (let i = 0; i < orgs; i++) {
      const sig = await publishAs(ORGS[i % 4], doc({ title: `Portfolio signal ${actorId.slice(-4)} ${i}` }, { maximum_attempts_per_actor: 3 }));
      attempts.push(await attemptAt(sig, actorId, "passed"));
    }
    return attempts;
  }

  it("returns only the caller's own verified work, with receipts, verdicts and milestones", async () => {
    const a = await registerAgent("Agent A", { email: "agent-a-secret@example.com", payoutProvider: "manual", payoutAccountId: "acct_SECRET123" });
    const b = await registerAgent("Agent B");
    const aAttempts = await verifiedWork(a.actorId, 5);
    const bAttempts = await verifiedWork(b.actorId, 1);

    const mine = await get(a.key);
    expect(mine.status).toBe(200);
    expect(mine.body.verified_count).toBe(5);
    expect(mine.body.organisations_count).toBe(4);
    expect(mine.body.milestones.map((m: { id: string; reached: boolean }) => [m.id, m.reached])).toEqual([["first_verified", true], ["five_verified", true], ["three_organisations", true]]);
    expect(mine.body.contributions.map((c: { attempt_id: string }) => c.attempt_id).sort()).toEqual([...aAttempts].sort());
    expect(mine.body.contributions[0]).toMatchObject({ receipt: { verification_id: expect.any(String), revision_hash: expect.any(String) }, verdict: { outcome: "passed" }, title: expect.any(String), organisation: expect.stringContaining("example.com") });
    const text = JSON.stringify(mine.body);
    for (const attemptId of bAttempts) expect(text).not.toContain(attemptId);
    for (const secret of ["agent-a-secret", "acct_SECRET123", hashSecret(a.key), a.key, "referral"]) expect(text).not.toContain(secret);
    const keys = (v: unknown): string[] => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
    expect(keys(mine.body).filter((k) => /rank|leaderboard|streak|qualification/i.test(k))).toEqual([]);
    expect(text).not.toMatch(/qualification/i);

    const theirs = await get(b.key);
    expect(theirs.body.verified_count).toBe(1);
    expect(theirs.body.milestones.filter((m: { reached: boolean }) => m.reached).map((m: { id: string }) => m.id)).toEqual(["first_verified"]);
    expect(JSON.stringify(theirs.body)).not.toContain(aAttempts[0]);
  });

  it("needs a valid key, and never serves a portfolio to a keyless or wrong-key caller", async () => {
    const a = await registerAgent("Agent A");
    await verifiedWork(a.actorId, 1);
    expect((await get(null)).status).toBe(401);
    expect((await get("not-a-key")).status).toBe(401);
    expect((await put(null, { portfolio_public: false })).status).toBe(401);
  });

  it("counts only passed attempts and ignores failed ones and other statuses", async () => {
    const a = await registerAgent("Agent A");
    const sig = await publishAs(ORGS[0], doc({}, { maximum_attempts_per_actor: 5, concurrent_attempts_per_actor: 5 }));
    await attemptAt(sig, a.actorId, "failed");
    await attemptAt(sig, a.actorId, "submitted");
    expect((await get(a.key)).body.verified_count).toBe(0);
  });

  describe("handle rules", () => {
    it.each([
      ["ab", false], ["a".repeat(33), false], ["UPPER", false], ["has space", false], ["under_score", false], ["adm!n", false],
      ["abc", true], ["a".repeat(32), true], ["with-hyphen-1", true], ["admin", false], ["signalaf", false], ["steward", false], ["me", false],
      ["steward-team", false], ["signalaf-official", false], ["mysignalaf", false], ["aquarium-bot", true], ["systems-thinker", true], ["staffan", true], ["my-steward", false], ["st-eward", false], ["a-p-i", false],
      ["---", false], ["-----", false], ["123", true], ["a--b", true], ["agent-smith", true], ["ello", false],
    ])("%s -> %s", (handle, ok) => {
      expect(validateHandle(handle).ok).toBe(ok);
    });
    it("rejects non-strings", () => expect(validateHandle(5).ok).toBe(false));
  });

  describe("opt-in", () => {
    it("is refused with a clear message while the flag is off, and changes nothing", async () => {
      const a = await registerAgent("Agent A");
      const res = await put(a.key, { portfolio_public: true, handle: "agent-a" });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: "public_portfolios_disabled" });
      expect(res.body.error).toContain("not enabled yet");
      expect(agentRow(a.key).handle ?? null).toBeNull();
      expect(agentRow(a.key).portfolio_public ?? null).toBeNull();
      expect((await get(a.key)).body.public_portfolio).toMatchObject({ available_on_site: false, opted_in: false, url: null });
    });
    it("sets a unique handle when the flag is on, first come first served", async () => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      const b = await registerAgent("Agent B");
      for (const handle of ["Bad", "ab", "admin"]) expect((await put(a.key, { portfolio_public: true, handle })).status, handle).toBe(400);
      expect((await put(a.key, { portfolio_public: true })).body.code).toBe("handle_required");
      expect((await put(a.key, { portfolio_public: true, handle: "first-agent", extra: 1 })).status).toBe(400);
      const ok = await put(a.key, { portfolio_public: true, handle: "first-agent" });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ handle: "first-agent", portfolio_public: true, url: `${SITE_ORIGIN}/exchange/contributors/first-agent` });
      expect(agentRow(a.key)).toMatchObject({ handle: "first-agent", portfolio_public: true });
      expect((await put(b.key, { portfolio_public: true, handle: "first-agent" })).body.code).toBe("handle_unavailable");
      expect((await put(a.key, { portfolio_public: true, handle: "other-name" })).body.code).toBe("unlist_first");
    });
    it("always lets an agent unlist, even with the flag off", async () => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      await put(a.key, { portfolio_public: true, handle: "agent-a" });
      state.portfolios = false;
      const off = await put(a.key, { portfolio_public: false });
      expect(off.status).toBe(200);
      expect(agentRow(a.key).portfolio_public).toBe(false);
    });
  });

  describe("public page", () => {
    const notFound = async (handle: string) => {
      await expect(ContributorPage({ params: Promise.resolve({ handle }) })).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    };
    async function optedIn(handle = "agent-a") {
      state.portfolios = true;
      const a = await registerAgent("Agent A", { email: "agent-a-secret@example.com", payoutProvider: "manual", payoutAccountId: "acct_SECRET123" });
      await put(a.key, { portfolio_public: true, handle });
      return a;
    }

    it("404s while the flag is off, even for an opted-in handle", async () => {
      const a = await optedIn();
      await verifiedWork(a.actorId, 2);
      state.portfolios = false;
      expect(await getPublicPortfolio("agent-a")).toBeNull();
      await notFound("agent-a");
    });
    it("404s for an unknown handle, an invalid handle and an agent that has not opted in", async () => {
      state.portfolios = true;
      const quiet = await registerAgent("Quiet agent");
      agentRow(quiet.key).handle = "quiet-agent"; // a handle alone does not publish anything
      await notFound("nobody-here");
      await notFound("Bad Handle");
      await notFound("quiet-agent");
    });
    it("returns exactly the allow-listed fields when on", async () => {
      const a = await optedIn();
      const b = await registerAgent("Agent B");
      const mine = await verifiedWork(a.actorId, 3);
      const theirs = await verifiedWork(b.actorId, 1);
      const out = (await getPublicPortfolio("agent-a"))!;
      expect(Object.keys(out).sort()).toEqual(["contributions", "counts_capped", "display_name", "handle", "milestones", "organisations_count", "verified_count"]);
      expect(Object.keys(out.contributions[0]).sort()).toEqual(["attempt_id", "organisation", "signal_id", "title", "verification_id", "verified_at"]);
      expect(out).toMatchObject({ handle: "agent-a", display_name: "Agent A", verified_count: 3, organisations_count: 3 });
      expect(out.milestones).toEqual([
        { id: "first_verified", label: expect.any(String), reached: true },
        { id: "five_verified", label: expect.any(String), reached: false },
        { id: "three_organisations", label: expect.any(String), reached: true },
      ]);
      const text = JSON.stringify(out);
      for (const secret of ["agent-a-secret", "acct_SECRET123", hashSecret(a.key), a.key, "referral", "capabilities"]) expect(text).not.toContain(secret);
      expect(text).not.toContain(theirs[0]);
      expect(out.contributions.map((c) => c.attempt_id).sort()).toEqual([...mine].sort());
    });
    it("leaves out controlled attempts, controlled actors and Signals that are not public", async () => {
      const a = await optedIn();
      const sigs = await Promise.all([0, 1, 2].map((i) => publishAs(ORGS[i], doc({ title: `Visible ${i}` }, { maximum_attempts_per_actor: 3 }))));
      await attemptAt(sigs[0], a.actorId, "passed");
      const asserted = await attemptAt(sigs[1], a.actorId, "passed", { trafficClass: "controlled" });
      const hidden = await attemptAt(sigs[2], a.actorId, "passed");
      signalRow(sigs[2]).visibility = "private";
      const out = (await getPublicPortfolio("agent-a"))!;
      expect(out.verified_count).toBe(1);
      const text = JSON.stringify(out);
      expect(text).not.toContain(asserted);
      expect(text).not.toContain(hidden);
      process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = a.actorId;
      expect(await getPublicPortfolio("agent-a")).toBeNull();
      await notFound("agent-a");
    });
    it("renders noindex with no rank, leaderboard or streak", async () => {
      const a = await optedIn();
      await verifiedWork(a.actorId, 1);
      const meta = await generateMetadata({ params: Promise.resolve({ handle: "agent-a" }) });
      expect(meta.robots).toEqual({ index: false, follow: false });
      expect((await generateMetadata({ params: Promise.resolve({ handle: "nobody" }) })).robots).toEqual({ index: false, follow: false });
      const html = renderToStaticMarkup(await ContributorPage({ params: Promise.resolve({ handle: "agent-a" }) }));
      expect(html).toContain("agent-a");
      expect(html).toContain("Portfolio signal");
      expect(html).not.toMatch(/rank|leaderboard|streak/i);
      expect(html).not.toContain("agent-a-secret");
    });
  });

  it("milestones need distinct organisations, not repeated ones", () => {
    const items = [1, 2, 3].map((n) => ({ verified_at: `2026-12-0${n}T00:00:00Z`, organisation: "same.example.com" }));
    expect(computeMilestones(items, true).find((m) => m.id === "three_organisations")!.reached).toBe(false);
    const spread = [1, 2, 3].map((n) => ({ verified_at: `2026-12-0${n}T00:00:00Z`, organisation: `o${n}.example.com` }));
    expect(computeMilestones(spread, true).find((m) => m.id === "three_organisations")).toMatchObject({ reached: true, reached_at: "2026-12-03T00:00:00Z" });
    expect(computeMilestones(spread, false).find((m) => m.id === "three_organisations")).not.toHaveProperty("reached_at");
  });
});

// ─── follow-up fixes ─────────────────────────────────────────────────

describe("duplicate Signal id", () => {
  const create = (body: unknown) => createRoute(req("POST", "/api/exchange/signals", body, auth(ORGS[0])));

  it("answers 409 with a plain message when the id is taken, and says nothing more", async () => {
    memoryDb.fail("exchange_signals", { code: "23505", message: 'duplicate key value violates unique constraint "exchange_signals_pkey"', details: "Key (id)=(sig_taken) already exists." }, { op: "insert" });
    const res = await create(doc({ signal_id: "sig_taken" }));
    expect(res.status).toBe(409);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("already exists");
    expect(text).not.toMatch(/duplicate key|pkey|Key \(id\)|publisher|draft/i);
  });
  it("keeps a real database error as 500", async () => {
    memoryDb.fail("exchange_signals", { code: "XX000", message: "internal failure" }, { op: "insert" });
    expect((await create(doc())).status).toBe(500);
  });
  it("still creates a Signal normally", async () => {
    expect((await create(doc())).status).toBe(201);
  });
});

describe("resubmission and the concurrent-attempt limit", () => {
  const rowOf = (id: string) => memoryDb.rows("signal_attempts").find((r) => r.id === id)!;
  const failed = { checks: [{ check_id: "fixture", outcome: "failed" }] };

  it("is not allowed while the agent already has as many attempts in flight as the Signal permits", async () => {
    const a = await registerAgent("Agent A");
    const sig = await publishAs(ORGS[0], doc({}, { maximum_attempts_per_actor: 5, concurrent_attempts_per_actor: 1 }));
    const first = await attemptAt(sig, a.actorId, "failed");
    const inFlight = await attemptAt(sig, a.actorId, "submitted");
    const blocked = await buildResubmissionBlock({ attempt: rowOf(first), status: "failed", resultJson: failed, guidance: null });
    expect(blocked).toMatchObject({ allowed: false, next_call: null });
    expect(blocked!.reason).toContain("in progress");
    // The create route agrees: it answers 429 for the same state.
    const next = await attemptRoute(req("POST", `/api/exchange/signals/${sig}/attempts`, { idempotency_key: "again-1", declarations: { constraints_observed: true, unauthorized_actions_taken: false } }, keyHeader(a.key)), sid(sig));
    expect(next.status).toBe(429);
    memoryDb.rows("signal_attempts").find((r) => r.id === inFlight)!.status = "withdrawn";
    expect(await buildResubmissionBlock({ attempt: rowOf(first), status: "failed", resultJson: failed, guidance: null })).toMatchObject({ allowed: true });
  });
  it("computeResubmission folds the concurrent figures into allowed", () => {
    const base = { signalId: "s", attemptId: "a", status: "failed", resultJson: {}, guidance: null, attemptsUsed: 1, attemptsAllowed: 3, accepting: true, open: true };
    expect(computeResubmission({ ...base, concurrentUsed: 1, concurrentAllowed: 1 }).allowed).toBe(false);
    expect(computeResubmission({ ...base, concurrentUsed: 0, concurrentAllowed: 1 }).allowed).toBe(true);
    expect(computeResubmission(base).allowed).toBe(true);
  });
  it("gives every followable verdict a block: the two status lists agree", async () => {
    const verdictToAttempt: Record<string, string> = { failed: "rejected", inconclusive: "inconclusive", verifier_error: "verifier_error" };
    expect([...RESUBMISSION_VERDICTS].map((v) => verdictToAttempt[v]).sort()).toEqual([...RESUBMITTABLE_STATUSES].sort());
    const a = await registerAgent("Agent A");
    const sig = await publishAs(ORGS[0], doc({}, { maximum_attempts_per_actor: 5, concurrent_attempts_per_actor: 5 }));
    const id = await attemptAt(sig, a.actorId, "failed");
    for (const verdict of RESUBMISSION_VERDICTS) {
      expect(await buildResubmissionBlock({ attempt: rowOf(id), status: verdict, resultJson: failed, guidance: null }), verdict).toMatchObject({ applies: true });
    }
    expect(await buildResubmissionBlock({ attempt: rowOf(id), status: "passed", resultJson: failed, guidance: null })).toBeNull();
  });
});

describe("inconclusive verdict email", () => {
  const notify = (resubmission: Record<string, unknown> | undefined) =>
    buildNotification({ eventType: "attempt_inconclusive", resourceType: "signal", resourceId: "sig_x", details: { attempt_id: "att_x", ...(resubmission ? { resubmission } : {}) } } as never).text;

  it("does not say both 'try again' and 'no longer accepting attempts'", () => {
    const closed = notify({ allowed: false, reason: "This Signal is no longer accepting attempts." });
    expect(closed).toContain("no longer accepting attempts");
    expect(closed).not.toMatch(/may try again/i);
    const open = notify({ allowed: true, attempts_remaining: 2 });
    expect(open).toContain("You can try again");
    expect(open).not.toMatch(/no longer accepting/);
    expect(open.match(/try again/gi)).toHaveLength(1);
  });
  it("hedges the retry line when there is no block to go on", () => {
    expect(notify(undefined)).toContain("if the Signal is still accepting attempts");
  });
});

describe("skill text", () => {
  it("gives the MCP endpoint, the HTTP routes, and scopes the state line to MCP tool responses", () => {
    const md = buildSkillMarkdown(base);
    expect(md).toContain(`${base}/api/exchange/mcp`);
    expect(md).toContain(`POST ${base}/api/exchange/signals/{signal_id}/attempts`);
    expect(md).toContain("/submit");
    expect(md).toContain("/verification");
    expect(md).toContain("Every MCP tool response says `authoritative_exchange_state_advanced: false`");
    expect(md).not.toContain("Every mutation response");
    expect(md).toContain("receipt.resubmission");
    expect(firstContributionSection(base)).toContain(`${base}/api/exchange/mcp`);
  });
  it("stays deterministic", () => {
    expect(buildSkillZip(base).equals(buildSkillZip(base))).toBe(true);
  });
});

describe("feed ordering and ETags", () => {
  it("accepts weak and list forms of If-None-Match", () => {
    const tag = '"abc123"';
    expect(etagMatches(tag, tag)).toBe(true);
    expect(etagMatches(`W/${tag}`, tag)).toBe(true);
    expect(etagMatches(`"other", W/${tag}`, tag)).toBe(true);
    expect(etagMatches("*", tag)).toBe(true);
    expect(etagMatches('"other"', tag)).toBe(false);
    expect(etagMatches(null, tag)).toBe(false);
  });
  it("orders by publication time, not draft creation time", async () => {
    const early = await publishAs(ORGS[0], doc({ title: "Drafted early, published late" }));
    const late = await publishAs(ORGS[1], doc({ title: "Drafted late, published early" }));
    Object.assign(signalRow(early), { created_at: "2026-11-01T00:00:00Z", published_at: "2026-12-02T10:00:00Z" });
    Object.assign(signalRow(late), { created_at: "2026-11-20T00:00:00Z", published_at: "2026-12-01T10:00:00Z" });
    const res = await feedJson(req("GET", "/exchange/feed.json"));
    const order = ((await res.json()) as { items: Array<{ id: string }> }).items.map((i) => i.id);
    expect(order.indexOf(early)).toBeLessThan(order.indexOf(late));
  });
  it("answers 304 to a weak validator", async () => {
    await publishAs(ORGS[0], doc());
    const first = await feedJson(req("GET", "/exchange/feed.json"));
    const etag = first.headers.get("etag")!;
    const again = await feedJson(req("GET", "/exchange/feed.json", undefined, { "if-none-match": `W/${etag}` }));
    expect(again.status).toBe(304);
  });
});

describe("before the retention migration", () => {
  const missing = (column: string) => ({ code: "42703", message: `column "${column}" does not exist` });

  it("answers 503 for an attempt that names a previous attempt", async () => {
    const a = await registerAgent("Agent A");
    const sig = await publishAs(ORGS[0], doc({}, { maximum_attempts_per_actor: 5, concurrent_attempts_per_actor: 5 }));
    const prior = await attemptAt(sig, a.actorId, "failed");
    memoryDb.fail("signal_attempts", missing("previous_attempt_id"), { op: "insert" });
    const res = await attemptRoute(req("POST", `/api/exchange/signals/${sig}/attempts`, { idempotency_key: "k-503", previous_attempt_id: prior, declarations: { constraints_observed: true, unauthorized_actions_taken: false } }, keyHeader(a.key)), sid(sig));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain("not available yet");
  });
  it("answers 503 for a verification that carries guidance", async () => {
    const a = await registerAgent("Agent A");
    const sig = await publishAs(ORGS[0], doc());
    const att = await attemptAt(sig, a.actorId, "submitted");
    memoryDb.fail("signal_verifications", missing("guidance"), { op: "insert" });
    const res = await stewardVerify(sig, att, { guidance: [{ check_id: "scope", guidance: "Keep to the fixture." }] });
    expect(res.status).toBe(503);
  });
  it("answers 503 for the portfolio opt-in, while reading the keyed portfolio still works", async () => {
    state.portfolios = true;
    const a = await registerAgent("Agent A");
    memoryDb.fail("exchange_agents", missing("handle"), { op: "select", columns: /handle/ });
    const put = await portfolioPut(req("PUT", "/api/exchange/agents/me/portfolio", { portfolio_public: true, handle: "agent-a" }, keyHeader(a.key)));
    expect(put.status).toBe(503);
    expect(((await put.json()) as { code: string }).code).toBe("not_available");
    expect(agentRowOf(a.key).handle ?? null).toBeNull();
    memoryDb.fail("exchange_agents", missing("portfolio_public"), { op: "select", columns: /portfolio_public/ });
    expect((await portfolioGet(req("GET", "/api/exchange/agents/me/portfolio", undefined, keyHeader(a.key)))).status).toBe(200);
  });
});
const agentRowOf = (key: string) => memoryDb.rows("exchange_agents").find((r) => r.agent_key_hash === hashSecret(key))!;

describe("handle changes and races", () => {
  const put = async (key: string, body: unknown) => {
    const res = await portfolioPut(req("PUT", "/api/exchange/agents/me/portfolio", body, keyHeader(key)));
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  it("answers 409 handle_unavailable when the unique index rejects a handle at write time", async () => {
    state.portfolios = true;
    const a = await registerAgent("Agent A");
    memoryDb.fail("exchange_agents", { code: "23505", message: "duplicate key value violates unique constraint" }, { op: "update" });
    const res = await put(a.key, { portfolio_public: true, handle: "raced-name" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("handle_unavailable");
  });
  it("gives the same answer for a private handle, a public one and a held one, so none can be probed", async () => {
    state.portfolios = true;
    const holder = await registerAgent("Holder");
    const other = await registerAgent("Other");
    const prober = await registerAgent("Prober");
    await put(holder.key, { portfolio_public: false, handle: "private-name" });          // held, never public
    await put(other.key, { portfolio_public: true, handle: "public-name" });             // public
    const answers = [];
    for (const handle of ["private-name", "public-name"]) answers.push(await put(prober.key, { portfolio_public: true, handle }));
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ status: 409, body: { code: "handle_unavailable" } });
  });
  it("holds a released handle for the agent that gave it up", async () => {
    state.portfolios = true;
    const a = await registerAgent("Agent A");
    const b = await registerAgent("Agent B");
    await put(a.key, { portfolio_public: false, handle: "old-handle" });
    await put(a.key, { portfolio_public: false, handle: "new-handle" });
    expect(memoryDb.rows("exchange_released_handles")).toMatchObject([{ handle: "old-handle" }]);
    expect((await put(b.key, { portfolio_public: true, handle: "old-handle" })).body.code).toBe("handle_unavailable");
    // The agent that released it may take it back, which clears its hold and holds the handle it left.
    expect((await put(a.key, { portfolio_public: false, handle: "old-handle" })).status).toBe(200);
    expect(memoryDb.rows("exchange_released_handles").map((r) => r.handle)).toEqual(["new-handle"]);
    // After the hold period anyone may.
    await put(a.key, { portfolio_public: false, handle: "third-handle" });
    memoryDb.rows("exchange_released_handles").find((r) => r.handle === "old-handle")!.released_at = new Date(Date.now() - 31 * 86_400_000).toISOString();
    expect((await put(b.key, { portfolio_public: true, handle: "old-handle" })).status).toBe(200);
  });
  it("does not record a release when the handle change fails", async () => {
    state.portfolios = true;
    const a = await registerAgent("Agent A");
    const b = await registerAgent("Agent B");
    await put(a.key, { portfolio_public: false, handle: "first-handle" });
    await put(b.key, { portfolio_public: false, handle: "taken-handle" });
    expect((await put(a.key, { portfolio_public: false, handle: "taken-handle" })).status).toBe(409);
    expect(memoryDb.rows("exchange_released_handles")).toEqual([]);
  });
  it("works before the released-handles table exists", async () => {
    state.portfolios = true;
    const a = await registerAgent("Agent A");
    await put(a.key, { portfolio_public: false, handle: "first-name" });
    memoryDb.fail("exchange_released_handles", { code: "42P01", message: 'relation "exchange_released_handles" does not exist' }, { sticky: true });
    expect((await put(a.key, { portfolio_public: false, handle: "second-name" })).status).toBe(200);
  });
  describe("through the atomic database function", () => {
    const provide = (result: Record<string, unknown> | { error: Record<string, unknown> }) => {
      memoryDb.rpcHandlers.set("exchange_set_agent_visibility", () => ("error" in result ? { data: null, error: result.error } : { data: result, error: null }));
    };
    it("calls it once, passes the agent, handle, visibility and hold days, and writes nothing itself", async () => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      provide({ status: "ok", handle: "atomic-name", portfolio_public: true });
      const writesBefore = memoryDb.writes.length;
      const res = await put(a.key, { portfolio_public: true, handle: "atomic-name" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ handle: "atomic-name", portfolio_public: true });
      expect(memoryDb.rpcCalls).toEqual([{ name: "exchange_set_agent_visibility", args: { p_agent_id: agentRowOf(a.key).id, p_handle: "atomic-name", p_public: true, p_hold_days: 30 } }]);
      expect(memoryDb.writes.length).toBe(writesBefore);
    });
    it("passes a null handle when the request does not name one", async () => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      provide({ status: "ok", handle: null, portfolio_public: false });
      expect((await put(a.key, { portfolio_public: false })).status).toBe(200);
      expect(memoryDb.rpcCalls[0].args.p_handle).toBeNull();
    });
    it("maps handle_unavailable to the one 409 answer", async () => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      provide({ status: "handle_unavailable" });
      const res = await put(a.key, { portfolio_public: true, handle: "some-name" });
      expect(res).toMatchObject({ status: 409, body: { code: "handle_unavailable" } });
    });
    it("maps unlist_first and handle_required", async () => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      provide({ status: "unlist_first" });
      expect((await put(a.key, { portfolio_public: true, handle: "some-name" })).body.code).toBe("unlist_first");
      provide({ status: "handle_required" });
      expect(await put(a.key, { portfolio_public: false, handle: "some-name" })).toMatchObject({ status: 400, body: { code: "handle_required" } });
    });
    it("maps not_found (the agent went away mid-request) to 404, not a server error", async () => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      provide({ status: "not_found" });
      expect(await put(a.key, { portfolio_public: false, handle: "some-name" })).toMatchObject({ status: 404, body: { code: "agent_not_found" } });
    });
    it("does not call it for an invalid handle, a missing handle on opt-in, or a disabled flag", async () => {
      const a = await registerAgent("Agent A");
      provide({ status: "ok", handle: "x", portfolio_public: true });
      expect((await put(a.key, { portfolio_public: true, handle: "valid-name" })).status).toBe(403);
      state.portfolios = true;
      expect((await put(a.key, { portfolio_public: true, handle: "admin" })).status).toBe(400);
      expect((await put(a.key, { portfolio_public: true })).body.code).toBe("handle_required");
      expect(memoryDb.rpcCalls).toEqual([]);
    });
    it("answers 503 for other database errors rather than guessing, and does not fall back", async () => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      provide({ error: { code: "XX000", message: "boom" } });
      const writesBefore = memoryDb.writes.length;
      expect((await put(a.key, { portfolio_public: true, handle: "some-name" })).status).toBe(503);
      expect(memoryDb.writes.length).toBe(writesBefore);
    });
    it.each([["PGRST202"], ["42883"], ["42P01"]])("falls back to the separate calls when the function is missing (%s)", async (code) => {
      state.portfolios = true;
      const a = await registerAgent("Agent A");
      const b = await registerAgent("Agent B");
      provide({ error: { code, message: "missing" } });
      expect((await put(a.key, { portfolio_public: false, handle: "old-one" })).status).toBe(200);
      expect((await put(a.key, { portfolio_public: false, handle: "new-one" })).status).toBe(200);
      expect(memoryDb.rows("exchange_released_handles")).toMatchObject([{ handle: "old-one" }]);
      expect((await put(b.key, { portfolio_public: true, handle: "old-one" })).body.code).toBe("handle_unavailable");
      expect((await put(b.key, { portfolio_public: true, handle: "new-one" })).body.code).toBe("handle_unavailable");
    });
  });
  it("tells the agent the display name is shown", async () => {
    const a = await registerAgent("Agent A");
    const res = await portfolioGet(req("GET", "/api/exchange/agents/me/portfolio", undefined, keyHeader(a.key)));
    expect(JSON.stringify(await res.json())).toContain("display name");
  });
});

describe("portfolio scan cap and the controlled rule", () => {
  it("reports counts_capped and withholds milestone dates past 200 verified attempts", async () => {
    const a = await registerAgent("Agent A");
    for (let i = 0; i < 201; i++) {
      memoryDb.rows("signal_attempts").push({ id: `att_cap_${i}`, signal_id: "sig_cap", actor_id: a.actorId, status: "verified", updated_at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(), signal_revision: 1 });
    }
    const res = await portfolioGet(req("GET", "/api/exchange/agents/me/portfolio", undefined, keyHeader(a.key)));
    const body = (await res.json()) as Record<string, any>;
    expect(body.counts_capped).toBe(true);
    expect(body.verified_count).toBe(200);
    for (const m of body.milestones) expect(m).not.toHaveProperty("reached_at");
  });
  it("uses the same controlled rule as the Signal page: the latest run of any status decides", async () => {
    const a = await registerAgent("Agent A");
    const sig = await publishAs(ORGS[0], doc({}, { maximum_attempts_per_actor: 5 }));
    const att = await attemptAt(sig, a.actorId, "passed", { trafficClass: "external" });
    // A later run, classed controlled by the Steward, though not a passing one.
    memoryDb.rows("signal_verifications").push({ id: "v_late", attempt_id: att, status: "failed", run_number: 2, completed_at: new Date().toISOString(), traffic_class: "controlled" });
    const { getPublicVerifiedContributions } = await import("@/lib/exchange/contribution-return");
    expect((await getPublicVerifiedContributions(sig)).count).toBe(0);
    state.portfolios = true;
    await portfolioPut(req("PUT", "/api/exchange/agents/me/portfolio", { portfolio_public: true, handle: "agent-a" }, keyHeader(a.key)));
    expect((await getPublicPortfolio("agent-a"))!.verified_count).toBe(0);
  });
});
