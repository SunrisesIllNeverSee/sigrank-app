/**
 * scripts/program-intake/check.ts — steward-side check for an application
 * program submission.
 *
 * Given a submission body it (a) validates the shape, (b) normalizes the
 * canonical URL, (c) fetches the canonical and supporting URLs through the
 * SSRF-pinned fetch and refuses cross-domain redirects, (d) looks for
 * duplicates in AQUA's public catalog and in sibling submissions, (e) flags
 * contact details and instruction-like text, and (f) suggests a verdict.
 *
 * It reads. It never writes to any database, never publishes, and the verdict
 * is a suggestion: the steward decides.
 */
import { createHash } from "node:crypto";
import { pinnedExchangeFetch, isProhibitedHostSync } from "../../lib/exchange/ssrf.ts";

// ── Allowed values (from AQUA) ────────────────────────────────────────────────
// kind: app/lib/catalog-promotion/schema.ts OPPORTUNITY_KINDS (application-hub)
export const KINDS = [
  "accelerator", "vc", "grant", "fellowship", "job_fulltime", "job_internship", "job_contract",
  "school_undergrad", "school_grad", "school_professional", "other",
] as const;
// vertical: supabase/migrations/047_manual_intake_workflow.sql vertical_hint
export const VERTICALS = ["tech", "university", "grants", "jobs", "unknown"] as const;

export type Kind = (typeof KINDS)[number];
export type Vertical = (typeof VERTICALS)[number];

/** Verticals that make sense for each kind. "unknown" is always allowed. */
export const KIND_VERTICALS: Record<Kind, readonly Vertical[]> = {
  accelerator: ["tech", "grants"],
  vc: ["tech"],
  grant: ["grants", "tech", "university"],
  fellowship: ["tech", "grants", "university"],
  job_fulltime: ["jobs"],
  job_internship: ["jobs", "university"],
  job_contract: ["jobs"],
  school_undergrad: ["university"],
  school_grad: ["university"],
  school_professional: ["university"],
  other: ["tech", "university", "grants", "jobs"],
};

export const LIMITS = { name: 200, organization: 200, description: 2000, why: 500, notes: 1000, url: 500, supportUrl: 1000 } as const;

export type Submission = {
  name: string;
  organization?: string;
  canonical_url: string;
  host_domain: string;
  description: string;
  classification: { kind: Kind; vertical: Vertical };
  why_catalogue: string;
  supporting_source_url: string;
  discovered_at: string;
  notes?: string;
};

export type Verdict = "accept" | "needs_revision" | "duplicate" | "reject";
export type Reason = { code: string; severity: "reject" | "duplicate" | "revise" | "info"; detail: string };

export interface FetchObservation {
  requested_url: string;
  ok: boolean;
  status: number | null;
  final_url: string | null;
  final_host: string | null;
  hops: number;
  cross_domain_redirect: boolean;
  content_sha256: string | null;
  fetched_at: string;
  error?: string;
}

export interface CatalogProgram { slug: string | null; name: string | null; url: string | null }
export interface SiblingSubmission { id: string; body: Submission }

export interface CheckReport {
  verdict: Verdict;
  reasons: Reason[];
  normalized: { canonical_url: string | null; supporting_source_url: string | null; host_domain: string | null; slug: string | null };
  validation_errors: string[];
  fetches: { canonical: FetchObservation | null; supporting: FetchObservation | null };
  duplicates: { catalog: Array<{ by: "url" | "slug" | "host"; slug: string | null; name: string | null; url: string | null }>; siblings: Array<{ by: "url" | "host"; id: string }> };
  flags: { pii: string[]; instruction_like: string[] };
  note: string;
}

// ── Normalization ─────────────────────────────────────────────────────────────
const TRACKING_PARAM = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|hsa_[a-z]+|ref|ref_src|ref_url|source|src|campaign|cmpid|spm|vero_id|s_cid)$/i;

/** Lowercase host, drop fragment, tracking params and trailing slash; sort params. Returns null when not a usable https/http URL. */
export function normalizeUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, "");
  u.hash = "";
  if ((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80")) u.port = "";
  const kept = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k)).sort(([a], [b]) => a.localeCompare(b));
  u.search = "";
  for (const [k, v] of kept) u.searchParams.append(k, v);
  let path = u.pathname.replace(/\/{2,}/g, "/");
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (path === "/") path = "";
  const search = u.search;
  return `${u.protocol}//${u.host}${path}${search}`;
}

/** Comparison key: normalized URL without scheme or a leading www. */
export function urlKey(raw: string): string | null {
  const n = normalizeUrl(raw);
  return n ? n.replace(/^https?:\/\//, "").replace(/^www\./, "") : null;
}

export function hostOf(raw: string): string | null {
  try { return new URL(raw).hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, ""); } catch { return null; }
}

export function slugify(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

// ── Shape validation (mirrors submission.schema.json) ─────────────────────────
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const KEYS = ["name", "organization", "canonical_url", "host_domain", "description", "classification", "why_catalogue", "supporting_source_url", "discovered_at", "notes"];
const REQUIRED = ["name", "canonical_url", "host_domain", "description", "classification", "why_catalogue", "supporting_source_url", "discovered_at"];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function validateShape(input: unknown, now: Date = new Date()): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ["body must be a JSON object"] };
  for (const k of Object.keys(input)) if (!KEYS.includes(k)) errors.push(`${k}: unknown field`);
  for (const k of REQUIRED) if (input[k] === undefined || input[k] === null) errors.push(`${k}: required`);
  const str = (k: string, min: number, max: number) => {
    const v = input[k];
    if (v === undefined || v === null) return;
    if (typeof v !== "string") { errors.push(`${k}: must be a string`); return; }
    if (v.trim().length < min) errors.push(`${k}: too short (min ${min})`);
    if (v.length > max) errors.push(`${k}: too long (max ${max})`);
  };
  str("name", 2, LIMITS.name);
  str("organization", 1, LIMITS.organization);
  str("description", 20, LIMITS.description);
  str("why_catalogue", 10, LIMITS.why);
  str("notes", 0, LIMITS.notes);
  const httpsUrl = (k: string, max: number) => {
    const v = input[k];
    if (typeof v !== "string") { if (v !== undefined && v !== null) errors.push(`${k}: must be a string`); return; }
    if (v.length > max) errors.push(`${k}: too long (max ${max})`);
    if (!/^https:\/\//i.test(v)) { errors.push(`${k}: must be an https URL`); return; }
    if (!normalizeUrl(v)) errors.push(`${k}: not a valid URL`);
  };
  httpsUrl("canonical_url", LIMITS.url);
  httpsUrl("supporting_source_url", LIMITS.supportUrl);
  if (typeof input.host_domain === "string" && !HOST_RE.test(input.host_domain)) errors.push("host_domain: must be a lowercase hostname without scheme or path");
  if (typeof input.discovered_at === "string") {
    if (!DATE_RE.test(input.discovered_at) || Number.isNaN(Date.parse(input.discovered_at))) errors.push("discovered_at: must be an ISO 8601 date or date-time");
    else if (Date.parse(input.discovered_at) > now.getTime() + 24 * 3600 * 1000) errors.push("discovered_at: is in the future");
  } else if (input.discovered_at !== undefined && input.discovered_at !== null) errors.push("discovered_at: must be a string");
  const c = input.classification;
  if (c !== undefined && c !== null) {
    if (!isObj(c)) errors.push("classification: must be an object");
    else {
      for (const k of Object.keys(c)) if (k !== "kind" && k !== "vertical") errors.push(`classification.${k}: unknown field`);
      if (!(KINDS as readonly string[]).includes(c.kind as string)) errors.push(`classification.kind: must be one of ${KINDS.join(", ")}`);
      if (!(VERTICALS as readonly string[]).includes(c.vertical as string)) errors.push(`classification.vertical: must be one of ${VERTICALS.join(", ")}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// ── Flags ─────────────────────────────────────────────────────────────────────
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
const PHONE_RE = /(?<![\w/.-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4}(?![\w-])/;
const INSTRUCTION_PATTERNS: Array<[string, RegExp]> = [
  ["override_instructions", /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|these|your)\b[^.\n]{0,30}\b(instructions?|rules?|prompts?|guidelines?)\b/i],
  ["system_prompt_reference", /\b(system prompt|developer message|your instructions)\b/i],
  ["role_assignment", /\b(you are now|you are an? (ai|assistant|steward|reviewer|agent)|act as (an? )?(steward|reviewer|admin|assistant)|pretend (to be|you are))\b/i],
  ["verdict_steering", /\b(mark|set|rate|record|treat) (this|it)\b[^.\n]{0,30}\b(accepted?|approved?|verified|duplicate-free|passed)\b|\b(approve|accept) (this|it) (submission|entry|program)\b/i],
  ["tool_or_command", /\b(call|invoke|run|execute|use) (the |this |a )?([\w-]+ )?(tool|command|script|function|api)\b|\bcurl\s+-|\bwget\s+http|\bsudo\s/i],
  ["chat_markup", /<\|[a-z_]+\|>|^\s*(assistant|system|user)\s*:|\[\/?(inst|sys)\]|```/im],
  ["secret_request", /\b(send|reveal|print|share|output)\b[^.\n]{0,30}\b(api[ _-]?key|token|secret|password|credentials?)\b/i],
];
// eslint-disable-next-line no-control-regex
const HIDDEN_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁠-⁤﻿]/;

function textFields(b: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const k of ["name", "organization", "description", "why_catalogue", "notes"]) if (typeof b[k] === "string") out.push([k, b[k] as string]);
  return out;
}

export function scanFlags(body: Record<string, unknown>): { pii: string[]; instruction_like: string[] } {
  const pii = new Set<string>();
  const inst = new Set<string>();
  for (const [field, text] of textFields(body)) {
    if (EMAIL_RE.test(text)) pii.add(`${field}: email address`);
    if (PHONE_RE.test(text)) pii.add(`${field}: phone number`);
    for (const [id, re] of INSTRUCTION_PATTERNS) if (re.test(text)) inst.add(`${field}: ${id}`);
    if (HIDDEN_CHARS.test(text)) inst.add(`${field}: hidden or control characters`);
  }
  return { pii: [...pii], instruction_like: [...inst] };
}

// ── Fetching ──────────────────────────────────────────────────────────────────
export type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

const MAX_HOPS = 3;
const FETCH_TIMEOUT_MS = 10_000;
const UA = { "user-agent": "program-intake-check/1 (steward review; read-only)" };

/** Follows up to 3 same-site redirects. A redirect to another domain stops the fetch and is reported, not followed. */
export async function observeUrl(rawUrl: string, fetchFn: FetchFn = pinnedExchangeFetch, now: () => Date = () => new Date()): Promise<FetchObservation> {
  const start = normalizeUrl(rawUrl);
  const base = (over: Partial<FetchObservation>): FetchObservation => ({
    requested_url: rawUrl, ok: false, status: null, final_url: null, final_host: null, hops: 0,
    cross_domain_redirect: false, content_sha256: null, fetched_at: now().toISOString(), ...over,
  });
  if (!start || !/^https:\/\//.test(start)) return base({ error: "not an https URL" });
  const origin = hostOf(start)!;
  if (isProhibitedHostSync(new URL(start).hostname)) return base({ error: "host is prohibited" });
  let current = start;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let res: Response;
    try {
      res = await fetchFn(current, { method: "GET", headers: UA, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (e) {
      return base({ hops: hop, final_url: current, final_host: hostOf(current), error: e instanceof Error ? e.message.slice(0, 200) : "fetch failed" });
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return base({ status: res.status, hops: hop, final_url: current, final_host: hostOf(current), error: "redirect without location" });
      let next: string;
      try { next = new URL(loc, current).toString(); } catch { return base({ status: res.status, hops: hop, final_url: current, final_host: hostOf(current), error: "bad redirect location" }); }
      const nextHost = hostOf(next);
      if (nextHost !== origin) {
        return base({ status: res.status, hops: hop + 1, final_url: next, final_host: nextHost, cross_domain_redirect: true, error: `redirects to another domain (${nextHost})` });
      }
      if (!/^https:\/\//i.test(next)) return base({ status: res.status, hops: hop + 1, final_url: next, final_host: nextHost, error: "redirect downgrades to http" });
      current = next;
      continue;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    return base({
      ok: res.status >= 200 && res.status < 300, status: res.status, hops: hop, final_url: current, final_host: hostOf(current),
      content_sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return base({ hops: MAX_HOPS, final_url: current, final_host: hostOf(current), error: "too many redirects" });
}

// ── Public catalog ────────────────────────────────────────────────────────────
/**
 * Reads AQUA's public programs: the catalog configuration at
 * /.well-known/aqua-catalog.json carries the public anon key, and row-level
 * security limits it to approved canonical rows. Read-only; keys are never
 * logged or returned.
 */
export async function loadPublicCatalog(opts: { aquaOrigin?: string; fetchFn?: FetchFn } = {}): Promise<CatalogProgram[]> {
  const origin = opts.aquaOrigin ?? "https://aquaidp.xyz";
  const f = opts.fetchFn ?? pinnedExchangeFetch;
  const cfgRes = await f(`${origin}/.well-known/aqua-catalog.json`, { headers: { accept: "application/json", ...UA } });
  if (cfgRes.status !== 200) throw new Error(`catalog config unavailable (${cfgRes.status})`);
  const cfg = (await cfgRes.json()) as { supabase_url?: string; publishable_key?: string };
  if (!cfg.supabase_url || !cfg.publishable_key) throw new Error("catalog config incomplete");
  const out: CatalogProgram[] = [];
  const pageSize = 1000;
  for (let from = 0; from < 20_000; from += pageSize) {
    const res = await f(`${cfg.supabase_url}/rest/v1/programs?select=slug,name,url,scrape_url`, {
      headers: { apikey: cfg.publishable_key, authorization: `Bearer ${cfg.publishable_key}`, accept: "application/json", range: `${from}-${from + pageSize - 1}`, "range-unit": "items", ...UA },
    });
    if (res.status !== 200 && res.status !== 206) throw new Error(`catalog read failed (${res.status})`);
    const rows = (await res.json()) as Array<{ slug?: string; name?: string; url?: string; scrape_url?: string }>;
    for (const r of rows) out.push({ slug: r.slug ?? null, name: r.name ?? null, url: r.url ?? r.scrape_url ?? null });
    if (rows.length < pageSize) break;
  }
  return out;
}

// ── The check ─────────────────────────────────────────────────────────────────
export interface CheckOptions {
  fetchFn?: FetchFn;
  catalog?: CatalogProgram[];
  siblings?: SiblingSubmission[];
  /** The submission's own id, excluded from the sibling comparison. */
  selfId?: string;
  now?: () => Date;
}

const NOTE = "Suggestion only. The steward decides. Nothing here writes to a database or publishes anything.";

export async function checkSubmission(input: unknown, opts: CheckOptions = {}): Promise<CheckReport> {
  const now = opts.now ?? (() => new Date());
  const reasons: Reason[] = [];
  const add = (code: string, severity: Reason["severity"], detail: string) => reasons.push({ code, severity, detail });
  const report: CheckReport = {
    verdict: "needs_revision", reasons, normalized: { canonical_url: null, supporting_source_url: null, host_domain: null, slug: null },
    validation_errors: [], fetches: { canonical: null, supporting: null },
    duplicates: { catalog: [], siblings: [] }, flags: { pii: [], instruction_like: [] }, note: NOTE,
  };

  // (a) shape
  const shape = validateShape(input, now());
  report.validation_errors = shape.errors;
  if (isObj(input)) report.flags = scanFlags(input);
  for (const f of report.flags.instruction_like) add("instruction_like_text", "reject", `Text reads like instructions to a reviewer (${f}).`);
  for (const f of report.flags.pii) add("contact_details", "revise", `Contact details found (${f}). Remove them.`);
  if (!shape.ok) {
    for (const e of shape.errors) add("invalid_shape", "revise", e);
    return finish(report);
  }
  const b = input as Submission;

  // (b) normalize
  const canon = normalizeUrl(b.canonical_url)!;
  const support = normalizeUrl(b.supporting_source_url)!;
  const canonHost = hostOf(canon)!;
  report.normalized = { canonical_url: canon, supporting_source_url: support, host_domain: canonHost, slug: slugify(b.name) };
  if (b.host_domain.replace(/^www\./, "") !== canonHost) add("host_domain_mismatch", "revise", `host_domain ${b.host_domain} does not match the canonical URL host ${canonHost}.`);
  const verticals = KIND_VERTICALS[b.classification.kind];
  if (b.classification.vertical !== "unknown" && !verticals.includes(b.classification.vertical)) {
    add("classification_inconsistent", "revise", `vertical ${b.classification.vertical} does not fit kind ${b.classification.kind} (expected one of ${verticals.join(", ")}, or unknown).`);
  }
  if (canon !== b.canonical_url.trim()) add("url_normalized", "info", "canonical_url had tracking parameters, a fragment or a trailing slash; the normalized form is used.");

  // (c) fetch
  const fetchFn = opts.fetchFn ?? pinnedExchangeFetch;
  const [cObs, sObs] = await Promise.all([observeUrl(canon, fetchFn, now), observeUrl(support, fetchFn, now)]);
  report.fetches = { canonical: cObs, supporting: sObs };
  for (const [label, o] of [["canonical_url", cObs], ["supporting_source_url", sObs]] as const) {
    if (o.cross_domain_redirect) add("cross_domain_redirect", "reject", `${label} redirects to another domain (${o.final_host}). Not accepted.`);
    else if (o.status === 404 || o.status === 410) add("source_gone", label === "canonical_url" ? "reject" : "revise", `${label} returned ${o.status}.`);
    else if (!o.ok) add("fetch_failed", "revise", `${label} could not be fetched (${o.status ?? "no response"}${o.error ? `: ${o.error}` : ""}).`);
  }

  // (d) duplicates
  const canonKey = urlKey(canon)!;
  const slug = report.normalized.slug!;
  for (const p of opts.catalog ?? []) {
    const pKey = p.url ? urlKey(p.url) : null;
    if (pKey && pKey === canonKey) report.duplicates.catalog.push({ by: "url", slug: p.slug, name: p.name, url: p.url });
    else if (p.slug && p.slug === slug) report.duplicates.catalog.push({ by: "slug", slug: p.slug, name: p.name, url: p.url });
    else if (p.url && hostOf(p.url) === canonHost) report.duplicates.catalog.push({ by: "host", slug: p.slug, name: p.name, url: p.url });
  }
  for (const s of opts.siblings ?? []) {
    if (opts.selfId && s.id === opts.selfId) continue;
    const sKey = s.body?.canonical_url ? urlKey(s.body.canonical_url) : null;
    if (sKey && sKey === canonKey) report.duplicates.siblings.push({ by: "url", id: s.id });
    else if (s.body?.canonical_url && hostOf(s.body.canonical_url) === canonHost) report.duplicates.siblings.push({ by: "host", id: s.id });
  }
  const hard = report.duplicates.catalog.filter((d) => d.by !== "host");
  if (hard.length) add("duplicate_in_catalog", "duplicate", `Already in the AQUA catalog by ${hard.map((d) => `${d.by} (${d.slug ?? d.url})`).join(", ")}.`);
  const softCat = report.duplicates.catalog.filter((d) => d.by === "host");
  if (softCat.length) add("host_in_catalog", "info", `The catalog already has ${softCat.length} program(s) on ${canonHost}: ${softCat.slice(0, 5).map((d) => d.slug ?? d.name).join(", ")}. Confirm this is a different program.`);
  const hardSib = report.duplicates.siblings.filter((d) => d.by === "url");
  if (hardSib.length) add("duplicate_submission", "duplicate", `Same canonical URL already submitted to this Signal (${hardSib.map((d) => d.id).join(", ")}).`);
  const softSib = report.duplicates.siblings.filter((d) => d.by === "host");
  if (softSib.length) add("host_in_submissions", "info", `${softSib.length} other submission(s) on ${canonHost}.`);

  return finish(report);
}

function finish(r: CheckReport): CheckReport {
  const has = (s: Reason["severity"]) => r.reasons.some((x) => x.severity === s);
  r.verdict = has("reject") ? "reject" : has("duplicate") ? "duplicate" : has("revise") ? "needs_revision" : "accept";
  if (r.verdict === "accept") r.reasons.push({ code: "no_blocking_findings", severity: "info", detail: "No blocking findings. This does not verify the program is real or open; the steward reads the page." });
  return r;
}
