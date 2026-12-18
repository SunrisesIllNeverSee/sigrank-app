/**
 * lib/payload/schema.ts — zod Snapshot Payload v1.0 (CANON §I, snapshot_payload.md).
 *
 * The canonical signed JSON a local agent submits to POST /api/v1/snapshots.
 * Dependency-free (zod only) and safe to import from the route handler. The web
 * app never PRODUCES these — the agent does — but the submit endpoint validates
 * against this schema so producer and consumer agree on shape.
 *
 * Mirrors the field table in snapshot_payload.md exactly: window.type enum,
 * platform.primary enum, core_metrics ranges (compression_ratio [0,1],
 * prompt_complexity [0,100]), optional composites (drift_ratio precision-only),
 * tier enum 'free' | 'precision', and the agent signing block.
 */

import { z } from "zod";

/** window.type — the scoring window enum (snapshot_payload.md §window). */
export const windowTypeEnum = z.enum(["today", "7d", "30d", "90d", "all_time"]);

/**
 * platform.primary — the AI platform enum (snapshot_payload.md §platform).
 *
 * 'omp' (oh-my-pi, P.08) is appended, never folded into 'pi' — P.04 is the older
 * pi-agent that omp forked from. Kept as bare string literals with no interleaved
 * comments: the cross-repo parity test extracts this array with a regex that splits
 * on commas, so a comment inside the brackets would be read as an enum member.
 */
export const platformPrimaryEnum = z.enum([
  "claude",
  "chatgpt",
  "gemini",
  "pi",
  "codex",
  "devin",
  "multi",
  "other",
  "omp",
]);

/** tier — submission tier (snapshot_payload.md §tier). */
export const payloadTierEnum = z.enum(["free", "precision"]);

/** ISO-8601 datetime string. */
const isoDateTime = z.string().datetime({ offset: true });

/**
 * snapshotPayloadSchema — Schema v1.0 / v1.1 (snapshot_payload.md).
 * FAIL-CLOSED: every object is `.strict()`, so an unexpected/extra field is REJECTED
 * (status:'rejected', reason:'schema_invalid') — never silently stripped. This is the
 * P1-2 ingest gate: an allowlist enforced at the boundary, not a denylist. Bump
 * schema_version to evolve the shape; do not relax strictness for forward-compat.
 *
 * v1.1 (2026-07-02): adds the optional `source_attestation` block (S1.3 anti-gaming).
 * v1.0 payloads are still accepted — attestation is optional, not required. The server
 * cross-checks attestation across submissions when present (tampering detection).
 */
export const sourceAttestationSchema = z
  .object({
    path_hash: z.string().min(1),
    content_hash: z.string().min(1),
    mtime: z.number(),
    size: z.number().int().min(0),
    lines: z.number().int().min(0),
    first_ts: isoDateTime.nullable().optional(),
    last_ts: isoDateTime.nullable().optional(),
  })
  .strict();

/**
 * Optional Tokenpull Integrity block (signed with the snapshot). Evidence summary
 * only: scores and counts, never text, line numbers or session ids. Check and
 * code names are free-form lowercase identifiers so new checks need no deploy;
 * the shape is bounded so the block cannot be used to smuggle free text.
 */
const integrityName = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,47}$/)
  .refine((n) => !["__proto__", "constructor", "prototype"].includes(n), "reserved name");
export const integrityCheckSchema = z
  .object({
    // flags and score are both null when the check did not run.
    flags: z.number().int().min(0).max(1_000_000).nullable(),
    score: z.number().min(-1_000_000).max(1_000_000).nullable(),
    codes: z.record(integrityName, z.number().int().min(0).max(1_000_000)),
  })
  .strict()
  .refine((c) => Object.keys(c.codes).length <= 40, "too many codes");
export const integrityBlockSchema = z
  .object({
    tool: z.literal("tokenpull-integrity"),
    version: z.string().regex(/^[0-9A-Za-z.+-]{1,32}$/),
    hash: z.string().regex(/^[0-9a-f]{16}$/),
    window: z.enum(["7d", "30d", "90d", "all"]),
    checks: z
      .record(integrityName, integrityCheckSchema)
      .refine((c) => Object.keys(c).length <= 20, "too many checks"),
    flagCount: z.number().int().min(0).max(10_000_000),
  })
  .strict();

export const snapshotPayloadSchema = z
  .object({
    schema_version: z.union([z.literal("1.0"), z.literal("1.1")]),
    codename: z.string().min(1),
    device_id: z.string().uuid(),
    submitted_at: isoDateTime,

    // D1 consent tracking (migration 0029): the agent sends these so the server
    // can record which terms/privacy version the operator acknowledged. Optional
    // — v1.0 payloads without them are still accepted (backward compat).
    consent_acknowledged: z.boolean().optional(),
    terms_version: z.string().optional(),
    privacy_version: z.string().optional(),

    window: z
      .object({
        type: windowTypeEnum,
        start: isoDateTime,
        end: isoDateTime,
      })
      .strict(),

    platform: z
      .object({
        primary: platformPrimaryEnum,
        models: z.array(z.string()).optional().default([]),
        // Optional label for the platform's counting method (e.g. "devin-2").
        // When it changes, lifetime totals restart from that submission
        // (lib/board/batched-windows-core.ts).
        counting_version: z.string().min(1).max(64).optional(),
      })
      .strict(),

    core_metrics: z
      .object({
        compression_ratio: z.number().min(0).max(1),
        prompt_complexity: z.number().min(0).max(100),
        cross_thread_score: z.number().int(),
        session_depth_avg: z.number().min(0),
        // token_throughput (M.05) is a deprecated word-era metric: the server RE-derives
        // it from pillars (bridge.ts) and the board mutes it (RS01 weight 0), so the
        // submitted value is validated-then-discarded. Platforms without a per-message
        // throughput (e.g. codex) legitimately send null — accept it instead of rejecting
        // the whole snapshot as schema_invalid. Nullable + optional for the coming drop.
        token_throughput: z.number().min(0).nullable().optional(),
      })
      .strict(),

    background_metrics: z
      .object({
        message_volume: z.number().int().min(0),
        account_age_days: z.number().int().min(0),
        total_messages_lifetime: z.number().int().min(0),
      })
      .strict(),

    // composites — optional; agent may pre-compute or leave to the server.
    // drift_ratio is precision-tier only (null/absent on free tier).
    composites: z
      .object({
        signa_rate: z.number().optional(),
        signal_force: z.number().optional(),
        drift_ratio: z.number().nullable().optional(),
        // v1.1: edit-longevity ratio (agent-side anti-gaming metric).
        edit_longevity: z.number().min(0).max(1).optional(),
      })
      .strict()
      .partial()
      .optional(),

    raw_telemetry: z
      .object({
        sessions_count: z.number().int().min(0),
        turns_total: z.number().int().min(0),
        tokens_total: z.number().int().min(0),
        tokens_input_fresh: z.number().int().min(0),
        tokens_output: z.number().int().min(0),
        tokens_cache_read: z.number().int().min(0),
        tokens_cache_creation: z.number().int().min(0),
        active_minutes_est: z.number().int().min(0),
      })
      .strict(),

    tier: payloadTierEnum,

    agent: z
      .object({
        version: z.string().min(1),
        ruleset_version: z.string().min(1),
        snapshot_hash: z.string().min(1),
        public_key: z.string().min(1),
      })
      .strict(),

    // Cascade Report block (mode detection + badges + health).
    // Computed locally by the agent (pure math), submitted alongside the 4 token
    // pillars. The server stores it as-is — does NOT recompute modes.
    // Weekly granularity is the privacy boundary — no daily modes in the report.
    report: z
      .object({
        current_mode: z.string().min(1),
        mode_confidence: z.number().min(0).max(1),
        mode_distribution: z.record(z.string(), z.number()),
        mode_weighted_yield: z.number(),
        peak_yield: z.number(),
        health_score: z.number(),
        badges: z.record(z.string(), z.unknown()),
      })
      .strict()
      .optional(),

    // v1.1: source attestation (S1.3 anti-gaming). Optional — v1.0 payloads omit it.
    // When present, the server stores + cross-checks it across submissions to detect
    // log tampering (a file whose content_hash changed but timestamps didn't = edited).
    source_attestation: z.array(sourceAttestationSchema).optional(),

    // Optional Tokenpull Integrity summary (signed with the snapshot, stored in
    // payload_json, shown on the single-operator profile only). Not a metric and
    // never used in scoring or ranking.
    integrity: integrityBlockSchema.optional(),
  })
  .strict();

/** The validated Snapshot Payload type, inferred from the schema. */
export type SnapshotPayloadV1 = z.infer<typeof snapshotPayloadSchema>;

/** Result of validateSnapshot: a discriminated success / failure union. */
export type ValidateSnapshotResult =
  | { ok: true; data: SnapshotPayloadV1 }
  | { ok: false; reason: string; detail: string };

/**
 * validateSnapshot — parse + cross-field validate an incoming payload.
 *
 * Returns a discriminated result so the route can map failures directly to the
 * { status:'rejected', reason, detail } response. Cross-field rules from
 * snapshot_payload.md §Validation rules (window.end > window.start) are enforced
 * here; the wall-clock rule (window.end <= now) is intentionally NOT enforced at
 * module scope — the route supplies any clock-dependent checks.
 */
/** True if any object under `v` has an own key that could poison a prototype. zod's
 *  record parsing silently drops __proto__, so reject it explicitly before parsing. */
function hasReservedKey(v: unknown, depth = 0): boolean {
  if (!v || typeof v !== "object" || depth > 4) return false;
  for (const k of Object.keys(v)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") return true;
    if (hasReservedKey((v as Record<string, unknown>)[k], depth + 1)) return true;
  }
  return false;
}

export function validateSnapshot(input: unknown): ValidateSnapshotResult {
  if (
    input &&
    typeof input === "object" &&
    hasReservedKey((input as Record<string, unknown>).integrity)
  ) {
    return {
      ok: false,
      reason: "schema_invalid",
      detail: "integrity: reserved key name",
    };
  }
  const parsed = snapshotPayloadSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.join(".") || "(root)";
    // schema_version literal mismatch → schema_outdated reason per api_spec.md.
    const reason =
      first && first.path[0] === "schema_version"
        ? "schema_outdated"
        : "schema_invalid";
    return {
      ok: false,
      reason,
      detail: `${path}: ${first?.message ?? "invalid payload"}`,
    };
  }

  const data = parsed.data;
  // integrity.window must be the snapshot's own window (all_time <-> all).
  if (data.integrity) {
    const own = data.window.type === "all_time" ? "all" : data.window.type;
    if (data.integrity.window !== own) {
      return {
        ok: false,
        reason: "schema_invalid",
        detail: "integrity.window: must match window.type",
      };
    }
  }
  // window.end must be strictly after window.start (snapshot_payload.md).
  if (Date.parse(data.window.end) <= Date.parse(data.window.start)) {
    return {
      ok: false,
      reason: "schema_invalid",
      detail: "window.end must be after window.start",
    };
  }

  return { ok: true, data };
}
