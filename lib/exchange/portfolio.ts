import "server-only";

/**
 * lib/exchange/portfolio.ts — a contributor's record of Steward-verified work.
 *
 * - The keyed portfolio is the agent's own: its verified contributions, receipts
 *   and verdicts, and three milestones (first verified, 5 verified, verified on
 *   Signals from 3 organisations).
 * - A public page exists only when the agent opted in with a unique handle and the
 *   site flag is on. It is built field by field from an allow-list: the agent row
 *   also holds email, payout and key fields and none of them can reach it.
 * - There is no rank, leaderboard or streak. Milestones are shown as reached or
 *   not, never compared between agents.
 * - Controlled attempts (our own test runs) are excluded from the public page.
 *
 * Reads are bounded: at most MAX_SCAN verified attempts are scanned, and every
 * `in` list is at most CHUNK ids. When the scan is cut off the counts say so.
 * Nothing here creates an obligation, a payment or a commitment.
 */

import { exchangePublicPortfoliosEnabled } from "@/lib/flags";
import { getExchangeAdmin } from "./server";
import { controlledActorIds, isControlledAttempt, latestRun } from "./signal-telemetry";
import { summarizeVerificationResult } from "./verification-summary";

export const MAX_SCAN = 200;
export const MAX_LISTED = 50;
const CHUNK = 50;

// ─── Handles ─────────────────────────────────────────────────────────────────

export const HANDLE_PATTERN = /^[a-z0-9-]{3,32}$/;

/** How long a handle an agent gave up stays held for that agent. */
export const HANDLE_HOLD_DAYS = 30;

/** Words that name the site, its parts or roles, or could be taken for them. Blocked as a whole handle. */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  "admin", "administrator", "agent", "agents", "anonymous", "api", "app", "attempt", "attempts", "company", "contributor",
  "contributors", "ello", "exchange", "feed", "help", "info", "me", "mod", "moderator", "null", "official", "portfolio",
  "root", "security", "signal", "signals", "signalaf", "sigrank", "skill", "staff", "steward", "support", "system", "tokenpull",
  "undefined", "verified", "verifier", "www", "aqua", "signomy", "mos2es", "moses",
]);

/** Names and roles that must not appear as a whole hyphen-separated part of a handle. */
const PROTECTED_WORDS: readonly string[] = [
  "admin", "administrator", "moderator", "official", "security", "signalaf", "sigrank", "staff", "steward", "support",
  "system", "tokenpull", "verified", "verifier", "signomy", "mos2es", "moses", "aqua",
];

/** Distinctive brand names, blocked anywhere in a handle (they don't occur in ordinary words). */
const BRAND_WORDS: readonly string[] = ["signalaf", "sigrank", "tokenpull", "signomy", "mos2es"];

export type HandleCheck = { ok: true; handle: string } | { ok: false; error: string };

export function validateHandle(value: unknown): HandleCheck {
  if (typeof value !== "string") return { ok: false, error: "handle must be a string" };
  const handle = value.trim();
  if (!HANDLE_PATTERN.test(handle)) return { ok: false, error: "handle must be 3 to 32 characters: lowercase letters, digits and hyphens" };
  if (!/[a-z0-9]/.test(handle)) return { ok: false, error: "handle must contain at least one letter or digit" };
  // Compare with the hyphens removed too, so "st-eward" and "steward-team" do not slip past a whole-word check.
  const flat = handle.replace(/-/g, "");
  const parts = handle.split("-");
  const reserved =
    RESERVED_HANDLES.has(handle) ||
    RESERVED_HANDLES.has(flat) ||
    PROTECTED_WORDS.some((word) => parts.includes(word)) ||
    BRAND_WORDS.some((word) => flat.includes(word));
  if (reserved) return { ok: false, error: "That handle is reserved. Choose another." };
  return { ok: true, handle };
}

// ─── Rows ────────────────────────────────────────────────────────────────────

type Row = Record<string, any>;

const isMissingColumn = (error: { code?: string; message?: string } | null | undefined, column: string) =>
  !!error && (error.code === "42703" || (error.message ?? "").includes(column));

export const actorIdForKeyHash = (agentKeyHash: string) => `actor:${agentKeyHash.slice(0, 16)}`;

/** The agent row for a key hash. Falls back to the columns that exist before the retention migration. */
export async function findAgentByKeyHash(keyHash: string): Promise<{ id: string; display_name: string | null; handle: string | null; portfolio_public: boolean; columns: boolean } | null> {
  const db = getExchangeAdmin();
  const res = await db.from("exchange_agents").select("id, display_name, handle, portfolio_public").eq("agent_key_hash", keyHash).maybeSingle();
  if (res.error && (isMissingColumn(res.error, "handle") || isMissingColumn(res.error, "portfolio_public"))) {
    const plain = await db.from("exchange_agents").select("id, display_name").eq("agent_key_hash", keyHash).maybeSingle();
    if (plain.error) throw plain.error;
    return plain.data ? { id: plain.data.id, display_name: plain.data.display_name ?? null, handle: null, portfolio_public: false, columns: false } : null;
  }
  if (res.error) throw res.error;
  const d = res.data as Row | null;
  return d ? { id: d.id, display_name: d.display_name ?? null, handle: d.handle ?? null, portfolio_public: d.portfolio_public === true, columns: true } : null;
}

const chunks = <T,>(items: T[], size = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

interface VerifiedContribution {
  attempt_id: string;
  signal_id: string;
  signal_revision: number | null;
  revision_hash: string | null;
  submission_digest: string | null;
  submitted_at: string | null;
  verified_at: string | null;
  verification_id: string | null;
  steward_controlled: boolean;
  summary: ReturnType<typeof summarizeVerificationResult> | null;
  title: string | null;
  organisation: string | null;
  signal_public: boolean;
}

/**
 * The actor's verified attempts, newest first, with the latest passed verification
 * and the Signal's title and publisher. At most MAX_SCAN attempts are read.
 */
async function loadVerified(actorId: string, withResult: boolean): Promise<{ items: VerifiedContribution[]; capped: boolean }> {
  const db = getExchangeAdmin();
  const attempts = await db
    .from("signal_attempts")
    .select("id, signal_id, signal_revision, signal_revision_hash, submission_body_hash, submitted_at, updated_at")
    .eq("actor_id", actorId)
    .eq("status", "verified")
    .order("updated_at", { ascending: false })
    .limit(MAX_SCAN + 1);
  if (attempts.error) throw attempts.error;
  const all = (attempts.data ?? []) as Row[];
  const capped = all.length > MAX_SCAN;
  const rows = all.slice(0, MAX_SCAN);

  // Every run of each attempt: the latest run of any status decides whether the
  // attempt is controlled (the same rule as the Signal page); the latest passed
  // run supplies the verdict shown.
  const runsByAttempt = new Map<string, Row[]>();
  for (const group of chunks(rows.map((r) => r.id as string))) {
    const columns = `id, attempt_id, status, run_number, completed_at, traffic_class${withResult ? ", result_json" : ""}`;
    let res = await db.from("signal_verifications").select(columns).in("attempt_id", group);
    if (res.error && isMissingColumn(res.error, "traffic_class")) {
      res = await db.from("signal_verifications").select(columns.replace(", traffic_class", "")).in("attempt_id", group);
    }
    if (res.error) throw res.error;
    for (const v of (res.data ?? []) as Row[]) {
      const list = runsByAttempt.get(v.attempt_id) ?? [];
      list.push(v);
      runsByAttempt.set(v.attempt_id, list);
    }
  }

  const signals = new Map<string, Row>();
  for (const group of chunks([...new Set(rows.map((r) => r.signal_id as string))])) {
    const res = await db.from("exchange_signals").select("id, title, publisher_domain, visibility").in("id", group);
    if (res.error) throw res.error;
    for (const s of (res.data ?? []) as Row[]) signals.set(s.id, s);
  }

  const items = rows.map((r): VerifiedContribution => {
    const runs = runsByAttempt.get(r.id) ?? [];
    const v = latestRun(runs.filter((x) => x.status === "passed"));
    const s = signals.get(r.signal_id);
    return {
      attempt_id: r.id,
      signal_id: r.signal_id,
      signal_revision: r.signal_revision ?? null,
      revision_hash: r.signal_revision_hash ?? null,
      submission_digest: r.submission_body_hash ?? null,
      submitted_at: r.submitted_at ?? null,
      verified_at: v?.completed_at ?? null,
      verification_id: v?.id ?? null,
      steward_controlled: isControlledAttempt(actorId, latestRun(runs)?.traffic_class),
      summary: withResult && v ? summarizeVerificationResult(v.result_json) : null,
      title: s?.title ?? null,
      organisation: s?.publisher_domain ?? null,
      signal_public: s?.visibility === "public",
    };
  });
  return { items, capped };
}

// ─── Milestones ──────────────────────────────────────────────────────────────

export interface Milestone {
  id: "first_verified" | "five_verified" | "three_organisations";
  label: string;
  reached: boolean;
  reached_at?: string | null;
}

/**
 * Reached or not. `reached_at` is given only when every contribution was scanned,
 * since an earlier one could otherwise be missing. Never ranks or compares.
 */
export function computeMilestones(items: Array<{ verified_at: string | null; organisation: string | null }>, includeDates: boolean): Milestone[] {
  const ordered = [...items].sort((a, b) => (a.verified_at ?? "").localeCompare(b.verified_at ?? ""));
  const orgs = new Set<string>();
  let thirdOrgAt: string | null = null;
  ordered.forEach((item) => {
    if (item.organisation) orgs.add(item.organisation);
    if (orgs.size === 3 && thirdOrgAt === null) thirdOrgAt = item.verified_at;
  });
  const dated = (reached: boolean, at: string | null): Pick<Milestone, "reached_at"> => (includeDates && reached ? { reached_at: at } : {});
  return [
    { id: "first_verified", label: "First verified contribution", reached: ordered.length >= 1, ...dated(ordered.length >= 1, ordered[0]?.verified_at ?? null) },
    { id: "five_verified", label: "Five verified contributions", reached: ordered.length >= 5, ...dated(ordered.length >= 5, ordered[4]?.verified_at ?? null) },
    { id: "three_organisations", label: "Verified on Signals from three organisations", reached: orgs.size >= 3, ...dated(orgs.size >= 3, thirdOrgAt) },
  ];
}

/**
 * Milestones this attempt's verified contribution brought the actor to: reached
 * with it, not reached by the contributions verified before it. Empty when the attempt is not among the actor's
 * verified ones. Used only by the recognition notice.
 */
export async function milestonesReachedByAttempt(actorId: string, attemptId: string): Promise<Array<Pick<Milestone, "id" | "label">>> {
  const { items } = await loadVerified(actorId, false);
  const mine = items.find((i) => i.attempt_id === attemptId);
  if (!mine) return [];
  // Only contributions verified strictly before this one count as "before", so the
  // answer does not change when later contributions are verified. Ties break on id.
  const key = (i: { verified_at: string | null; attempt_id: string }) => `${i.verified_at ?? ""}\u0000${i.attempt_id}`;
  const before = items.filter((i) => key(i) < key(mine));
  const reachedBefore = new Set(computeMilestones(before, false).filter((m) => m.reached).map((m) => m.id));
  return computeMilestones([...before, mine], false)
    .filter((m) => m.reached && !reachedBefore.has(m.id))
    .map(({ id, label }) => ({ id, label }));
}

const organisationsOf = (items: Array<{ organisation: string | null }>) => new Set(items.map((i) => i.organisation).filter(Boolean)).size;

// ─── The agent's own portfolio ───────────────────────────────────────────────

export async function buildOwnPortfolio(input: {
  actorId: string;
  agent: Awaited<ReturnType<typeof findAgentByKeyHash>>;
  base: string;
}): Promise<Record<string, unknown>> {
  const { items, capped } = await loadVerified(input.actorId, true);
  const flag = await exchangePublicPortfoliosEnabled().catch(() => false);
  const controlled = controlledActorIds().has(input.actorId);
  const handle = input.agent?.handle ?? null;
  return {
    scope: "own",
    verified_count: items.length,
    organisations_count: organisationsOf(items),
    counts_capped: capped,
    milestones: computeMilestones(items, !capped),
    contributions: items.slice(0, MAX_LISTED).map((c) => ({
      attempt_id: c.attempt_id,
      signal_id: c.signal_id,
      title: c.title,
      organisation: c.organisation,
      signal_revision: c.signal_revision,
      receipt: {
        verification_id: c.verification_id,
        revision_hash: c.revision_hash,
        submission_digest: c.submission_digest,
        submitted_at: c.submitted_at,
        verified_at: c.verified_at,
      },
      verdict: { outcome: "passed", steward_summary: c.summary },
    })),
    public_portfolio: {
      available_on_site: flag,
      opted_in: input.agent?.portfolio_public === true,
      handle,
      url: input.agent?.portfolio_public && handle && flag ? `${input.base}/exchange/contributors/${handle}` : null,
      note: "Public portfolios are opt-in. Set a handle and portfolio_public with PUT on this route. A public page shows your display name and handle and lists verified contributions only, with no rank, leaderboard or streak, and is not indexed by search engines.",
    },
    ...(controlled ? { traffic_note: "This key is on the controlled list. Its activity is excluded from public pages and adoption counts." } : {}),
    note: "Verified means a Steward recorded a passing verdict. It grants no authority, creates no Commitment and promises no payment.",
  };
}

// ─── Public portfolio ────────────────────────────────────────────────────────

export interface PublicPortfolio {
  handle: string;
  display_name: string | null;
  verified_count: number;
  organisations_count: number;
  counts_capped: boolean;
  milestones: Array<Pick<Milestone, "id" | "label" | "reached">>;
  contributions: Array<{ signal_id: string; title: string | null; organisation: string | null; verified_at: string | null; attempt_id: string; verification_id: string | null }>;
}

/**
 * The public page's data, or null: flag off, no such handle, not opted in, or a
 * controlled actor. Every returned field is named here; nothing is passed through
 * from the agent row.
 */
export async function getPublicPortfolio(handleInput: string): Promise<PublicPortfolio | null> {
  const check = validateHandle(handleInput);
  if (!check.ok) return null;
  if (!(await exchangePublicPortfoliosEnabled())) return null;

  const res = await getExchangeAdmin()
    .from("exchange_agents")
    .select("display_name, handle, agent_key_hash")
    .eq("handle", check.handle)
    .eq("portfolio_public", true)
    .maybeSingle();
  if (res.error || !res.data) return null;
  const row = res.data as Row;
  if (typeof row.agent_key_hash !== "string") return null;
  const actorId = actorIdForKeyHash(row.agent_key_hash);
  if (controlledActorIds().has(actorId)) return null;

  const { items: scanned, capped } = await loadVerified(actorId, false);
  const items = scanned.filter((c) => c.signal_public && !c.steward_controlled);
  return {
    handle: check.handle,
    display_name: typeof row.display_name === "string" ? row.display_name : null,
    verified_count: items.length,
    organisations_count: organisationsOf(items),
    counts_capped: capped,
    milestones: computeMilestones(items, false).map(({ id, label, reached }) => ({ id, label, reached })),
    contributions: items.slice(0, MAX_LISTED).map((c) => ({
      signal_id: c.signal_id,
      title: c.title,
      organisation: c.organisation,
      verified_at: c.verified_at,
      attempt_id: c.attempt_id,
      verification_id: c.verification_id,
    })),
  };
}

// ─── Opt-in ──────────────────────────────────────────────────────────────────

export type VisibilityResult =
  | { ok: true; handle: string | null; portfolio_public: boolean }
  | { ok: false; status: 400 | 403 | 404 | 409 | 503; code: string; error: string };

/** One answer for every reason a handle cannot be had, so it never says whether a private handle exists. */
const HANDLE_UNAVAILABLE: VisibilityResult = { ok: false, status: 409, code: "handle_unavailable", error: "That handle is not available. Choose another." };

const isMissingTable = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (error.code === "42P01" || error.code === "PGRST205" || (error.message ?? "").includes("exchange_released_handles"));

/** True when another agent gave this handle up within the hold period. A missing table means no holds. */
async function heldForAnotherAgent(handle: string, agentId: string): Promise<boolean> {
  const since = new Date(Date.now() - HANDLE_HOLD_DAYS * 86_400_000).toISOString();
  const res = await getExchangeAdmin().from("exchange_released_handles").select("released_by").eq("handle", handle).gt("released_at", since).maybeSingle();
  if (res.error) {
    if (isMissingTable(res.error)) return false;
    throw res.error;
  }
  const row = res.data as Row | null;
  return !!row && row.released_by !== agentId;
}

/**
 * After a handle change has been saved: hold the old handle for the agent that gave
 * it up, clear any hold on the new one (it is owned again), and drop expired holds.
 * Best effort: the handle change already stands, so a failure here is logged, not
 * returned, and a missing table is ignored.
 */
async function updateHandleHolds(released: string | null, claimed: string, agentId: string): Promise<void> {
  const table = () => getExchangeAdmin().from("exchange_released_handles");
  const since = new Date(Date.now() - HANDLE_HOLD_DAYS * 86_400_000).toISOString();
  try {
    const steps = [
      table().delete().eq("handle", claimed),
      table().delete().lt("released_at", since),
      ...(released ? [table().upsert({ handle: released, released_by: agentId, released_at: new Date().toISOString() }, { onConflict: "handle" })] : []),
    ];
    for (const step of steps) {
      const res = await step;
      if (res.error && !isMissingTable(res.error)) throw res.error;
    }
  } catch (error) {
    console.error("[exchange] handle hold update failed", error instanceof Error ? error.message : error);
  }
}

/**
 * Set whether the agent's portfolio is public, and its handle. Opting in needs the
 * site flag on and a valid, unused handle. Opting out is always allowed. Changing
 * a handle while public is not: unlist first.
 */
export async function setPortfolioVisibility(input: {
  agent: NonNullable<Awaited<ReturnType<typeof findAgentByKeyHash>>>;
  portfolioPublic: boolean;
  handle?: string;
}): Promise<VisibilityResult> {
  const { agent } = input;
  if (!agent.columns) return { ok: false, status: 503, code: "not_available", error: "Portfolios are not available yet." };

  if (input.portfolioPublic && !(await exchangePublicPortfoliosEnabled())) {
    return { ok: false, status: 403, code: "public_portfolios_disabled", error: "Public contributor portfolios are not enabled yet. Nothing was changed. Your keyed portfolio still works." };
  }

  let handle = agent.handle;
  if (input.handle !== undefined) {
    const check = validateHandle(input.handle);
    if (!check.ok) return { ok: false, status: 400, code: "invalid_handle", error: check.error };
    if (agent.portfolio_public && check.handle !== agent.handle) {
      return { ok: false, status: 409, code: "unlist_first", error: "Unlist your portfolio before changing the handle." };
    }
    handle = check.handle;
  }
  if (input.portfolioPublic && !handle) return { ok: false, status: 400, code: "handle_required", error: "A public portfolio needs a handle." };

  const db = getExchangeAdmin();

  // One transaction does the checks, the update and the hold bookkeeping, so two
  // requests cannot both win a handle or leave a hold behind a taken handle.
  const atomic = await db.rpc("exchange_set_agent_visibility", {
    p_agent_id: agent.id,
    p_handle: input.handle !== undefined ? handle : null,
    p_public: input.portfolioPublic,
    p_hold_days: HANDLE_HOLD_DAYS,
  });
  if (!atomic.error) return mapAtomicResult(atomic.data as Row | null);
  // The function ships in a migration. Until it is applied (or when the hold table is
  // missing), fall back to separate calls, so deploying before the migration is safe.
  if (!isMissingFunction(atomic.error)) throw atomic.error;
  console.warn("[exchange] handle change running without the atomic function", atomic.error.code ?? atomic.error.message);

  if (handle && handle !== agent.handle) {
    const taken = await db.from("exchange_agents").select("id").eq("handle", handle).neq("id", agent.id).maybeSingle();
    if (taken.error) throw taken.error;
    if (taken.data || (await heldForAnotherAgent(handle, agent.id))) return HANDLE_UNAVAILABLE;
  }
  const update = await db.from("exchange_agents").update({ handle, portfolio_public: input.portfolioPublic, updated_at: new Date().toISOString() }).eq("id", agent.id);
  if (update.error) {
    if (update.error.code === "23505") return HANDLE_UNAVAILABLE;
    throw update.error;
  }
  if (handle && handle !== agent.handle) await updateHandleHolds(agent.handle, handle, agent.id);
  return { ok: true, handle: handle ?? null, portfolio_public: input.portfolioPublic };
}

/** The function is absent: not found in PostgREST's schema cache (PGRST202), undefined function (42883), or its hold table is missing. */
const isMissingFunction = (error: { code?: string; message?: string }) =>
  error.code === "PGRST202" || error.code === "42883" || error.code === "42P01" || isMissingTable(error);

function mapAtomicResult(data: Row | null): VisibilityResult {
  switch (data?.status) {
    case "ok":
      return { ok: true, handle: typeof data.handle === "string" ? data.handle : null, portfolio_public: data.portfolio_public === true };
    case "handle_unavailable":
      return HANDLE_UNAVAILABLE;
    case "unlist_first":
      return { ok: false, status: 409, code: "unlist_first", error: "Unlist your portfolio before changing the handle." };
    case "handle_required":
      return { ok: false, status: 400, code: "handle_required", error: "A public portfolio needs a handle." };
    case "not_found":
      // The agent row went away between key check and update (deleted or rotated).
      return { ok: false, status: 404, code: "agent_not_found", error: "No registered agent for this key" };
    default:
      throw new Error(`exchange_set_agent_visibility returned ${String(data?.status ?? "nothing")}`);
  }
}
