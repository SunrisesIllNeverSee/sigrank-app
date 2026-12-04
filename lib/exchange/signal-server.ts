import "server-only";

/**
 * lib/exchange/signal-server.ts — Server-side ExchangeSignal operations.
 *
 * Handles signal CRUD, revision management, discovery, and the invariant
 * that no signal action can advance Contribution Exchange state.
 */

import { getExchangeAdmin, normalizeDomain, safeEqual } from "./server";
import { computeRevisionHash, generateSignalId, generateAttemptId, generateVerificationId } from "@/lib/exchange-gateway/src/signal-revision";
import { type ExchangeSignalInput, signalRequirements } from "@/lib/exchange-gateway/src/signal-schema";
import { effortBandsUpTo, normalizeCapability, requirementMirror, type EffortBand } from "./signal-requirements";
import { assertStarterAuthority } from "./starter-label";
import type { ExchangeSignal, SignalStatus, SignalType } from "@/lib/exchange-gateway/src/signal-types";
import { recordSignalLifecycle, signalTrafficClass } from "./signal-telemetry";
import { SignalNotAcceptingError, signalParticipation, type SignalParticipation } from "./signal-eligibility";
import { assignExperimentArms, type ExperimentArms } from "./experiments";
import { qualificationIdForAttempt, signQualification, verifyQualificationSignature } from "./qualification-signing";

const admin = () => getExchangeAdmin();

const PUBLIC_SIGNAL_STATUSES: SignalStatus[] = ["published", "paused", "closed", "expired", "withdrawn"];

// ─── Signal status transitions (§6.3) ────────────────────────────────────────

const VALID_TRANSITIONS: Record<SignalStatus, SignalStatus[]> = {
  draft: ["published"],
  published: ["paused", "closed", "expired", "withdrawn"],
  paused: ["published", "closed", "expired", "withdrawn"],
  closed: [],
  expired: [],
  withdrawn: [],
};

export function isValidTransition(from: SignalStatus, to: SignalStatus): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

// ─── Requirement mirrors ─────────────────────────────────────────────────────

/**
 * Filter columns derived from a 1.1 Signal's `requirements`. A 1.0 document
 * writes nothing, so publishing keeps working on a database that has not yet
 * been given the columns; the exception is a row that already carries mirror
 * values from an earlier revision, which are cleared.
 */
function requirementColumns(signal: ExchangeSignalInput, existing: Record<string, unknown>): Record<string, unknown> {
  if (signal.schema_version === "exchange-signal/1.1") return requirementMirror(signalRequirements(signal));
  const stale = existing.difficulty != null || existing.capabilities != null || existing.effort_band != null;
  return stale ? { difficulty: null, capabilities: null, effort_band: null } : {};
}

function starterPayload(signal: ExchangeSignalInput): { starter_confirmed_by_steward: true } | undefined {
  return signalRequirements(signal)?.difficulty === "starter" ? { starter_confirmed_by_steward: true } : undefined;
}

// ─── Create a new signal (draft) ─────────────────────────────────────────────

/** Raised when a Signal id is already in use. Says nothing about who holds it. */
export class SignalIdTakenError extends Error {
  constructor() {
    super("A Signal with this id already exists");
    this.name = "SignalIdTakenError";
  }
}

export async function createSignal(input: {
  publisherDomain: string;
  stewardDomain: string;
  signal: ExchangeSignalInput;
  keyId: string;
  /** True when the request carries the Steward's authority (see starter-label.ts). */
  stewardConfirmed?: boolean;
}): Promise<{ signal_id: string; revision: number; status: SignalStatus }> {
  assertStarterAuthority(input.signal, input.stewardConfirmed);
  const db = admin();
  const signalId = input.signal.signal_id ?? generateSignalId();
  const normalizedDomain = normalizeDomain(input.publisherDomain);
  const canonicalUrl = `${process.env.NEXT_PUBLIC_SITE_URL ?? "https://signalaf.com"}/api/exchange/signals/${signalId}`;

  // Insert signal row (draft status — no revision is created until publish)
  const { error: signalError } = await db.from("exchange_signals").insert({
    id: signalId,
    publisher_domain: normalizedDomain,
    steward_domain: normalizeDomain(input.stewardDomain),
    type: input.signal.type,
    status: "draft",
    current_revision: 0,
    canonical_url: canonicalUrl,
    visibility: input.signal.participation.visibility,
    challenge_kind: input.signal.challenge_kind ?? null,
    title: input.signal.title,
    summary: input.signal.summary,
    labels: input.signal.labels ?? [],
  });

  if (signalError) {
    if ((signalError as { code?: string }).code === "23505") throw new SignalIdTakenError();
    throw signalError;
  }

  return { signal_id: signalId, revision: 0, status: "draft" };
}

// ─── Publish a signal (creates immutable revision) ───────────────────────────

export async function publishSignal(input: {
  signalId: string;
  signal: ExchangeSignalInput;
  publisherDomain: string;
  stewardDomain: string;
  keyId: string;
  signature?: string;
  stewardConfirmed?: boolean;
}): Promise<{ signal_id: string; revision: number; revision_hash: string; canonical_url: string }> {
  assertStarterAuthority(input.signal, input.stewardConfirmed);
  const db = admin();
  const normalizedDomain = normalizeDomain(input.publisherDomain);

  // Get current signal state
  const { data: existing, error: fetchError } = await db.from("exchange_signals")
    .select("*")
    .eq("id", input.signalId)
    .maybeSingle();
  if (fetchError) throw fetchError;
  if (!existing) throw new Error("Signal not found");
  if (existing.publisher_domain !== normalizedDomain) {
    throw new Error("Not authorized: publisher domain mismatch");
  }
  if (!isValidTransition(existing.status, "published")) {
    throw new Error(`Cannot publish from status ${existing.status}`);
  }

  const revision = (existing.current_revision ?? 0) + 1;
  const canonicalUrl = existing.canonical_url;
  const now = new Date().toISOString();

  // Build the full signal document
  const signalDoc = {
    ...input.signal,
    signal_id: input.signalId,
    revision,
    canonical_url: canonicalUrl,
    publisher: {
      domain: normalizedDomain,
      steward: normalizeDomain(input.stewardDomain),
      issuer_id: `domain:${normalizedDomain}`,
      authentication_profile: {
        method: "existing_exchange_authentication",
        key_id: input.keyId,
      },
    },
    status: "published" as SignalStatus,
    timestamps: {
      ...input.signal.timestamps,
      published_at: now,
    },
  };

  const revisionHash = computeRevisionHash(signalDoc);

  // Insert immutable revision
  const { error: revError } = await db.from("exchange_signal_revisions").insert({
    signal_id: input.signalId,
    revision,
    canonical_document: signalDoc,
    revision_hash: revisionHash,
    publisher_key_id: input.keyId,
    publisher_signature: input.signature ?? null,
    published_at: now,
    accepts_attempts_until: input.signal.timestamps.accepts_attempts_until ?? null,
    expires_at: input.signal.timestamps.expires_at ?? null,
  });
  if (revError) throw revError;

  // Update signal current state
  const { error: updateError } = await db.from("exchange_signals").update({
    status: "published",
    current_revision: revision,
    updated_at: now,
    // Mirror mutable fields from the revision so the collection endpoint
    // can filter without joining to exchange_signal_revisions.
    // published_at is set on first publish (revision 1) and preserved
    // across subsequent revisions (see createRevision).
    published_at: now,
    visibility: input.signal.participation.visibility,
    expires_at: input.signal.timestamps.expires_at ?? null,
    accepts_attempts_until: input.signal.timestamps.accepts_attempts_until ?? null,
    verification_mode: input.signal.verification.mode,
    consideration_mode: input.signal.consideration.mode,
    ...requirementColumns(input.signal, existing),
  }).eq("id", input.signalId);
  if (updateError) throw updateError;

  // Record lineage
  await db.from("exchange_lineage").insert({
    signal_id: input.signalId,
    signal_revision_hash: revisionHash,
    event_type: "signal_published",
    payload: { revision, publisher: normalizedDomain, ...(input.stewardConfirmed && starterPayload(input.signal)) },
  });

  await recordSignalLifecycle("signal_published", {
    signal_id: input.signalId,
    signal_revision: revision,
    publisher_domain: normalizedDomain,
    traffic_class: "unclassified",
  });

  return { signal_id: input.signalId, revision, revision_hash: revisionHash, canonical_url: canonicalUrl };
}

// ─── Create a new revision of an already-published signal (§3.3) ─────────────
//
// Spec §3.3: "Material changes to requirements, verification, constraints,
// eligibility, or advertised consideration require a new immutable revision.
// Existing attempts continue to reference the revision under which they began."
//
// Unlike publishSignal, this does NOT require a status transition. The signal
// stays in its current status (typically "published"). This is the path PATCH
// uses for published/paused signals that need a material edit.

export async function createRevision(input: {
  signalId: string;
  signal: ExchangeSignalInput;
  publisherDomain: string;
  stewardDomain: string;
  keyId: string;
  signature?: string;
  stewardConfirmed?: boolean;
}): Promise<{ signal_id: string; revision: number; revision_hash: string; canonical_url: string }> {
  assertStarterAuthority(input.signal, input.stewardConfirmed);
  const db = admin();
  const normalizedDomain = normalizeDomain(input.publisherDomain);

  const { data: existing, error: fetchError } = await db.from("exchange_signals")
    .select("*")
    .eq("id", input.signalId)
    .maybeSingle();
  if (fetchError) throw fetchError;
  if (!existing) throw new Error("Signal not found");
  if (existing.publisher_domain !== normalizedDomain) {
    throw new Error("Not authorized: publisher domain mismatch");
  }
  // Revisions can only be added to signals that have been published at least
  // once (current_revision > 0). Drafts must use publishSignal.
  if (existing.current_revision === 0) {
    throw new Error("Cannot create a revision on a signal that has not been published");
  }
  // Terminal states (closed/withdrawn) cannot receive new revisions.
  if (["closed", "withdrawn"].includes(existing.status)) {
    throw new Error(`Cannot create a revision on a signal in status ${existing.status}`);
  }

  const revision = (existing.current_revision ?? 0) + 1;
  const canonicalUrl = existing.canonical_url;
  const now = new Date().toISOString();

  // Preserve the original published_at from the first revision so the
  // revision history is accurate. The new revision gets its own created_at
  // via the table default.
  const { data: firstRevision } = await db.from("exchange_signal_revisions")
    .select("published_at")
    .eq("signal_id", input.signalId)
    .eq("revision", 1)
    .maybeSingle();
  const originalPublishedAt = firstRevision?.published_at ?? now;

  // Build the full signal document. The status stays as the current status
  // (published or paused) — only the content changes via the new revision.
  const signalDoc = {
    ...input.signal,
    signal_id: input.signalId,
    revision,
    canonical_url: canonicalUrl,
    publisher: {
      domain: normalizedDomain,
      steward: normalizeDomain(input.stewardDomain),
      issuer_id: `domain:${normalizedDomain}`,
      authentication_profile: {
        method: "existing_exchange_authentication",
        key_id: input.keyId,
      },
    },
    status: existing.status as SignalStatus,
    timestamps: {
      ...input.signal.timestamps,
      created_at: originalPublishedAt,
      published_at: originalPublishedAt,
    },
  };

  const revisionHash = computeRevisionHash(signalDoc);

  // Insert immutable revision
  const { error: revError } = await db.from("exchange_signal_revisions").insert({
    signal_id: input.signalId,
    revision,
    canonical_document: signalDoc,
    revision_hash: revisionHash,
    publisher_key_id: input.keyId,
    publisher_signature: input.signature ?? null,
    published_at: now,
    accepts_attempts_until: input.signal.timestamps.accepts_attempts_until ?? null,
    expires_at: input.signal.timestamps.expires_at ?? null,
  });
  if (revError) throw revError;

  // Update signal current state — keep status, bump revision
  const { error: updateError } = await db.from("exchange_signals").update({
    current_revision: revision,
    updated_at: now,
    // Mirror mutable fields so the signals table stays useful for filtering
    // without joining to revisions. published_at is intentionally NOT
    // updated here — it preserves the original publication date from
    // revision 1 (set in publishSignal) so published_after filtering
    // reflects when the signal first went live, not when it was last edited.
    title: input.signal.title,
    summary: input.signal.summary,
    labels: input.signal.labels ?? [],
    challenge_kind: input.signal.challenge_kind ?? null,
    visibility: input.signal.participation.visibility,
    expires_at: input.signal.timestamps.expires_at ?? null,
    accepts_attempts_until: input.signal.timestamps.accepts_attempts_until ?? null,
    verification_mode: input.signal.verification.mode,
    consideration_mode: input.signal.consideration.mode,
    ...requirementColumns(input.signal, existing),
  }).eq("id", input.signalId);
  if (updateError) throw updateError;

  // Record lineage
  await db.from("exchange_lineage").insert({
    signal_id: input.signalId,
    signal_revision_hash: revisionHash,
    event_type: "signal_revision_created",
    payload: { revision, from_revision: existing.current_revision, publisher: normalizedDomain, ...(input.stewardConfirmed && starterPayload(input.signal)) },
  });

  return { signal_id: input.signalId, revision, revision_hash: revisionHash, canonical_url: canonicalUrl };
}

// ─── Transition signal status (pause/close/withdraw) ─────────────────────────

export async function transitionSignalStatus(input: {
  signalId: string;
  toStatus: SignalStatus;
  publisherDomain: string;
  keyId: string;
}): Promise<{ signal_id: string; status: SignalStatus }> {
  const db = admin();
  const normalizedDomain = normalizeDomain(input.publisherDomain);

  const { data: existing, error } = await db.from("exchange_signals")
    .select("*")
    .eq("id", input.signalId)
    .maybeSingle();
  if (error) throw error;
  if (!existing) throw new Error("Signal not found");
  if (existing.publisher_domain !== normalizedDomain) {
    throw new Error("Not authorized: publisher domain mismatch");
  }
  if (!isValidTransition(existing.status as SignalStatus, input.toStatus)) {
    throw new Error(`Cannot transition from ${existing.status} to ${input.toStatus}`);
  }

  const now = new Date().toISOString();
  const update: Record<string, unknown> = {
    status: input.toStatus,
    updated_at: now,
  };
  if (["closed", "withdrawn"].includes(input.toStatus)) {
    update.closed_at = now;
  }

  const { error: updateError } = await db.from("exchange_signals").update(update).eq("id", input.signalId);
  if (updateError) throw updateError;

  await db.from("exchange_lineage").insert({
    signal_id: input.signalId,
    event_type: `signal_${input.toStatus}`,
    payload: { from: existing.status, to: input.toStatus, publisher: normalizedDomain },
  });

  return { signal_id: input.signalId, status: input.toStatus };
}

// ─── Get a single signal (current published revision) ────────────────────────

/**
 * The stored revision is immutable and its revision_hash covers the document
 * as published, including status "published". Lifecycle changes after
 * publication (pause, close, withdraw, expire) are recorded on the signal row
 * only. Current-revision reads attach that live state as `lifecycle`, outside
 * the hashed content, so the served document still hashes to revision_hash.
 */
function withLifecycle(document: ExchangeSignal, row: { status?: unknown; closed_at?: unknown }, now: Date = new Date()): ExchangeSignal {
  if (typeof row.status !== "string") return document;
  const participation = signalParticipation({
    status: row.status,
    expires_at: document.timestamps?.expires_at ?? null,
    accepts_attempts_until: document.timestamps?.accepts_attempts_until ?? null,
  }, now);
  return {
    ...document,
    lifecycle: {
      status: row.status as SignalStatus,
      closed_at: typeof row.closed_at === "string" ? row.closed_at : null,
      accepting_attempts: participation.accepting_attempts,
      participation_reason: participation.reason,
    },
  };
}

export async function getSignal(signalId: string, options: { publicOnly?: boolean; revision?: number; revisionHash?: string } = {}): Promise<ExchangeSignal | null> {
  const db = admin();
  let query = db.from("exchange_signals").select("*").eq("id", signalId);
  if (options.publicOnly) {
    query = query.eq("visibility", "public").in("status", PUBLIC_SIGNAL_STATUSES);
  }
  const { data: signal, error } = await query.maybeSingle();
  if (error || !signal) return null;

  const selectedRevision = options.revision ?? signal.current_revision;
  if (options.revision !== undefined && (options.publicOnly || !Number.isInteger(selectedRevision) ||
      selectedRevision < 1 || selectedRevision > signal.current_revision || !options.revisionHash)) return null;

  // Get the committed revision, never a newer document for an existing attempt
  const { data: revision, error: revError } = await db.from("exchange_signal_revisions")
    .select("*")
    .eq("signal_id", signalId)
    .eq("revision", selectedRevision)
    .maybeSingle();
  if (revError || !revision || (options.revisionHash && revision.revision_hash !== options.revisionHash)) return null;

  const stored = { ...revision.canonical_document, revision_hash: revision.revision_hash } as ExchangeSignal;
  if (options.publicOnly && stored.participation?.visibility !== "public") return null;
  // Reads pinned to a specific revision (attempt verification) keep the stored document.
  return options.revision === undefined ? withLifecycle(stored, signal) : stored;
}

/** Only call after authenticating the attempt owner or Steward. */
export async function getAttemptSignal(attempt: Record<string, unknown>): Promise<ExchangeSignal | null> {
  if (typeof attempt.signal_id !== "string" || typeof attempt.signal_revision !== "number" ||
      typeof attempt.signal_revision_hash !== "string") return null;
  return getSignal(attempt.signal_id, { revision: attempt.signal_revision, revisionHash: attempt.signal_revision_hash });
}

export function qualificationMatchesAttempt(
  qual: Record<string, unknown>, attempt: Record<string, unknown>, verification: Record<string, unknown>, signal: ExchangeSignal,
): boolean {
  const scope = qual.scope_json as { kind?: unknown; value?: unknown; permitted_follow_on?: unknown } | null;
  return qual.subject_actor_id === attempt.actor_id &&
    qual.signal_id === attempt.signal_id && qual.signal_revision === attempt.signal_revision &&
    qual.attempt_id === attempt.id && qual.verification_id === verification.id &&
    qual.status === "qualified" && typeof qual.expires_at === "string" &&
    Date.parse(qual.expires_at) > Date.now() && qual.uses_remaining === 1 &&
    scope?.kind === "signal" && scope.value === attempt.signal_id &&
    Array.isArray(scope.permitted_follow_on) && scope.permitted_follow_on.length === 1 &&
    scope.permitted_follow_on[0] === "proposal_allowed" && signal.follow_on.mode === "proposal_allowed" &&
    qual.issuer_domain === signal.publisher.steward && qual.maximum_uses === 1 &&
    qual.id === qualificationIdForAttempt(String(attempt.id)) &&
    typeof attempt.signal_revision_hash === "string" &&
    verifyQualificationSignature(qual, verification, attempt.signal_revision_hash);
}

// ─── Get signal metadata row (works for drafts) ──────────────────────────────
//
// Unlike getSignal(), which returns null for drafts (no revision 0 exists),
// this returns the raw exchange_signals row including status. Used by the
// PATCH route to decide between publishSignal (draft → published) and
// createRevision (published/paused → new revision).

export async function getSignalMeta(signalId: string): Promise<{ status: SignalStatus; current_revision: number } | null> {
  const db = admin();
  const { data, error } = await db.from("exchange_signals")
    .select("status, current_revision")
    .eq("id", signalId)
    .maybeSingle();
  if (error || !data) return null;
  return { status: data.status as SignalStatus, current_revision: data.current_revision as number };
}

// ─── List signals with filters (§10.1) ───────────────────────────────────────

export interface SignalListFilters {
  /** Sort key, newest first. Defaults to draft creation time; the opportunity feed uses publication time. */
  order_by?: "created_at" | "published_at";
  domain?: string;
  type?: SignalType;
  status?: SignalStatus;
  label?: string;
  verification_mode?: string;
  consideration_mode?: string;
  accepting_attempts?: boolean;
  published_after?: string;
  expires_before?: string;
  /** Signals that list this capability in their requirements (case-insensitive). */
  capability?: string;
  difficulty?: "starter" | "standard" | "advanced";
  /** Signals whose declared effort is at or below this band. Signals that declare none are not returned. */
  max_effort?: EffortBand;
  cursor?: string;
  limit?: number;
}

export async function listSignals(filters: SignalListFilters): Promise<{
  signals: ExchangeSignal[];
  next_cursor: string | null;
}> {
  const db = admin();
  const limit = Math.min(filters.limit ?? 50, 100);

  // Draft creation time by default. The opportunity feed orders by publication time instead.
  const orderColumn = filters.order_by === "published_at" ? "published_at" : "created_at";
  let query = db.from("exchange_signals").select("*").order(orderColumn, { ascending: false, nullsFirst: false }).limit(limit + 1);

  // Public discovery is always bounded by visibility and published status.
  // User-provided filters may narrow this boundary, never replace it.
  query = query.eq("visibility", "public").in("status", PUBLIC_SIGNAL_STATUSES);
  if (filters.status) {
    query = query.eq("status", filters.status);
  }

  if (filters.domain) query = query.eq("publisher_domain", normalizeDomain(filters.domain));
  if (filters.type) query = query.eq("type", filters.type);
  if (filters.label) query = query.contains("labels", [filters.label]);
  if (filters.verification_mode) query = query.eq("verification_mode", filters.verification_mode);
  if (filters.consideration_mode) query = query.eq("consideration_mode", filters.consideration_mode);
  // published_after filters by the signal's publication date (mirrored
  // from revision 1's published_at), NOT by created_at (draft creation).
  // A signal drafted Monday and published Tuesday must be returned by
  // published_after=Tuesday.
  if (filters.capability) query = query.contains("capabilities", [normalizeCapability(filters.capability)]);
  if (filters.difficulty) query = query.eq("difficulty", filters.difficulty);
  if (filters.max_effort) query = query.in("effort_band", effortBandsUpTo(filters.max_effort));
  if (filters.published_after) query = query.gte("published_at", filters.published_after);
  // expires_before filters by the signal's expiration date (mirrored from
  // the current revision), NOT by created_at. This returns signals that
  // expire before the given timestamp.
  if (filters.expires_before) query = query.lte("expires_at", filters.expires_before);
  // accepting_attempts is applied in SQL (before pagination) so the cursor
  // is computed over the filtered set. This prevents pagination from
  // skipping signals that were filtered out post-fetch. A signal is
  // "accepting attempts" when: status is published, expires_at is in the
  // future (or null), AND accepts_attempts_until is in the future (or null).
  // Deadlines are exclusive (gt now), the same rule as signalParticipation().
  // One clock for the SQL filter and the lifecycle attached below, so the two agree.
  const now = new Date();
  if (filters.accepting_attempts) {
    const nowIso = now.toISOString();
    query = query
      .eq("status", "published")
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .or(`accepts_attempts_until.is.null,accepts_attempts_until.gt.${nowIso}`);
  }
  if (filters.cursor) query = query.lt(orderColumn, filters.cursor);

  const { data: rows, error } = await query;
  if (error) throw error;
  if (!rows) return { signals: [], next_cursor: null };

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? pageRows[pageRows.length - 1][orderColumn] ?? null : null;

  // Fetch the current revision for each signal
  const signalIds = pageRows.map((r: { id: string }) => r.id);
  if (signalIds.length === 0) return { signals: [], next_cursor: null };

  const { data: revisions, error: revError } = await db.from("exchange_signal_revisions")
    .select("signal_id, revision, revision_hash, canonical_document")
    .in("signal_id", signalIds)
    .order("revision", { ascending: false });

  if (revError) throw revError;

  // The immutable revision must match the parent's committed revision pointer.
  // A newly inserted (not yet committed) or formerly private revision must not
  // leak while the publisher updates the current revision and visibility.
  const currentBySignal = new Map(pageRows.map((r: { id: string; current_revision: number }) => [r.id, r.current_revision]));
  const visibleBySignal = new Map<string, ExchangeSignal>();
  for (const rev of revisions ?? []) {
    const document = { ...rev.canonical_document, revision_hash: rev.revision_hash } as ExchangeSignal;
    if (rev.revision === currentBySignal.get(rev.signal_id) && document.participation?.visibility === "public") {
      visibleBySignal.set(rev.signal_id, document);
    }
  }

  const signals = pageRows
    .map((r: { id: string; status?: unknown; closed_at?: unknown }) => {
      const document = visibleBySignal.get(r.id);
      return document ? withLifecycle(document, r, now) : undefined;
    })
    .filter((s): s is ExchangeSignal => s !== undefined)
    // The SQL filter above bounds the page with the same clock; the shared rule
    // has the last word (it also refuses a document deadline that does not
    // parse). A page can therefore come back short with a next_cursor:
    // callers page on next_cursor, never on page length.
    .filter((s) => !filters.accepting_attempts || s.lifecycle?.accepting_attempts === true);

  return { signals, next_cursor: nextCursor };
}

// ─── Check if a signal is accepting attempts ─────────────────────────────────

/**
 * Live participation state of a Signal's current revision, by the shared rule
 * in signal-eligibility.ts. A missing Signal or revision is `not_published`.
 */
export async function getSignalParticipation(signalId: string): Promise<SignalParticipation> {
  const db = admin();
  const { data: signal, error } = await db.from("exchange_signals")
    .select("status, current_revision")
    .eq("id", signalId)
    .maybeSingle();
  if (error || !signal) return { accepting_attempts: false, reason: "not_published" };
  if (signal.status !== "published") return signalParticipation({ status: signal.status });

  const { data: rev } = await db.from("exchange_signal_revisions")
    .select("accepts_attempts_until, expires_at")
    .eq("signal_id", signalId)
    .eq("revision", signal.current_revision)
    .maybeSingle();
  if (!rev) return { accepting_attempts: false, reason: "not_published" };
  return signalParticipation({ status: signal.status, expires_at: rev.expires_at, accepts_attempts_until: rev.accepts_attempts_until });
}

export async function isAcceptingAttempts(signalId: string): Promise<boolean> {
  return (await getSignalParticipation(signalId)).accepting_attempts;
}

// ─── Count active attempts for an actor ──────────────────────────────────────
//
// Spec §12.6: "inconclusive and verifier_error must not count against
// an actor's attempt limit unless the failure was caused by a malformed
// or prohibited submission." We exclude both unconditionally — the
// "unless" clause requires case-by-case judgment that the first release
// does not attempt to automate. An actor whose attempt got an
// inconclusive result or a verifier infrastructure failure is not
// penalized and may retry.
//
// withdrawn attempts also do not count (the actor abandoned them).

export async function countActorAttempts(signalId: string, actorId: string): Promise<number> {
  const db = admin();
  const { count, error } = await db.from("signal_attempts")
    .select("*", { count: "exact", head: true })
    .eq("signal_id", signalId)
    .eq("actor_id", actorId)
    .neq("status", "withdrawn")
    .neq("status", "inconclusive")
    .neq("status", "verifier_error");
  if (error) throw error;
  return count ?? 0;
}

// ─── Count concurrent (in-flight) attempts for an actor ──────────────────────
//
// Spec §6.1 / §10.2: concurrent_attempts_per_actor limits how many attempts
// an actor can have in an active (non-terminal) status at once. Active
// statuses are: created, submitted, verification_pending. Terminal statuses
// (verified, rejected, inconclusive, withdrawn, expired) do not count
// toward the concurrent limit.

export async function countConcurrentAttempts(signalId: string, actorId: string): Promise<number> {
  const db = admin();
  const { count, error } = await db.from("signal_attempts")
    .select("*", { count: "exact", head: true })
    .eq("signal_id", signalId)
    .eq("actor_id", actorId)
    .in("status", ["created", "submitted", "verification_pending"]);
  if (error) throw error;
  return count ?? 0;
}

// ─── Create an attempt (§10.2) ───────────────────────────────────────────────

let warnedExperimentColumn = false;
function warnExperimentColumnMissing() {
  if (warnedExperimentColumn) return;
  warnedExperimentColumn = true;
  console.warn("exchange: an experiment is on but signal_attempts.experiment_arms does not exist yet; attempts are being recorded without an arm. Apply the experiment migration.");
}

export async function createAttempt(input: {
  signalId: string;
  actorId: string;
  actorKeyId: string;
  idempotencyKey: string;
  requestHash: string;
  declarations: Record<string, unknown>;
  /** The attempt this one follows up. Already validated by validatePreviousAttempt. */
  previousAttemptId?: string;
}): Promise<{ attempt_id: string; signal_revision: number; signal_revision_hash: string; status: string; idempotent_replay: boolean }> {
  const db = admin();

  // Get the current published revision
  const { data: signal, error: sigError } = await db.from("exchange_signals")
    .select("status, current_revision")
    .eq("id", input.signalId)
    .maybeSingle();
  if (sigError) throw sigError;
  if (!signal) throw new Error("Signal not found");
  if (signal.status !== "published") {
    const refused = signalParticipation({ status: signal.status });
    throw new SignalNotAcceptingError(refused.reason, "Signal is not accepting attempts");
  }

  const { data: revision, error: revError } = await db.from("exchange_signal_revisions")
    .select("revision, revision_hash, accepts_attempts_until, expires_at")
    .eq("signal_id", input.signalId)
    .eq("revision", signal.current_revision)
    .maybeSingle();
  if (revError || !revision) throw new Error("Signal revision not found");

  // The same rule as discovery and the route checks, re-applied at write time.
  const participation = signalParticipation({
    status: signal.status,
    expires_at: revision.expires_at,
    accepts_attempts_until: revision.accepts_attempts_until,
  });
  if (!participation.accepting_attempts) {
    throw new SignalNotAcceptingError(
      participation.reason,
      participation.reason === "expired" ? "Signal has expired" : "Signal is no longer accepting attempts",
    );
  }

  // Check idempotency: same key + same request_hash = return existing.
  // This is a check-then-insert pattern. To handle concurrent duplicates
  // safely, we catch the 23505 unique violation on insert and re-read the
  // existing row (same pattern as the execution receipt route).
  const { data: existing } = await db.from("signal_attempts")
    .select("*")
    .eq("signal_id", input.signalId)
    .eq("actor_id", input.actorId)
    .eq("idempotency_key", input.idempotencyKey)
    .maybeSingle();

  if (existing) {
    if (!safeEqual(existing.request_hash, input.requestHash)) {
      throw new Error("Idempotency key reuse with different request content");
    }
    return {
      attempt_id: existing.id,
      signal_revision: existing.signal_revision,
      signal_revision_hash: existing.signal_revision_hash,
      status: existing.status,
      idempotent_replay: true,
    };
  }

  const attemptId = generateAttemptId();
  // Null unless an experiment is on, in which case the column is not written at all.
  let experimentArms: ExperimentArms | null = await assignExperimentArms(input.actorId);
  const attemptRow = {
    id: attemptId,
    signal_id: input.signalId,
    signal_revision: revision.revision,
    signal_revision_hash: revision.revision_hash,
    actor_id: input.actorId,
    actor_key_id: input.actorKeyId,
    status: "created",
    idempotency_key: input.idempotencyKey,
    request_hash: input.requestHash,
    declarations: input.declarations,
    // Written only when given, so an attempt without one inserts exactly as before.
    ...(input.previousAttemptId ? { previous_attempt_id: input.previousAttemptId } : {}),
  };
  let { error: insertError } = await db.from("signal_attempts").insert({ ...attemptRow, ...(experimentArms ? { experiment_arms: experimentArms } : {}) });
  if (insertError && experimentArms && (insertError.code === "42703" || /experiment_arms/.test(insertError.message ?? ""))) {
    // The column is not there yet: record the attempt without an arm rather than fail it.
    warnExperimentColumnMissing();
    experimentArms = null;
    ({ error: insertError } = await db.from("signal_attempts").insert(attemptRow));
  }

  if (insertError && input.previousAttemptId && (insertError.code === "42703" || /previous_attempt_id/.test(insertError.message ?? ""))) {
    throw new Error("Linking to a previous attempt is not available yet");
  }
  if (insertError) {
    // 23505 = unique violation. A concurrent duplicate with the same
    // (signal_id, actor_id, idempotency_key) won the insert race. Re-read
    // the existing row and classify: same request_hash = idempotent success,
    // different request_hash = conflict.
    if (insertError.code === "23505") {
      const { data: concurrent } = await db.from("signal_attempts")
        .select("*")
        .eq("signal_id", input.signalId)
        .eq("actor_id", input.actorId)
        .eq("idempotency_key", input.idempotencyKey)
        .maybeSingle();

      if (concurrent && safeEqual(concurrent.request_hash, input.requestHash)) {
        // Legitimate concurrent duplicate — idempotent success
        return {
          attempt_id: concurrent.id,
          signal_revision: concurrent.signal_revision,
          signal_revision_hash: concurrent.signal_revision_hash,
          status: concurrent.status,
          idempotent_replay: true,
        };
      }
      // Same idempotency key but different content — conflict
      throw new Error("Idempotency key reuse with different request content");
    }
    throw insertError;
  }

  await db.from("exchange_lineage").insert({
    signal_id: input.signalId,
    signal_revision_hash: revision.revision_hash,
    attempt_id: attemptId,
    event_type: "signal_attempt_created",
    payload: { actor_id: input.actorId },
  });

  await recordSignalLifecycle("attempt_started", {
    signal_id: input.signalId,
    signal_revision: revision.revision,
    attempt_id: attemptId,
    traffic_class: signalTrafficClass(input.actorId),
    experiment_arms: experimentArms,
  });

  return {
    attempt_id: attemptId,
    signal_revision: revision.revision,
    signal_revision_hash: revision.revision_hash,
    status: "created",
    idempotent_replay: false,
  };
}

// ─── Submit an attempt (§10.2) ───────────────────────────────────────────────

export async function submitAttempt(input: {
  signalId: string;
  attemptId: string;
  actorId: string;
  mediaType: string;
  bodyHash: string;
  body: string;
  artifactReferences?: Array<{ uri: string; digest: string }>;
}): Promise<{ attempt_id: string; status: string }> {
  const db = admin();
  const now = new Date().toISOString();

  const { data: attempt, error } = await db.from("signal_attempts")
    .select("*")
    .eq("id", input.attemptId)
    .eq("signal_id", input.signalId)
    .maybeSingle();
  if (error) throw error;
  if (!attempt) throw new Error("Attempt not found");
  if (attempt.actor_id !== input.actorId) throw new Error("Not authorized: actor mismatch");
  if (attempt.status !== "created") throw new Error(`Attempt is in status ${attempt.status}, cannot submit`);

  const { error: updateError } = await db.from("signal_attempts").update({
    status: "submitted",
    submission_json: { body: input.body, artifact_references: input.artifactReferences ?? [] },
    submission_body_hash: input.bodyHash,
    submission_media_type: input.mediaType,
    submitted_at: now,
    updated_at: now,
  }).eq("id", input.attemptId);
  if (updateError) throw updateError;

  await db.from("exchange_lineage").insert({
    signal_id: input.signalId,
    attempt_id: input.attemptId,
    submission_digest: input.bodyHash,
    event_type: "signal_attempt_submitted",
    payload: { media_type: input.mediaType },
  });

  await recordSignalLifecycle("attempt_submitted", {
    signal_id: input.signalId,
    signal_revision: typeof attempt.signal_revision === "number" ? attempt.signal_revision : null,
    attempt_id: input.attemptId,
    traffic_class: signalTrafficClass(input.actorId),
    experiment_arms: attempt.experiment_arms,
  });

  return { attempt_id: input.attemptId, status: "submitted" };
}

// ─── Get an attempt ──────────────────────────────────────────────────────────

export async function getAttempt(signalId: string, attemptId: string, actorId?: string): Promise<Record<string, unknown> | null> {
  const db = admin();
  let query = db.from("signal_attempts").select("*").eq("id", attemptId).eq("signal_id", signalId);
  if (actorId) query = query.eq("actor_id", actorId);
  const { data, error } = await query.maybeSingle();
  if (error || !data) return null;
  return data;
}

// ─── Withdraw an attempt ─────────────────────────────────────────────────────

export async function withdrawAttempt(input: {
  signalId: string;
  attemptId: string;
  actorId: string;
}): Promise<{ attempt_id: string; status: string }> {
  const db = admin();
  const now = new Date().toISOString();

  const { data: attempt, error } = await db.from("signal_attempts")
    .select("status, actor_id")
    .eq("id", input.attemptId)
    .eq("signal_id", input.signalId)
    .maybeSingle();
  if (error) throw error;
  if (!attempt) throw new Error("Attempt not found");
  if (attempt.actor_id !== input.actorId) throw new Error("Not authorized");
  if (!["created", "submitted", "verification_pending"].includes(attempt.status)) {
    throw new Error(`Cannot withdraw attempt in status ${attempt.status}`);
  }

  const { error: updateError } = await db.from("signal_attempts").update({
    status: "withdrawn",
    withdrawn_at: now,
    updated_at: now,
  }).eq("id", input.attemptId);
  if (updateError) throw updateError;

  return { attempt_id: input.attemptId, status: "withdrawn" };
}

// ─── Record a verification result (§8, §12) ──────────────────────────────────
// This is called by the internal verifier worker, NOT by agents.
// A verification result is authoritative for the signal attempt ONLY.
// It can NEVER advance exchange state.

export async function recordVerification(input: {
  attemptId: string;
  signalRevisionHash: string;
  verifierId: string;
  verifierVersion: string;
  verifierDigest: string;
  status: "passed" | "failed" | "inconclusive" | "verifier_error";
  resultJson: Record<string, unknown>;
  resultDigest: string;
  environmentDigest: string;
  issuerKeyId: string;
  issuerSignature: string;
  startedAt: string;
  completedAt: string;
  /** Steward classification for analytics only: "controlled" (our own run) or "external". */
  trafficClass?: "controlled" | "external";
  /** Steward guidance for the contributor, one entry per check. Already validated by the route. */
  guidance?: Array<{ check_id: string; guidance: string }>;
}): Promise<{ verification_id: string; status: string }> {
  const db = admin();
  const verificationId = generateVerificationId();

  // Defense-in-depth (Minor 4): verify the attempt is in a state that
  // can receive a verification result. A withdrawn or expired attempt
  // should not have a verification recorded against it — the Steward is
  // trusted, but this prevents stale worker jobs from corrupting state.
  const attemptColumns = "status, signal_id, signal_revision, signal_revision_hash, submission_body_hash, actor_id";
  let attemptRead = await db.from("signal_attempts")
    .select(`${attemptColumns}, experiment_arms`)
    .eq("id", input.attemptId)
    .maybeSingle();
  if (attemptRead.error && /experiment_arms/.test(attemptRead.error.message ?? "")) {
    // The experiments migration is not applied yet: read the columns that exist.
    attemptRead = await db.from("signal_attempts").select(attemptColumns).eq("id", input.attemptId).maybeSingle();
  }
  const attempt = attemptRead.data as Record<string, any> | null;
  if (!attempt) throw new Error("Attempt not found");
  if (["created", "withdrawn", "expired"].includes(attempt.status) || !attempt.submission_body_hash) {
    throw new Error(`Cannot record verification for attempt in status ${attempt.status}`);
  }

  if (attempt.signal_revision_hash !== input.signalRevisionHash) throw new Error("Verification revision does not match the submitted attempt");

  // Count existing verifications for this attempt to determine run_number
  const { count } = await db.from("signal_verifications")
    .select("*", { count: "exact", head: true })
    .eq("attempt_id", input.attemptId);
  const runNumber = (count ?? 0) + 1;

  const { error } = await db.from("signal_verifications").insert({
    id: verificationId,
    attempt_id: input.attemptId,
    signal_revision_hash: input.signalRevisionHash,
    verifier_id: input.verifierId,
    verifier_version: input.verifierVersion,
    verifier_digest: input.verifierDigest,
    run_number: runNumber,
    status: input.status,
    result_json: input.resultJson,
    result_digest: input.resultDigest,
    environment_digest: input.environmentDigest,
    issuer_key_id: input.issuerKeyId,
    issuer_signature: input.issuerSignature,
    started_at: input.startedAt,
    completed_at: input.completedAt,
    // The Steward's classification, when it gave one. Omitted otherwise so the
    // insert is unchanged for unclassified runs.
    ...(input.trafficClass ? { traffic_class: input.trafficClass } : {}),
    // Written only when the Steward gave guidance, so other runs insert unchanged.
    ...(input.guidance && input.guidance.length > 0 ? { guidance: input.guidance } : {}),
  });
  if (error && input.guidance?.length && (error.code === "42703" || /guidance/.test(error.message ?? ""))) {
    throw new Error("Verification guidance is not available yet");
  }
  if (error) throw error;

  // Update attempt status based on verification.
  // verifier_error gets its own distinct attempt status (not
  // verification_pending) so that §12.6 can be enforced: inconclusive
  // and verifier_error attempts do NOT count toward the attempt limit.
  const attemptStatus = input.status === "passed" ? "verified" :
    input.status === "failed" ? "rejected" :
    input.status === "inconclusive" ? "inconclusive" :
    input.status === "verifier_error" ? "verifier_error" : "verification_pending";

  await db.from("signal_attempts").update({
    status: attemptStatus,
    updated_at: new Date().toISOString(),
  }).eq("id", input.attemptId);

  await db.from("exchange_lineage").insert({
    attempt_id: input.attemptId,
    verification_id: verificationId,
    event_type: "signal_verification_recorded",
    payload: { status: input.status, run_number: runNumber },
  });

  await recordSignalLifecycle("verification_recorded", {
    signal_id: attempt.signal_id ?? null,
    signal_revision: attempt.signal_revision ?? null,
    attempt_id: input.attemptId,
    verification_id: verificationId,
    outcome: input.status,
    run_number: runNumber,
    repeat: attempt.status === "verified",
    traffic_class: signalTrafficClass(attempt.actor_id, input.trafficClass),
    experiment_arms: attempt.experiment_arms,
  });

  return { verification_id: verificationId, status: input.status };
}

// ─── Issue a qualification (§9) ──────────────────────────────────────────────

export class QualificationIssuanceError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

/** Explicitly invoked by the authenticated Steward route. All authority-bearing
 * fields are derived from canonical records, never from the submitted request. */
export async function issueQualification(input: {
  attemptId: string;
  verificationId: string;
  issuerDomain: string;
}): Promise<{ qualification_id: string; status: string; expires_at: string; idempotent_replay: boolean }> {
  const db = admin();
  const { data: attempt, error } = await db.from("signal_attempts").select("*").eq("id", input.attemptId).maybeSingle();
  if (error) throw error;
  if (!attempt) throw new QualificationIssuanceError("Attempt not found", 404);
  const signal = await getAttemptSignal(attempt);
  if (!signal || signal.publisher.steward !== normalizeDomain(input.issuerDomain)) {
    throw new QualificationIssuanceError("Not the designated Steward for this Signal", 403);
  }
  if (attempt.status !== "verified" || !attempt.submission_body_hash ||
      !signal.follow_on.qualification_required || signal.follow_on.mode !== "proposal_allowed") {
    throw new QualificationIssuanceError("Attempt is not eligible for qualification", 409);
  }
  const verification = await getVerification(input.attemptId);
  if (!verification || verification.id !== input.verificationId || verification.status !== "passed" ||
      verification.signal_revision_hash !== attempt.signal_revision_hash ||
      verification.verifier_id !== signal.verification.verifier.verifier_id ||
      verification.verifier_version !== signal.verification.verifier.version ||
      verification.verifier_digest !== signal.verification.verifier.digest ||
      typeof verification.result_digest !== "string" || !verification.result_digest) {
    throw new QualificationIssuanceError("Latest passed verification does not match the attempt", 409);
  }
  const current = await getSignalMeta(signal.signal_id);
  if (!current || !["published", "paused"].includes(current.status)) {
    throw new QualificationIssuanceError("Signal is not open for qualification issuance", 409);
  }
  const id = qualificationIdForAttempt(input.attemptId);
  const existingResult = (row: Record<string, unknown>) => {
    // Never renew, replace, or resurrect a consumed, revoked, or expired credential.
    if (!qualificationMatchesAttempt(row, attempt, verification, signal)) {
      throw new QualificationIssuanceError("Existing qualification cannot be reissued", 409);
    }
    return { qualification_id: id, status: "qualified", expires_at: String(row.expires_at), idempotent_replay: true };
  };
  const existing = await getQualification(id);
  // A row for this exact attempt and verification that was never usable may be
  // repaired by a retry: a failed lineage write, a crash before activation, or
  // a valid unused credential whose signature no longer checks (signing key
  // changed). Consumed, expired or Steward-revoked credentials are never reissued.
  const repairable = (r: Record<string, unknown>) =>
    r.attempt_id === attempt.id && r.verification_id === verification.id && r.subject_actor_id === attempt.actor_id && (
      r.status === "review_required" ||
      (r.status === "revoked" && r.revocation_reason === "lineage_write_failed") ||
      (r.status === "qualified" && r.uses_remaining === 1 && typeof r.expires_at === "string" &&
        Date.parse(r.expires_at) > Date.now() && typeof attempt.signal_revision_hash === "string" &&
        !verifyQualificationSignature(r, verification, attempt.signal_revision_hash)));
  if (existing && !repairable(existing)) return existingResult(existing);
  const now = Date.now();
  const signalExpiry = signal.timestamps.expires_at ? Date.parse(signal.timestamps.expires_at) : Infinity;
  const expires = Math.min(now + 24 * 60 * 60 * 1000, signalExpiry);
  if (!Number.isFinite(expires) || expires <= now) throw new QualificationIssuanceError("Signal has expired", 409);
  const expires_at = new Date(expires).toISOString();
  const row = signQualification({
    id, signal_id: attempt.signal_id, signal_revision: attempt.signal_revision,
    attempt_id: attempt.id, verification_id: verification.id,
    subject_actor_id: attempt.actor_id, status: "review_required",
    scope_json: { kind: "signal", value: attempt.signal_id, permitted_follow_on: ["proposal_allowed"] },
    expires_at, maximum_uses: 1, uses_remaining: 1, issuer_domain: signal.publisher.steward,
  }, verification, attempt.signal_revision_hash);

  if (existing) {
    // Repair in place, guarded on the state we read so a concurrent change wins.
    const { data: repaired, error: repairError } = await db.from("signal_qualifications")
      .update({ ...row, revocation_reason: null, revoked_at: null })
      .eq("id", id).eq("status", String(existing.status)).select("id").maybeSingle();
    if (repairError) throw repairError;
    if (!repaired) {
      const winner = await getQualification(id);
      if (winner) return existingResult(winner);
      throw new QualificationIssuanceError("Qualification changed during issuance; retry", 409);
    }
  } else {
    // Deterministic primary key is the concurrency guard. On duplicate, inspect
    // the winning record, not a new signature or renewed validity.
    const { error: insertError } = await db.from("signal_qualifications").insert(row);
    if (insertError) {
      if (insertError.code === "23505") {
        const winner = await getQualification(id);
        if (winner) return existingResult(winner);
      }
      throw insertError;
    }
  }
  const { error: lineageError } = await db.from("exchange_lineage").insert({
    signal_id: attempt.signal_id, signal_revision_hash: attempt.signal_revision_hash,
    attempt_id: attempt.id, verification_id: verification.id, qualification_id: id,
    event_type: existing ? "signal_qualification_reissued" : "signal_qualification_issued",
    payload: { actor_id: attempt.actor_id, expires_at, issuer_domain: signal.publisher.steward },
  });
  if (lineageError) {
    // Do not expose a credential without its lineage. Fail closed on a failed
    // audit write; a retry of the same issuance repairs this record.
    const { error: revokeError } = await db.from("signal_qualifications")
      .update({ status: "revoked", uses_remaining: 0, revocation_reason: "lineage_write_failed", revoked_at: new Date().toISOString() })
      .eq("id", id);
    if (revokeError) console.error("[exchange] qualification left review_required after lineage failure", { qualification_id: id, code: revokeError.code });
    throw lineageError;
  }
  // The pending row is never usable, even if a concurrent request reads it
  // before lineage is persisted. A crash leaves it review_required; a retry repairs it.
  const { data: activated, error: activationError } = await db.from("signal_qualifications")
    .update({ status: "qualified" }).eq("id", id).eq("status", "review_required").select("id").maybeSingle();
  if (activationError || !activated) throw activationError ?? new Error("Qualification activation failed");
  return { qualification_id: id, status: "qualified", expires_at, idempotent_replay: false };
}

/** For an already authorized attempt read. No credential is returned when
 * the latest verification, current scope, signature, or expiry is invalid. */
export async function getAttemptQualification(attempt: Record<string, unknown>, verification: Record<string, unknown> | null) {
  if (!verification || verification.status !== "passed" || attempt.status !== "verified") return null;
  const signal = await getAttemptSignal(attempt);
  if (!signal || !signal.follow_on.qualification_required) return null;
  const row = await getQualification(qualificationIdForAttempt(String(attempt.id)));
  if (!row || !qualificationMatchesAttempt(row, attempt, verification, signal)) return null;
  return { qualification_id: row.id, status: row.status, expires_at: row.expires_at, uses_remaining: row.uses_remaining,
    permitted_follow_on: ["proposal_allowed"], issuer_domain: row.issuer_domain, issuer_key_id: row.issuer_key_id };
}

// ─── Consume a qualification (when creating a proposal) ──────────────────────
//
// Uses optimistic locking to prevent race conditions: the UPDATE includes
// the expected uses_remaining value in its WHERE clause. If two concurrent
// requests both read uses_remaining=1, the first UPDATE succeeds (setting
// it to 0), and the second UPDATE matches zero rows (uses_remaining is no
// longer 1) — the second request gets null back and throws.

export async function consumeQualification(qualificationId: string, actorId: string): Promise<boolean> {
  const db = admin();
  const { data: qual, error } = await db.from("signal_qualifications")
    .select("*")
    .eq("id", qualificationId)
    .maybeSingle();
  if (error || !qual) throw new Error("Qualification not found");
  if (qual.subject_actor_id !== actorId) throw new Error("Not authorized: actor mismatch");
  if (qual.status !== "qualified") throw new Error(`Qualification is ${qual.status}, not qualified`);
  if (new Date(qual.expires_at) < new Date()) throw new Error("Qualification has expired");
  if (qual.uses_remaining <= 0) throw new Error("Qualification has no uses remaining");

  const newUsesRemaining = qual.uses_remaining - 1;
  const newStatus = newUsesRemaining === 0 ? "consumed" : "qualified";

  // Optimistic lock: include the expected uses_remaining in the WHERE
  // clause. If a concurrent request already decremented it, this update
  // matches zero rows and returns null — we detect the race and throw.
  const { data: updated, error: updateError } = await db.from("signal_qualifications")
    .update({
      uses_remaining: newUsesRemaining,
      status: newStatus,
    })
    .eq("id", qualificationId)
    .eq("uses_remaining", qual.uses_remaining)
    .eq("status", "qualified")
    .select()
    .maybeSingle();
  if (updateError) throw updateError;
  if (!updated) {
    throw new Error("Qualification could not be consumed — it may have been consumed concurrently, expired, or revoked");
  }

  return true;
}

// ─── Get verification result for an attempt ──────────────────────────────────

export async function getVerification(attemptId: string): Promise<Record<string, unknown> | null> {
  const db = admin();
  const { data, error } = await db.from("signal_verifications")
    .select("*")
    .eq("attempt_id", attemptId)
    .order("run_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  return data;
}

// ─── Get qualification ───────────────────────────────────────────────────────

export async function getQualification(qualificationId: string): Promise<Record<string, unknown> | null> {
  const db = admin();
  const { data, error } = await db.from("signal_qualifications")
    .select("*")
    .eq("id", qualificationId)
    .maybeSingle();
  if (error || !data) return null;
  return data;
}

// ─── Record proposal origin (§10.4, §13.6) ───────────────────────────────────

export async function recordProposalOrigin(input: {
  proposalId: string;
  originKind: "exchange_signal" | "unsolicited_opportunity" | "direct_request" | "other";
  signalId?: string;
  signalRevision?: number;
  signalRevisionHash?: string;
  attemptId?: string;
  verificationId?: string;
  qualificationId?: string;
  opportunityId?: string;
}): Promise<void> {
  const db = admin();
  const { error } = await db.from("contribution_proposal_origins").insert({
    proposal_id: input.proposalId,
    origin_kind: input.originKind,
    signal_id: input.signalId ?? null,
    signal_revision: input.signalRevision ?? null,
    signal_revision_hash: input.signalRevisionHash ?? null,
    attempt_id: input.attemptId ?? null,
    verification_id: input.verificationId ?? null,
    qualification_id: input.qualificationId ?? null,
    opportunity_id: input.opportunityId ?? null,
  });
  if (error) throw error;

  await db.from("exchange_lineage").insert({
    proposal_id: input.proposalId,
    signal_id: input.signalId,
    signal_revision_hash: input.signalRevisionHash,
    attempt_id: input.attemptId,
    verification_id: input.verificationId,
    qualification_id: input.qualificationId,
    event_type: "proposal_origin_recorded",
    payload: { origin_kind: input.originKind },
  });

  if (input.originKind === "exchange_signal") {
    let actorId: string | null = null;
    if (input.attemptId) {
      const { data } = await db.from("signal_attempts").select("actor_id").eq("id", input.attemptId).maybeSingle();
      actorId = typeof data?.actor_id === "string" ? data.actor_id : null;
    }
    await recordSignalLifecycle("proposal_linked", {
      signal_id: input.signalId ?? null,
      signal_revision: input.signalRevision ?? null,
      attempt_id: input.attemptId ?? null,
      verification_id: input.verificationId ?? null,
      proposal_id: input.proposalId,
      traffic_class: signalTrafficClass(actorId),
    });
  }
}
