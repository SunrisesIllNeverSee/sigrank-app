/**
 * lib/integrity/model.ts — read-side model for the optional Tokenpull Integrity
 * block carried in a signed snapshot (payload_json.integrity).
 *
 * "Integrity" is a status block, not a metric: it is never scored, ranked or
 * folded into the board. Scores and counts only; no line numbers, session ids
 * or text exist in the block. Dependency-free; safe on server and client.
 */

export type IntegrityWindow = "7d" | "30d" | "90d" | "all";

export interface IntegrityCheckResult {
  /** null = the check did not run. */
  flags: number | null;
  score: number | null;
  codes: Record<string, number>;
}

export interface IntegrityBlock {
  tool: string;
  version: string;
  hash: string;
  window: IntegrityWindow;
  checks: Record<string, IntegrityCheckResult>;
  flagCount: number;
}

export interface IntegrityEntry {
  /** Submission time of the snapshot that carried the block ("last run"). */
  submittedAt: string;
  block: IntegrityBlock;
}

const KNOWN_LABELS: Record<string, string> = {
  record_integrity: "Record integrity",
  source_agreement: "Source agreement",
  cache_pumping: "Cache pumping",
  human_likelihood: "Human-operator likelihood",
  cross_adapter: "Cross-adapter conformance",
  double_counting: "Double counting",
};

/** Label for a check name; unknown names fall back to a readable form of the key. */
export function integrityCheckLabel(name: string): string {
  const known = KNOWN_LABELS[name];
  if (known) return known;
  const words = name.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

const WINDOW_LABELS: Record<string, string> = {
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
  all: "all time",
};

export function integrityWindowLabel(w: string): string {
  return WINDOW_LABELS[w] ?? w;
}

const WINDOW_ORDER = ["7d", "30d", "90d", "all"];

export function compareIntegrityWindows(a: string, b: string): number {
  const ia = WINDOW_ORDER.indexOf(a);
  const ib = WINDOW_ORDER.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
}

const NAME_RE = /^[a-z][a-z0-9_]{0,47}$/;
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);
const validName = (n: string) => NAME_RE.test(n) && !RESERVED.has(n);
const nonNegInt = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 0;

/**
 * Defensive parse of a stored block. The ingest schema is the gate; this keeps
 * the read side from rendering anything malformed (returns null, never throws).
 */
export function parseIntegrityBlock(raw: unknown): IntegrityBlock | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.tool !== "tokenpull-integrity") return null;
  if (typeof r.version !== "string" || r.version.length > 32) return null;
  if (typeof r.hash !== "string" || !/^[0-9a-f]{16}$/.test(r.hash)) return null;
  if (typeof r.window !== "string" || !WINDOW_ORDER.includes(r.window)) return null;
  if (!nonNegInt(r.flagCount)) return null;
  if (!r.checks || typeof r.checks !== "object" || Array.isArray(r.checks)) return null;
  const checks: Record<string, IntegrityCheckResult> = Object.create(null);
  for (const [name, v] of Object.entries(r.checks as Record<string, unknown>)) {
    if (!validName(name) || !v || typeof v !== "object") return null;
    const c = v as Record<string, unknown>;
    if (c.flags !== null && !nonNegInt(c.flags)) return null;
    if (c.score !== null && !(typeof c.score === "number" && Number.isFinite(c.score))) return null;
    const codes: Record<string, number> = Object.create(null);
    if (c.codes && typeof c.codes === "object" && !Array.isArray(c.codes)) {
      for (const [code, n] of Object.entries(c.codes as Record<string, unknown>)) {
        if (validName(code) && nonNegInt(n)) codes[code] = n;
      }
    }
    checks[name] = { flags: c.flags as number | null, score: c.score as number | null, codes };
  }
  return {
    tool: r.tool,
    version: r.version,
    hash: r.hash,
    window: r.window as IntegrityWindow,
    checks,
    flagCount: r.flagCount,
  };
}

/** Newest entry per window (rows arrive newest first), windows in 7d/30d/90d/all order. */
export function latestIntegrityPerWindow(
  rows: Array<{ submittedAt: string; block: IntegrityBlock | null }>,
): IntegrityEntry[] {
  const seen = new Map<string, IntegrityEntry>();
  for (const row of rows) {
    if (!row.block || seen.has(row.block.window)) continue;
    seen.set(row.block.window, { submittedAt: row.submittedAt, block: row.block });
  }
  return [...seen.values()].sort((a, b) =>
    compareIntegrityWindows(a.block.window, b.block.window),
  );
}
