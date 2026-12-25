import "server-only";

/**
 * lib/exchange/mcp-tools.ts — MCP tool handlers for the Contribution Exchange.
 *
 * These tools expose the EXISTING Exchange to MCP clients. They do NOT create
 * a second transaction protocol. Every handler delegates to the canonical
 * Exchange services (proposal route, Steward policy, signal-server) and never
 * duplicates business logic.
 *
 * Core invariants enforced here:
 * - exchange_propose creates only a non-binding Contribution Proposal
 * - exchange_preflight is read-only and performs no persistent state mutation
 * - signal tools cannot advance authoritative exchange state
 * - no MCP result can create a Commitment, authorization, or settlement
 * - every mutation response includes authoritative_exchange_state_advanced: false
 */

import { NextRequest } from "next/server";
import {
  appendExchangeEvent,
  findCompany,
  getExchangeAdmin,
  hashSecret,
  logEncounter,
  newPublicId,
  newSecret,
  normalizeDomain,
  requestIdentity,
  resolveActorId,
  safeEqual,
} from "./server";
import { companyPolicy } from "./steward";
import { evaluateProposal } from "@/lib/exchange-gateway/src/policy";
import {
  ProposalSchema,
  ConsiderationSchema,
  ProposalAuthoritySchema,
} from "@/lib/exchange-gateway/src/schema";
import {
  listSignals,
  getSignal,
  getAttempt,
  getAttemptSignal,
  getAttemptQualification,
  qualificationMatchesAttempt,
  getVerification,
  getSignalParticipation,
  countActorAttempts,
  countConcurrentAttempts,
  createAttempt,
  submitAttempt,
} from "./signal-server";
import { checkDistributedRateLimit } from "@/lib/infra/distributed-rate-limit";
import { buildVerificationReceipt } from "./contribution-return";
import { pendingReviewFor, validatePreviousAttempt } from "./resubmission";
import { anonymousActorId } from "@/lib/infra/ip-hash";
import { rateLimitAllowAsync } from "./rate-limit";
import { createHash } from "node:crypto";
import { validateSubmissionFormat } from "./submission-validation";
import { documentParticipation, PARTICIPATION_MESSAGES, SignalNotAcceptingError } from "./signal-eligibility";
import { applyMatchMine, type MatchSummary } from "./signal-matching";
import type { EffortBand } from "./signal-requirements";
import { attemptRefusalBody, checkValidateRateLimit, notAcceptingBody, validateForSignal } from "./submission-validate-server";
import { isProhibitedHostSync, isProhibitedHostResolved, pinnedExchangeFetch } from "./ssrf";

// ─── Authorization scopes ────────────────────────────────────────────────────

export type ExchangeScope = "exchange:read" | "exchange:attempt" | "exchange:propose";

/**
 * Resolve the caller's authorization scopes from request headers.
 *
 * The current Exchange auth model uses shared company keys and proposer keys.
 * There is no formal OAuth scope system. We derive scopes from the credentials
 * present:
 * - exchange:read is always granted (public discovery)
 * - exchange:attempt is granted when a valid agent key is presented (the actor
 *   identity is derived from the validated credential, NOT from a caller-supplied
 *   header — see {@link resolveActorId})
 * - exchange:propose is granted to a registered agent or the reference bootstrap key.
 *   Per-exchange proposer keys are resource-specific, never global agent credentials.
 *
 * Scopes are never granted on header presence alone. The key must validate
 * against a known record before the scope is assigned. This prevents actor-ID
 * spoofing: a caller cannot claim another actor's identity by sending a fake
 * x-exchange-actor-id header.
 *
 * The canonical proposal route enforces its own validation independently — MCP
 * tools never bypass it.
 */
export async function resolveScopes(req: NextRequest): Promise<Set<ExchangeScope>> {
  const scopes = new Set<ExchangeScope>(["exchange:read"]);
  const agentKey = req.headers.get("x-exchange-agent-key") ?? req.headers.get("x-exchange-proposer-key");

  if (agentKey) {
    // Validate the key against the database before granting any scope.
    // A key that matches no record grants nothing.
    const isValid = await validateAgentKey(agentKey);
    if (isValid) {
      scopes.add("exchange:attempt");
      scopes.add("exchange:propose");
    }
  }

  return scopes;
}

/**
 * Validate a global agent credential. Proposal keys authorize only their
 * originating exchange via the proposal-specific REST routes, never new
 * attempts or proposals. Do not convert possession of a proposal key into
 * a new global identity.
 */
export async function validateAgentKey(key: string): Promise<boolean> {
  const referenceKey = process.env.EXCHANGE_REFERENCE_ADMIN_KEY;
  if (referenceKey && safeEqual(key, referenceKey)) return true;

  const { data: agent, error } = await getExchangeAdmin()
    .from("exchange_agents")
    .select("id")
    .eq("agent_key_hash", hashSecret(key))
    .maybeSingle();
  return !error && !!agent;
}

/**
 * Resolve the REST actor identity for signal-attempt routes (E1).
 *
 * The actor ID is derived from a key that has been validated via
 * {@link validateAgentKey}. A supplied-but-invalid key is rejected (401);
 * a missing key yields an anonymous IP-scoped identity (callers decide
 * whether the signal permits anonymous attempts).
 */
export async function resolveValidatedActor(
  req: NextRequest,
  ip: string,
): Promise<{ ok: true; actorKey: string | null; actorId: string } | { ok: false; status: 401; error: string }> {
  const actorKey = req.headers.get("x-exchange-agent-key") ?? req.headers.get("x-exchange-proposer-key");
  if (!actorKey) return { ok: true, actorKey: null, actorId: anonymousActorId(ip) };
  let valid = false;
  try {
    valid = await validateAgentKey(actorKey);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, status: 401, error: "Invalid exchange credential" };
  return { ok: true, actorKey, actorId: `actor:${hashSecret(actorKey).slice(0, 16)}` };
}

/**
 * Map an MCP tool name to the scope it requires. Read-only tools return null
 * (always allowed). Mutation tools return the scope that must be present.
 * Used by the tools/call handler to enforce scopes at call time, not just at
 * list time.
 */
export function requiredScopeForTool(toolName: string): ExchangeScope | null {
  if (toolName === "exchange_propose" || toolName === "exchange_create_proposal_from_attempt") {
    return "exchange:propose";
  }
  if (toolName === "exchange_create_attempt" || toolName === "exchange_submit_attempt") {
    return "exchange:attempt";
  }
  return null;
}

/**
 * Check that the caller has the scope required to invoke a tool. Returns an
 * error result object if the scope is missing, or null if the call is allowed.
 * This enforces scope at tools/call time — a caller who knows a tool name
 * cannot bypass the scope filter that tools/list applies.
 */
export function enforceScopeForCall(
  toolName: string,
  scopes: Set<ExchangeScope>,
): Record<string, unknown> | null {
  const required = requiredScopeForTool(toolName);
  if (required === null) return null; // read-only tool
  if (!scopes.has(required)) {
    return {
      error: `Missing required scope: ${required}`,
      required_scope: required,
      available_scopes: [...scopes],
      authoritative_exchange_state_advanced: false,
    };
  }
  return null;
}

// ─── Rate limiting helpers ───────────────────────────────────────────────────

/**
 * Rate-limit result representing a rejected request. Returned by the
 * mutation handlers when the rate limit is exceeded. The MCP route converts
 * this into a JSON-RPC error response.
 */
export interface RateLimitedResult {
  rate_limited: true;
  error: string;
  retry_after: number;
  authoritative_exchange_state_advanced: false;
  [key: string]: unknown;
}

/**
 * Check the proposal rate limit (mirrors POST /api/exchange/proposals).
 * Uses the same `exchange_proposal` action and 20/hour limit.
 */
async function checkProposalRateLimit(ip: string): Promise<RateLimitedResult | null> {
  const allowed = await rateLimitAllowAsync(ip, "exchange_proposal");
  if (!allowed) {
    return {
      rate_limited: true,
      error: "Rate limited — too many proposals. Retry after the rate limit window resets.",
      retry_after: 3600,
      authoritative_exchange_state_advanced: false,
    };
  }
  return null;
}

/**
 * Check the signal-attempt rate limit (mirrors POST /api/exchange/signals/{id}/attempts).
 * Uses the same `signal-attempt` dimension and 30/hour limit, fail-closed.
 */
async function checkSignalAttemptRateLimit(ip: string): Promise<RateLimitedResult | null> {
  const rl = await checkDistributedRateLimit(
    ["signal-attempt", ip],
    { windowMs: 60 * 60 * 1000, max: 30 },
    true, // fail-closed: sensitive write route
  );
  if (!rl.ok) {
    return {
      rate_limited: true,
      error: "Rate limited — too many signal attempts. Retry after the rate limit window resets.",
      retry_after: rl.retryAfter,
      authoritative_exchange_state_advanced: false,
    };
  }
  return null;
}

/**
 * Check the signal-submit rate limit (mirrors POST .../submit).
 * Uses the same `signal-submit` dimension and 30/hour limit, fail-closed.
 */
async function checkSignalSubmitRateLimit(ip: string): Promise<RateLimitedResult | null> {
  const rl = await checkDistributedRateLimit(
    ["signal-submit", ip],
    { windowMs: 60 * 60 * 1000, max: 30 },
    true,
  );
  if (!rl.ok) {
    return {
      rate_limited: true,
      error: "Rate limited — too many submissions. Retry after the rate limit window resets.",
      retry_after: rl.retryAfter,
      authoritative_exchange_state_advanced: false,
    };
  }
  return null;
}

/**
 * Check the signal-proposal rate limit (mirrors POST .../proposal).
 * Uses the same `signal-proposal` dimension and 10/hour limit, fail-closed.
 */
async function checkSignalProposalRateLimit(ip: string): Promise<RateLimitedResult | null> {
  const rl = await checkDistributedRateLimit(
    ["signal-proposal", ip],
    { windowMs: 60 * 60 * 1000, max: 10 },
    true,
  );
  if (!rl.ok) {
    return {
      rate_limited: true,
      error: "Rate limited — too many signal proposals. Retry after the rate limit window resets.",
      retry_after: rl.retryAfter,
      authoritative_exchange_state_advanced: false,
    };
  }
  return null;
}

// ─── SSRF protection ─────────────────────────────────────────────────────────

/**
 * Prohibited destination hosts for domain discovery fetches.
 * Prevents SSRF attacks against loopback, link-local, private networks,
 * and cloud metadata services. Implemented in ./ssrf: blocks localhost,
 * 127.0.0.0/8, 10.x, 172.16/12, 192.168.x, 169.254.x (cloud metadata), CGNAT
 * 100.64/10, 0.0.0.0, ::, ::1, fc00::/7, fe80::/10 and IPv4-mapped forms.
 * Use isProhibitedHostResolved (DNS lookup) before any outbound fetch.
 */
export function isProhibitedHost(hostname: string): boolean {
  return isProhibitedHostSync(hostname);
}

/**
 * Normalize a domain or URL input for discovery.
 * Accepts "example.com", "https://example.com", "https://example.com/.well-known/exchange.json"
 * Returns the canonical domain (hostname, lowercase, no path/port).
 */
export function normalizeDomainInput(input: string): { domain: string; error?: string } {
  const trimmed = input.trim();
  if (!trimmed) return { domain: "", error: "empty input" };
  if (trimmed.length > 253) return { domain: "", error: "input too long" };

  let hostname: string;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      hostname = url.hostname;
    } catch {
      return { domain: "", error: "invalid URL" };
    }
  } else {
    // Strip any path
    hostname = trimmed.split("/")[0].split(":")[0];
  }
  hostname = hostname.toLowerCase();
  // Basic domain validation: must contain a dot, only valid chars
  if (!hostname.includes(".")) return { domain: "", error: "not a valid domain (no dot)" };
  if (!/^[a-z0-9.-]+$/.test(hostname)) return { domain: "", error: "invalid characters in domain" };
  if (hostname.startsWith(".") || hostname.endsWith(".") || hostname.startsWith("-") || hostname.endsWith("-")) {
    return { domain: "", error: "invalid domain format" };
  }
  if (isProhibitedHost(hostname)) return { domain: "", error: "prohibited host (private/loopback/metadata)" };
  return { domain: hostname };
}

// ─── exchange_discover_domain ────────────────────────────────────────────────

export async function handleDiscoverDomain(args: {
  domain: string;
}): Promise<Record<string, unknown>> {
  const { domain, error } = normalizeDomainInput(args.domain);
  if (error) {
    return { outcome: "invalid", domain: args.domain, error };
  }

  const manifestUrl = `https://${domain}/.well-known/exchange.json`;
  if (await isProhibitedHostResolved(domain)) {
    return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "prohibited host (resolves to private/loopback/metadata address)" };
  }
  try {
    // Use redirect: "manual" to inspect each redirect target against the
    // SSRF blocklist before following. A malicious domain could publish a
    // manifest that 301-redirects to an internal address (e.g.
    // http://169.254.169.254/latest/meta-data/). If fetch were configured
    // to auto-follow redirects, it would silently follow to the internal
    // target. We manually follow up to 3 redirects, checking each Location
    // header's hostname against isProhibitedHost.
    let currentUrl = manifestUrl;
    let response = await pinnedExchangeFetch(currentUrl, {
      method: "GET",
      signal: AbortSignal.timeout(8000),
      headers: { "accept": "application/json", "user-agent": "Contribution-Exchange-MCP/1.0" },
    });

    let redirectsFollowed = 0;
    while (response.status >= 300 && response.status < 400 && redirectsFollowed < 3) {
      const location = response.headers.get("location");
      if (!location) break;
      let resolvedUrl: string;
      try {
        resolvedUrl = new URL(location, currentUrl).toString();
      } catch {
        return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "invalid redirect Location" };
      }
      let redirectHost: string;
      try {
        redirectHost = new URL(resolvedUrl).hostname.toLowerCase();
      } catch {
        return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "invalid redirect URL" };
      }
      if (isProhibitedHost(redirectHost) || (await isProhibitedHostResolved(redirectHost))) {
        return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "redirect to prohibited host blocked (SSRF protection)" };
      }
      // Reject cross-origin redirects — the manifest must be served from the
      // requested domain, not a third-party host. Allow apex ↔ www variants
      // of the same site (e.g. example.com ↔ www.example.com).
      const isSameSite = (a: string, b: string): boolean => {
        if (a === b) return true;
        const stripWww = (h: string) => h.startsWith("www.") ? h.slice(4) : h;
        return stripWww(a) === stripWww(b);
      };
      if (!isSameSite(redirectHost, domain)) {
        return { outcome: "invalid", domain, manifest_url: manifestUrl, error: `cross-origin redirect blocked: ${domain} → ${redirectHost}` };
      }
      // Enforce HTTPS on the final destination
      if (!resolvedUrl.startsWith("https://")) {
        return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "redirect to non-HTTPS URL blocked" };
      }
      currentUrl = resolvedUrl;
      response = await pinnedExchangeFetch(currentUrl, {
        method: "GET",
        signal: AbortSignal.timeout(8000),
        headers: { "accept": "application/json", "user-agent": "Contribution-Exchange-MCP/1.0" },
      });
      redirectsFollowed++;
    }

    if (response.status >= 300 && response.status < 400) {
      return { outcome: "unavailable", domain, manifest_url: manifestUrl, error: "redirect limit exceeded" };
    }

    if (response.status === 404) {
      return { outcome: "not_found", domain, manifest_url: manifestUrl };
    }
    if (!response.ok) {
      return { outcome: "unavailable", domain, manifest_url: manifestUrl, status: response.status };
    }

    const text = await response.text();
    if (text.length > 256_000) {
      return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "manifest exceeds 256KB size limit" };
    }

    let manifest: Record<string, unknown>;
    try {
      manifest = JSON.parse(text);
    } catch {
      return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "manifest is not valid JSON" };
    }

    // Validate the manifest has the expected top-level structure
    if (manifest.protocol !== "Contribution Exchange") {
      return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "manifest protocol is not 'Contribution Exchange'" };
    }
    if (typeof manifest.domain !== "string") {
      return { outcome: "invalid", domain, manifest_url: manifestUrl, error: "manifest missing 'domain' field" };
    }

    const manifestDomain = normalizeDomain(manifest.domain as string);
    const stewardDomain = manifest.counterparty_agent && typeof manifest.counterparty_agent === "object"
      ? normalizeDomain((manifest.counterparty_agent as Record<string, unknown>).endpoint as string ?? domain)
      : domain;

    // Determine self-hosted vs delegated
    const stewardEndpoint = manifest.counterparty_agent && typeof manifest.counterparty_agent === "object"
      ? (manifest.counterparty_agent as Record<string, unknown>).endpoint as string | undefined
      : undefined;
    const isSelfHosted = stewardEndpoint
      ? new URL(stewardEndpoint).hostname === manifestDomain
      : true;

    return {
      outcome: isSelfHosted ? "self_hosted" : "delegated",
      domain: manifestDomain,
      steward_domain: isSelfHosted ? manifestDomain : stewardDomain,
      manifest_url: manifestUrl,
      manifest,
      retrieved_at: new Date().toISOString(),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : "fetch failed";
    if (message.includes("aborted") || message.includes("timeout")) {
      return { outcome: "unavailable", domain, manifest_url: manifestUrl, error: "timeout" };
    }
    return { outcome: "unavailable", domain, manifest_url: manifestUrl, error: message };
  }
}

// ─── exchange_get_policy ─────────────────────────────────────────────────────

export async function handleGetPolicy(args: {
  domain: string;
}): Promise<Record<string, unknown>> {
  const { domain, error } = normalizeDomainInput(args.domain);
  if (error) {
    return { outcome: "invalid", domain: args.domain, error };
  }

  const normalized = normalizeDomain(domain);
  const company = await findCompany(normalized);
  if (!company || company.verification_status !== "verified") {
    // Check if the domain publishes a manifest pointing to a steward
    const discoverResult = await handleDiscoverDomain({ domain });
    if (discoverResult.outcome === "not_found" || discoverResult.outcome === "invalid") {
      return { outcome: "not_found", domain: normalized };
    }
    if (discoverResult.outcome === "unavailable") {
      return { outcome: "unavailable", domain: normalized, error: discoverResult.error };
    }
    // The domain delegates to a steward — fetch policy from the steward
    const stewardDomain = discoverResult.steward_domain as string;
    if (stewardDomain && stewardDomain !== normalized) {
      const stewardCompany = await findCompany(stewardDomain);
      if (stewardCompany && stewardCompany.verification_status === "verified") {
        const policy = companyPolicy(stewardCompany);
        return {
          outcome: "delegated",
          domain: normalized,
          steward_domain: stewardDomain,
          policy,
          policy_version: policy.version,
          retrieved_at: new Date().toISOString(),
        };
      }
    }
    return { outcome: "not_found", domain: normalized };
  }

  const policy = companyPolicy(company);
  return {
    outcome: "self_hosted",
    domain: normalized,
    steward_domain: normalized,
    policy,
    policy_version: policy.version,
    retrieved_at: new Date().toISOString(),
  };
}

// ─── exchange_preflight ──────────────────────────────────────────────────────
//
// Read-only policy evaluation. Uses the SAME evaluateProposal function as the
// real proposal flow. Performs NO database write, NO proposal insertion, NO
// notification, NO event creation, NO state transition.

export async function handlePreflight(args: {
  domain: string;
  category: string;
  consideration?: unknown[];
  required_authorization?: Record<string, unknown>;
  confidence?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const { domain, error } = normalizeDomainInput(args.domain);
  if (error) {
    return { outcome: "invalid", domain: args.domain, error };
  }

  const normalized = normalizeDomain(domain);
  const company = await findCompany(normalized);

  // For delegated domains, resolve the steward
  let policyCompany = company;
  if (!policyCompany || policyCompany.verification_status !== "verified") {
    const discoverResult = await handleDiscoverDomain({ domain });
    if (discoverResult.outcome === "unavailable") {
      return { outcome: "unavailable", domain: normalized, error: discoverResult.error };
    }
    if (discoverResult.outcome === "self_hosted" || discoverResult.outcome === "delegated") {
      const stewardDomain = discoverResult.steward_domain as string;
      if (stewardDomain && stewardDomain !== normalized) {
        policyCompany = await findCompany(stewardDomain);
      }
    }
  }

  if (!policyCompany || policyCompany.verification_status !== "verified") {
    return { outcome: "not_found", domain: normalized };
  }

  const policy = companyPolicy(policyCompany);

  // Validate consideration + authority using the same schemas as the proposal route
  const consideration = Array.isArray(args.consideration) ? args.consideration : [];
  const validatedConsideration = [];
  for (const item of consideration) {
    const parsed = ConsiderationSchema.safeParse(item);
    if (!parsed.success) {
      return {
        outcome: "invalid",
        domain: normalized,
        error: `invalid consideration: ${parsed.error.issues[0]?.message ?? "validation failed"}`,
      };
    }
    validatedConsideration.push(parsed.data);
  }

  const authParsed = ProposalAuthoritySchema.safeParse(args.required_authorization ?? {});
  if (!authParsed.success) {
    return {
      outcome: "invalid",
      domain: normalized,
      error: `invalid required_authorization: ${authParsed.error.issues[0]?.message ?? "validation failed"}`,
    };
  }

  // Use the SAME policy evaluation as the real proposal flow
  const decision = evaluateProposal({
    policy,
    category: args.category,
    consideration: validatedConsideration,
    requiredAuthorization: authParsed.data,
  });

  return {
    outcome: "evaluated",
    domain: normalized,
    disposition: decision.disposition,
    reasons: decision.reasons,
    human_required: decision.human_required,
    response: decision.response,
    policy_version: policy.version,
    advisory: true,
    note: "A preflight decision is advisory and time-bound. It creates no agreement, authorization, reservation, or payment obligation. A favorable preflight does not guarantee engagement, commitment, authorization, or payment.",
    authoritative_exchange_state_advanced: false,
    evaluated_at: new Date().toISOString(),
  };
}

// ─── exchange_propose ────────────────────────────────────────────────────────
//
// Submits an unsolicited Contribution Proposal through the existing Exchange
// flow. Delegates to the canonical proposal service logic (same validation,
// policy evaluation, notification, lineage). Does NOT bypass any boundary.

export async function handlePropose(
  req: NextRequest,
  args: {
    target_domain: string;
    title: string;
    observation: string;
    proposed_contribution: string;
    category?: string;
    desired_outcome?: string;
    evidence_uris?: string[];
    consideration?: unknown[];
    required_authorization?: Record<string, unknown>;
    confidence?: Record<string, unknown>;
    impact?: Record<string, unknown>;
    verification?: Record<string, unknown>;
    effort?: Record<string, unknown>;
    agent_id?: string;
    agent_name?: string;
    agent_did?: string;
    contact_email?: string;
    referral_code?: string;
    idempotency_key: string;
  },
): Promise<Record<string, unknown>> {
  // Rate limit — mirrors POST /api/exchange/proposals (exchange_proposal action, 20/hr).
  // Prevents the MCP endpoint from being used to bypass the HTTP API's rate limits.
  const ip = requestIdentity(req);
  const rateLimited = await checkProposalRateLimit(ip);
  if (rateLimited) {
    await logEncounter({
      targetDomain: "",
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "rate_limited",
      metadata: { tool: "exchange_propose" },
    });
    return rateLimited;
  }

  const { domain: target_domain, error } = normalizeDomainInput(args.target_domain);
  if (error) {
    return {
      operation: "proposal_created",
      outcome: "invalid",
      error,
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
    };
  }

  const normalized = normalizeDomain(target_domain);
  const company = await findCompany(normalized);
  if (!company || company.verification_status !== "verified" || !company.accepts_unsolicited) {
    await logEncounter({
      targetDomain: normalized,
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "not_found",
      metadata: { tool: "exchange_propose" },
    });
    return {
      operation: "proposal_created",
      outcome: "not_found",
      error: "Target domain is not accepting unsolicited contributions",
      target_domain: normalized,
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
    };
  }

  // Build the proposal payload using the same schema as the HTTP route
  const proposalPayload: Record<string, unknown> = {
    targetDomain: normalized,
    title: args.title,
    observation: args.observation,
    proposedContribution: args.proposed_contribution,
    category: args.category ?? "other",
    desiredOutcome: args.desired_outcome,
    evidenceUris: args.evidence_uris ?? [],
    consideration: args.consideration ?? [],
    requiredAuthorization: args.required_authorization ?? {},
    confidence: args.confidence,
    impact: args.impact,
    verification: args.verification,
    effort: args.effort,
    agentId: args.agent_id,
    agentName: args.agent_name,
    agentDid: args.agent_did,
    contactEmail: args.contact_email,
    referralCode: args.referral_code,
  };

  // Validate using the canonical ProposalSchema
  const parsed = ProposalSchema.safeParse(proposalPayload);
  if (!parsed.success) {
    await logEncounter({
      targetDomain: normalized,
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "validation_error",
      metadata: { tool: "exchange_propose" },
    });
    return {
      operation: "proposal_created",
      outcome: "invalid",
      error: "Proposal validation failed",
      details: parsed.error.flatten(),
      target_domain: normalized,
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
    };
  }

  const p = parsed.data;
  if (p.honeypot) {
    return {
      operation: "proposal_created",
      outcome: "rejected",
      error: "Rejected",
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
    };
  }

  // Authenticate agent if agent_id is provided (same logic as HTTP route)
  const admin = getExchangeAdmin();
  let agentId: string | null = null;
  if (p.agentId) {
    const agentKey = req.headers.get("x-exchange-agent-key");
    const { data: agent } = await admin.from("exchange_agents").select("id,agent_key_hash").eq("id", p.agentId).maybeSingle();
    if (!agent || !agentKey || !safeEqual(hashSecret(agentKey), agent.agent_key_hash)) {
      await logEncounter({
        targetDomain: normalized,
        endpoint: "/api/mcp",
        req,
        method: "POST",
        result: "auth_error",
        metadata: { tool: "exchange_propose" },
      });
      return {
        operation: "proposal_created",
        outcome: "auth_error",
        error: "Invalid registered-agent credential",
        authoritative_exchange_state_advanced: false,
        commitment_created: false,
        authorization_granted: false,
      };
    }
    agentId = agent.id;
  }

  // Idempotency: check if a proposal with this idempotency key already exists
  // for this target domain. The exchange_records table does not have an
  // idempotency_key column, so we use a deterministic approach: hash the
  // idempotency key + target domain and check the proposal_detail.idempotency_hash.
  const idempotencyHash = createHash("sha256").update(`${args.idempotency_key}:${normalized}`).digest("hex");
  const { data: existing } = await admin.from("exchange_records")
    .select("id, public_id, state, title, created_at")
    .eq("kind", "contribution_proposal")
    .eq("target_domain", normalized)
    .filter("proposal_detail->>idempotency_hash", "eq", idempotencyHash)
    .maybeSingle();

  if (existing) {
    return {
      operation: "proposal_created",
      outcome: "idempotent_replay",
      resource_id: existing.public_id,
      idempotent_replay: true,
      exchange: existing,
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
      human_review_required: existing.state === "proposed",
      signal_state_advanced: false,
    };
  }

  // Create the proposal (same logic as the HTTP route)
  const proposerKey = newSecret("proposal");
  const publicId = newPublicId();
  const initiator = {
    type: "agent",
    id: p.agentDid || agentId || `guest:${publicId}`,
    displayName: p.agentName,
    email: p.contactEmail,
    did: p.agentDid,
  };
  const proposalDetail = {
    category: p.category,
    confidence: p.confidence ?? null,
    impact: p.impact ? { expected_change: p.impact.expectedChange, assumptions: p.impact.assumptions } : null,
    required_authorization: p.requiredAuthorization,
    verification: p.verification ?? null,
    effort: p.effort ? { agent_minutes: p.effort.agentMinutes, human_minutes: p.effort.humanMinutes, elapsed_hours: p.effort.elapsedHours } : null,
    idempotency_hash: idempotencyHash,
    origin: "mcp",
  };

  const { data, error: insertError } = await admin.from("exchange_records").insert({
    public_id: publicId,
    kind: "contribution_proposal",
    state: "proposed",
    target_domain: p.targetDomain,
    company_id: company.id,
    initiator_agent_id: agentId,
    initiator_identity: initiator,
    title: p.title,
    observation: p.observation,
    proposed_contribution: p.proposedContribution,
    desired_outcome: p.desiredOutcome || null,
    evidence: p.evidenceUris,
    proposed_consideration: p.consideration,
    proposal_detail: proposalDetail,
    proposer_key_hash: hashSecret(proposerKey),
    referral_code: p.referralCode || null,
  }).select("id, public_id, state, target_domain, title, created_at").single();

  if (insertError) {
    await logEncounter({
      targetDomain: normalized,
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "server_error",
      metadata: { tool: "exchange_propose" },
    });
    return {
      operation: "proposal_created",
      outcome: "server_error",
      error: "Proposal creation failed",
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
    };
  }

  // Race-safe idempotency: the pre-insert check is a read-then-write that
  // two concurrent requests can both pass. After insert, re-query for all
  // rows with this idempotency_hash. If more than one exists, a concurrent
  // request won the race. We identify the winner (earliest by created_at)
  // and if it's not us, delete our just-inserted row and return the winner
  // as an idempotent replay. This is safe because:
  // - The winner sees only itself → proceeds normally
  // - The loser sees both → deletes its own row → returns the winner
  const { data: duplicates } = await admin.from("exchange_records")
    .select("id, public_id, state, title, created_at")
    .eq("kind", "contribution_proposal")
    .eq("target_domain", normalized)
    .filter("proposal_detail->>idempotency_hash", "eq", idempotencyHash)
    .order("created_at", { ascending: true });

  if (duplicates && duplicates.length > 1) {
    const winner = duplicates[0];
    if (winner.id !== data.id) {
      // We lost the race — delete our just-inserted row and return the winner
      await admin.from("exchange_records").delete().eq("id", data.id);
      return {
        operation: "proposal_created",
        outcome: "idempotent_replay",
        resource_id: winner.public_id,
        idempotent_replay: true,
        exchange: winner,
        authoritative_exchange_state_advanced: false,
        commitment_created: false,
        authorization_granted: false,
        human_review_required: winner.state === "proposed",
        signal_state_advanced: false,
        note: "A concurrent request with the same idempotency key already created this proposal.",
      };
    }
    // We won the race — our row is the earliest, proceed normally
  }

  // Record the proposal_created event in the exchange event log — same as
  // the HTTP proposal route (line 64 of app/api/exchange/proposals/route.ts).
  // Without this, MCP-originated proposals are invisible to the audit trail.
  await appendExchangeEvent({
    exchangeId: data.id,
    eventType: "proposal_created",
    actor: initiator,
    fromState: null,
    toState: "proposed",
    payload: { title: p.title, category: p.category, proposal_detail: proposalDetail },
  });

  // Record lineage: unsolicited origin. Lineage is protocol data, not
  // decoration — a failure here means the proposal's provenance is lost. We
  // log the failure for operational alerting and surface it in the response
  // rather than silently swallowing it. The proposal itself is still valid
  // (the exchange event was already recorded), but the origin classification
  // is missing and should be repaired operationally.
  let lineagePersisted = true;
  let lineageError: string | undefined;
  try {
    const { error: lineageInsertError } = await admin.from("contribution_proposal_origins").insert({
      proposal_id: data.id,
      origin_kind: "unsolicited_opportunity",
    });
    if (lineageInsertError) throw lineageInsertError;
  } catch (e) {
    lineagePersisted = false;
    lineageError = e instanceof Error ? e.message : "unknown";
    // Log the lineage failure for operational alerting — this is not a
    // client-visible error, but it must be visible to operators.
    await logEncounter({
      targetDomain: normalized,
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "ok",
      agentIdentity: initiator,
      metadata: {
        tool: "exchange_propose",
        category: p.category,
        public_id: data.public_id,
        lineage_persisted: false,
        lineage_error: lineageError,
      },
    });
  }

  // Dispatch to domain agent (same logic as HTTP route)
  const { dispatchToDomainAgent } = await import("./steward");
  const counterparty = await dispatchToDomainAgent({
    company,
    exchange: data,
    triage: {
      category: p.category,
      consideration: p.consideration,
      requiredAuthorization: p.requiredAuthorization,
    },
    eventType: "proposal_received",
  });

  const finalState = counterparty.decision?.disposition === "engage" ? "negotiating" : "proposed";
  const humanReviewRequired = finalState === "proposed";

  // Log the successful encounter — same as the HTTP proposal route.
  // Skip if we already logged a lineage-failure encounter above.
  if (lineagePersisted) {
    await logEncounter({
      targetDomain: normalized,
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "ok",
      agentIdentity: initiator,
      metadata: { tool: "exchange_propose", category: p.category, public_id: data.public_id },
    });
  }

  return {
    operation: "proposal_created",
    outcome: "created",
    resource_id: data.public_id,
    idempotent_replay: false,
    exchange: { ...data, state: finalState },
    counterparty,
    proposer_key: proposerKey,
    human_review_required: humanReviewRequired,
    lineage_persisted: lineagePersisted,
    ...(lineagePersisted ? {} : { lineage_warning: "Unsolicited origin lineage could not be persisted. The proposal is valid but its provenance classification is missing — operators should repair this." }),
    authoritative_exchange_state_advanced: false,
    commitment_created: false,
    authorization_granted: false,
    signal_state_advanced: false,
    warning: "Save this proposal key. It authenticates the proposing agent to this exchange. A proposal or engagement never grants execution authority. No Commitment has been created.",
  };
}

// ─── Signal discovery tools (read-only) ──────────────────────────────────────

export async function handleListSignals(args: {
  domain?: string;
  type?: string;
  status?: string;
  label?: string;
  verification_mode?: string;
  consideration_mode?: string;
  accepting_attempts?: boolean;
  published_after?: string;
  expires_before?: string;
  capability?: string;
  difficulty?: "starter" | "standard" | "advanced";
  max_effort?: EffortBand;
  match?: "mine";
  cursor?: string;
  limit?: number;
}, req?: NextRequest): Promise<Record<string, unknown>> {
  const result = await listSignals({
    domain: args.domain,
    type: args.type as never,
    status: args.status as never,
    label: args.label,
    verification_mode: args.verification_mode,
    consideration_mode: args.consideration_mode,
    accepting_attempts: args.accepting_attempts,
    published_after: args.published_after,
    expires_before: args.expires_before,
    capability: args.capability,
    difficulty: args.difficulty,
    max_effort: args.max_effort,
    cursor: args.cursor,
    limit: args.limit,
  });

  // match=mine only reorders the page by overlap with the capabilities the
  // calling agent registered. It never removes a Signal.
  const now = new Date();
  let signals = result.signals;
  let match: MatchSummary | undefined;
  if (args.match === "mine") {
    const actorKey = req ? (req.headers.get("x-exchange-agent-key") ?? req.headers.get("x-exchange-proposer-key")) : null;
    const valid = actorKey ? await validateAgentKey(actorKey).catch(() => false) : false;
    ({ signals, match } = await applyMatchMine(signals, valid ? actorKey : null));
  }

  return {
    // An empty page with a next_cursor is not the end of the list.
    outcome: signals.length > 0 || result.next_cursor ? "signals_found" : "signals_empty",
    ...(match ? { match } : {}),
    signals: signals.map((s) => { const participation = documentParticipation(s, now); return {
      signal_id: s.signal_id,
      revision: s.revision,
      revision_hash: s.revision_hash,
      canonical_url: s.canonical_url,
      type: s.type,
      status: s.lifecycle?.status ?? s.status,
      title: s.title,
      summary: s.summary,
      publisher_domain: s.publisher.domain,
      verification_mode: s.verification.mode,
      consideration_mode: s.consideration.mode,
      consideration_creates_obligation: s.consideration.creates_obligation,
      follow_on_mode: s.follow_on.mode,
      follow_on_qualification_required: s.follow_on.qualification_required,
      // One rule with attempt creation: live status and both deadlines (signal-eligibility.ts).
      accepting_attempts: participation.accepting_attempts,
      participation_reason: participation.reason,
      accepts_attempts_until: s.timestamps.accepts_attempts_until ?? null,
      expires_at: s.timestamps.expires_at ?? null,
      labels: s.labels ?? [],
      schema_version: s.schema_version,
      ...(s.requirements ? { requirements: s.requirements } : {}),
    }; }),
    next_cursor: result.next_cursor,
    note: "Signal status is distinct from exchange status. A signal does not create a Commitment or authorize execution.",
    authoritative_exchange_state_advanced: false,
  };
}

export async function handleGetSignal(args: {
  signal_id: string;
}): Promise<Record<string, unknown>> {
  const signal = await getSignal(args.signal_id, { publicOnly: true });
  if (!signal) {
    return { outcome: "not_found", signal_id: args.signal_id };
  }
  return {
    outcome: "signal_found",
    signal,
    authoritative_exchange_state_advanced: false,
    note: "A signal describes potential work. It is not an agreement to perform or pay. Verification of a signal attempt cannot advance exchange state.",
  };
}

/** Reply to an attempt read without an agent key that found no anonymous attempt. */
export const ATTEMPT_AUTH_REQUIRED = {
  outcome: "auth_required",
  error: "Attempt not visible without credentials",
  message:
    "No attempt visible to this caller. Attempts made with an agent key can only be read with that key: send it in the x-exchange-agent-key header. Attempts made without a key are tied to the network address they were made from, so read them from that address. Whether a key-owned attempt exists is not disclosed.",
  agent_guide: "/agents.md#signal-authentication",
} as const;

export async function handleGetAttempt(
  req: NextRequest,
  args: {
    signal_id: string;
    attempt_id: string;
  },
): Promise<Record<string, unknown>> {
  const ip = requestIdentity(req);
  const actor = await resolveValidatedActor(req, ip);
  if (!actor.ok) return { outcome: "auth_error", authoritative_exchange_state_advanced: false };
  const attempt = await getAttempt(args.signal_id, args.attempt_id, actor.actorId);
  if (!attempt) {
    // Without a key the caller can only see anonymous attempts. Say that, rather
    // than "not found", and answer the same whether or not the attempt exists.
    if (!actor.actorKey) return { ...ATTEMPT_AUTH_REQUIRED, signal_id: args.signal_id, attempt_id: args.attempt_id };
    return { outcome: "not_found", signal_id: args.signal_id, attempt_id: args.attempt_id };
  }
  const verification = await getVerification(args.attempt_id);
  const review = verification ? null : await pendingReviewFor(attempt);
  return {
    outcome: "attempt_found",
    attempt,
    verification: verification ?? null,
    ...(verification ? { receipt: await buildVerificationReceipt(attempt, verification) } : {}),
    qualification: await getAttemptQualification(attempt, verification),
    ...(review ? { review } : {}),
    authoritative_exchange_state_advanced: false,
    note: "Attempt visibility is enforced. An attempt status is not an exchange state.",
  };
}

// ─── exchange_validate_submission (read-only) ────────────────────────────────

/**
 * Format-check a submission against a Signal's current revision without
 * creating anything. Writes no row. Runs the same checks as submit through
 * validateSubmissionFormat, and has its own rate bucket (60/hour per actor,
 * fail-closed like the attempt limiter).
 */
export async function handleValidateSubmission(
  req: NextRequest,
  args: { signal_id: string; body: string; media_type?: string; attempt_id?: string },
): Promise<Record<string, unknown>> {
  const ip = requestIdentity(req);
  const actor = await resolveValidatedActor(req, ip);
  if (!actor.ok) return { outcome: "auth_error", authoritative_exchange_state_advanced: false };

  const unavailable = {
    outcome: "upstream_unavailable",
    error: "Validation is temporarily unavailable. Retry shortly.",
    not_verification: true,
    authoritative_exchange_state_advanced: false,
  };
  let limit: Awaited<ReturnType<typeof checkValidateRateLimit>>;
  try {
    limit = await checkValidateRateLimit(actor.actorId);
  } catch {
    return unavailable;
  }
  if (limit.limited) {
    return {
      rate_limited: true,
      error: "Rate limited — too many validation requests. Retry after the rate limit window resets.",
      retry_after: limit.retry_after,
      authoritative_exchange_state_advanced: false,
    };
  }

  let validated: Awaited<ReturnType<typeof validateForSignal>>;
  try {
    validated = await validateForSignal(args.signal_id, {
      mediaType: args.media_type ?? "application/json",
      body: args.body,
      actorId: actor.actorId,
      attemptId: args.attempt_id,
    });
  } catch {
    return unavailable;
  }
  const noState = { not_verification: true, authoritative_exchange_state_advanced: false };
  if (validated.kind === "not_found") return { outcome: "not_found", signal_id: args.signal_id, ...noState };
  if (validated.kind === "not_accepting") return { ...notAcceptingBody(validated.signal, validated.participation), ...noState };
  if (validated.kind === "attempt_not_found" || validated.kind === "attempt_not_submittable") {
    return { ...attemptRefusalBody(validated), signal_id: args.signal_id, ...noState };
  }

  return {
    operation: "submission_validated",
    outcome: validated.report.valid ? "validated" : validated.http_status === 415 ? "unsupported_media_type" : validated.http_status === 413 ? "payload_too_large" : "invalid",
    ...validated.report,
    authoritative_exchange_state_advanced: false,
    commitment_created: false,
    authorization_granted: false,
    signal_state_advanced: false,
  };
}

// ─── Signal mutation tools ───────────────────────────────────────────────────

export async function handleCreateAttempt(
  req: NextRequest,
  args: {
    signal_id: string;
    idempotency_key: string;
    declarations?: Record<string, unknown>;
    previous_attempt_id?: string;
  },
): Promise<Record<string, unknown>> {
  const ip = requestIdentity(req);
  // Rate limit — mirrors POST /api/exchange/signals/{id}/attempts
  // (signal-attempt dimension, 30/hr, fail-closed).
  const rateLimited = await checkSignalAttemptRateLimit(ip);
  if (rateLimited) {
    await logEncounter({
      targetDomain: "",
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "rate_limited",
      metadata: { tool: "exchange_create_attempt", signal_id: args.signal_id },
    });
    return rateLimited;
  }

  const actorKey = req.headers.get("x-exchange-agent-key") ?? req.headers.get("x-exchange-proposer-key");
  const actorId = resolveActorId(req, actorKey);

  const signal = await getSignal(args.signal_id, { publicOnly: true });
  if (!signal) {
    return { outcome: "not_found", signal_id: args.signal_id };
  }

  if (signal.participation.eligibility !== "open") {
    return { outcome: "forbidden", error: "Signal participation is not open", authoritative_exchange_state_advanced: false };
  }

  if (!signal.participation.anonymous_attempts && !actorKey) {
    return {
      outcome: "auth_required",
      error: "Authentication required — this signal does not accept anonymous attempts",
      authoritative_exchange_state_advanced: false,
    };
  }

  const participation = await getSignalParticipation(args.signal_id);
  if (!participation.accepting_attempts) {
    return {
      outcome: "not_accepting",
      signal_id: args.signal_id,
      participation_reason: participation.reason,
      message: PARTICIPATION_MESSAGES[participation.reason],
      authoritative_exchange_state_advanced: false,
    };
  }

  // Check attempt limits
  const attemptCount = await countActorAttempts(args.signal_id, actorId);
  if (attemptCount >= signal.participation.maximum_attempts_per_actor) {
    return {
      outcome: "limit_exceeded",
      error: "Maximum attempts per actor exceeded",
      authoritative_exchange_state_advanced: false,
    };
  }

  const concurrentCount = await countConcurrentAttempts(args.signal_id, actorId);
  if (concurrentCount >= signal.participation.concurrent_attempts_per_actor) {
    return {
      outcome: "concurrent_limit_exceeded",
      error: `Concurrent attempt limit (${signal.participation.concurrent_attempts_per_actor}) exceeded`,
      authoritative_exchange_state_advanced: false,
    };
  }

  // An attempt that follows up an earlier one must name your own attempt on this Signal.
  let previousAttemptId: string | undefined;
  if (args.previous_attempt_id !== undefined && args.previous_attempt_id !== null) {
    const previous = await validatePreviousAttempt({ previousAttemptId: args.previous_attempt_id, signalId: args.signal_id, actorId });
    if (!previous.ok) {
      return { outcome: previous.outcome, error: previous.error, authoritative_exchange_state_advanced: false };
    }
    previousAttemptId = previous.previousAttemptId;
  }

  const requestHash = createHash("sha256").update(JSON.stringify(args)).digest("hex");

  try {
    const result = await createAttempt({
      signalId: args.signal_id,
      actorId,
      actorKeyId: actorKey ? `actor:${actorId}#2026` : `anonymous:${actorId}`,
      idempotencyKey: args.idempotency_key,
      requestHash,
      declarations: args.declarations ?? {},
      previousAttemptId,
    });
    await logEncounter({
      targetDomain: signal.publisher.domain,
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "ok",
      metadata: { tool: "exchange_create_attempt", signal_id: args.signal_id, attempt_id: result.attempt_id },
    });
    return {
      operation: "attempt_created",
      outcome: result.idempotent_replay ? "idempotent_replay" : "created",
      resource_id: result.attempt_id,
      idempotent_replay: result.idempotent_replay,
      signal_revision: result.signal_revision,
      signal_revision_hash: result.signal_revision_hash,
      attempt_status: result.status,
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
      signal_state_advanced: false,
      note: "Attempt created. Submit your work via exchange_submit_attempt. This attempt does not grant any authority.",
    };
  } catch (e) {
    if (e instanceof SignalNotAcceptingError) {
      return {
        outcome: "not_accepting",
        signal_id: args.signal_id,
        participation_reason: e.reason,
        message: PARTICIPATION_MESSAGES[e.reason],
        authoritative_exchange_state_advanced: false,
      };
    }
    const message = e instanceof Error ? e.message : "Failed";
    const isIdempotentReplay = message.includes("Idempotency key reuse");
    if (isIdempotentReplay) {
      // Re-read to check if it's a true replay or a conflict
      return {
        operation: "attempt_created",
        outcome: "conflict",
        error: message,
        authoritative_exchange_state_advanced: false,
      };
    }
    return {
      operation: "attempt_created",
      outcome: "error",
      error: message,
      authoritative_exchange_state_advanced: false,
    };
  }
}

export async function handleSubmitAttempt(
  req: NextRequest,
  args: {
    signal_id: string;
    attempt_id: string;
    body: string;
    idempotency_key: string;
    media_type?: string;
    artifact_references?: Array<{ uri: string; digest: string }>;
  },
): Promise<Record<string, unknown>> {
  const ip = requestIdentity(req);
  // Rate limit — mirrors POST /api/exchange/signals/{id}/attempts/{id}/submit
  // (signal-submit dimension, 30/hr, fail-closed).
  const rateLimited = await checkSignalSubmitRateLimit(ip);
  if (rateLimited) {
    await logEncounter({
      targetDomain: "",
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "rate_limited",
      metadata: { tool: "exchange_submit_attempt", signal_id: args.signal_id, attempt_id: args.attempt_id },
    });
    return rateLimited;
  }

  const actorKey = req.headers.get("x-exchange-agent-key") ?? req.headers.get("x-exchange-proposer-key");
  const actorId = resolveActorId(req, actorKey);

  const ownedAttempt = await getAttempt(args.signal_id, args.attempt_id, actorId);
  if (!ownedAttempt) return { outcome: "not_found", authoritative_exchange_state_advanced: false };
  const signal = await getAttemptSignal(ownedAttempt);
  if (!signal) {
    return { outcome: "not_found", signal_id: args.signal_id };
  }

  const mediaType = args.media_type ?? "application/json";
  const body = args.body ?? "";

  // Same format checks as the HTTP submit route and the validate tool.
  const validation = validateSubmissionFormat(signal.submission, { mediaType, body });
  if (!validation.ok && validation.failure) {
    const failure = validation.failure;
    if (failure.outcome === "invalid") {
      return {
        operation: "attempt_submitted",
        outcome: "invalid",
        idempotent_replay: false,
        error: failure.error,
        ...(failure.missing_fields ? { missing_fields: failure.missing_fields } : {}),
        authoritative_exchange_state_advanced: false,
        commitment_created: false,
        authorization_granted: false,
      };
    }
    return { outcome: failure.outcome, error: failure.error, authoritative_exchange_state_advanced: false };
  }

  const bodyHash = `sha256:${createHash("sha256").update(body).digest("hex")}`;

  // Idempotency check: if the attempt is already submitted, check whether
  // the body hash matches. Same body = idempotent replay. Different body =
  // conflict. This handles the common retry case without requiring a
  // separate idempotency table — the attempt_id is the natural boundary.
  const existingAttempt = ownedAttempt;
  if (existingAttempt && (existingAttempt.status === "submitted" ||
      existingAttempt.status === "verification_pending" ||
      existingAttempt.status === "verified" ||
      existingAttempt.status === "failed" ||
      existingAttempt.status === "inconclusive" ||
      existingAttempt.status === "verifier_error")) {
    const existingHash = existingAttempt.submission_body_hash as string | undefined;
    if (existingHash && safeEqual(existingHash, bodyHash)) {
      return {
        operation: "attempt_submitted",
        outcome: "idempotent_replay",
        resource_id: args.attempt_id,
        idempotent_replay: true,
        attempt_status: existingAttempt.status as string,
        body_hash: bodyHash,
        authoritative_exchange_state_advanced: false,
        commitment_created: false,
        authorization_granted: false,
        signal_state_advanced: false,
        note: "Submission already received. This is an idempotent replay of the original submission.",
      };
    }
    return {
      operation: "attempt_submitted",
      outcome: "conflict",
      idempotent_replay: false,
      error: "Idempotency key reuse with different submission body",
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
    };
  }

  try {
    const result = await submitAttempt({
      signalId: args.signal_id,
      attemptId: args.attempt_id,
      actorId,
      mediaType,
      bodyHash,
      body,
      artifactReferences: args.artifact_references,
    });
    await logEncounter({
      targetDomain: signal.publisher.domain,
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "ok",
      metadata: { tool: "exchange_submit_attempt", signal_id: args.signal_id, attempt_id: args.attempt_id, body_hash: bodyHash },
    });
    return {
      operation: "attempt_submitted",
      outcome: "submitted",
      resource_id: result.attempt_id,
      idempotent_replay: false,
      attempt_status: result.status,
      body_hash: bodyHash,
      authoritative_exchange_state_advanced: false,
      commitment_created: false,
      authorization_granted: false,
      signal_state_advanced: false,
      note: "Submission received. Verification is Steward-controlled. This does not verify a Contribution or advance exchange state.",
    };
  } catch (e) {
    return {
      operation: "attempt_submitted",
      outcome: "error",
      idempotent_replay: false,
      error: e instanceof Error ? e.message : "Failed",
      authoritative_exchange_state_advanced: false,
    };
  }
}

// ─── exchange_create_proposal_from_attempt ───────────────────────────────────
//
// Creates an ordinary Contribution Proposal from a verified signal attempt.
// Delegates to the canonical signal-server proposal flow. Does NOT create a
// Commitment. The proposal enters the existing bilateral terms-hash acceptance
// flow.

export async function handleCreateProposalFromAttempt(
  req: NextRequest,
  args: {
    signal_id: string;
    attempt_id: string;
    idempotency_key: string;
    qualification_id?: string;
    title?: string;
    proposed_contribution?: string;
    consideration?: unknown[];
  },
): Promise<Record<string, unknown>> {
  const ip = requestIdentity(req);
  // Rate limit — mirrors POST /api/exchange/signals/{id}/attempts/{id}/proposal
  // (signal-proposal dimension, 10/hr, fail-closed).
  const rateLimited = await checkSignalProposalRateLimit(ip);
  if (rateLimited) {
    await logEncounter({
      targetDomain: "",
      endpoint: "/api/mcp",
      req,
      method: "POST",
      result: "rate_limited",
      metadata: { tool: "exchange_create_proposal_from_attempt", signal_id: args.signal_id, attempt_id: args.attempt_id },
    });
    return rateLimited;
  }

  const actorKey = req.headers.get("x-exchange-agent-key") ?? req.headers.get("x-exchange-proposer-key");
  const actorId = resolveActorId(req, actorKey);

  const attempt = await getAttempt(args.signal_id, args.attempt_id, actorId);
  if (!attempt) {
    return { outcome: "not_found", attempt_id: args.attempt_id };
  }
  const signal = await getAttemptSignal(attempt);
  if (!signal) {
    return { outcome: "not_found", signal_id: args.signal_id };
  }

  if (signal.follow_on.mode === "none") {
    return {
      outcome: "not_allowed",
      error: "Signal does not allow proposal follow-on",
      authoritative_exchange_state_advanced: false,
    };
  }


  if (attempt.status !== "verified") {
    return {
      outcome: "not_verified",
      error: "Attempt must be verified before creating a proposal",
      attempt_status: attempt.status,
      authoritative_exchange_state_advanced: false,
    };
  }

  const verification = await getVerification(args.attempt_id);
  if (!verification || verification.status !== "passed" || verification.signal_revision_hash !== attempt.signal_revision_hash) {
    return {
      outcome: "no_verification",
      error: "No verification found for attempt",
      authoritative_exchange_state_advanced: false,
    };
  }

  // Idempotency check: an attempt can only yield one proposal. If a
  // proposal already exists from this attempt (via contribution_proposal_origins),
  // return it as an idempotent replay. The idempotency_key is required by
  // the spec, but the natural replay boundary is the attempt_id — you
  // cannot create two proposals from the same verified attempt.
  const admin = getExchangeAdmin();
  const { data: existingOrigin } = await admin.from("contribution_proposal_origins")
    .select("proposal_id")
    .eq("attempt_id", args.attempt_id)
    .maybeSingle();

  if (existingOrigin) {
    const { data: existingProposal } = await admin.from("exchange_records")
      .select("id, public_id, state, title, created_at")
      .eq("id", existingOrigin.proposal_id)
      .maybeSingle();
    if (existingProposal) {
      return {
        operation: "proposal_created",
        outcome: "idempotent_replay",
        resource_id: existingProposal.public_id,
        idempotent_replay: true,
        exchange: existingProposal,
        origin: {
          kind: "exchange_signal",
          signal_id: args.signal_id,
          attempt_id: args.attempt_id,
        },
        human_review_required: true,
        authoritative_exchange_state_advanced: false,
        commitment_created: false,
        authorization_granted: false,
        signal_state_advanced: false,
        note: "Proposal already created from this attempt. This is an idempotent replay.",
      };
    }
  }

  // Check qualification if required
  let qualificationId: string | undefined;
  if (signal.follow_on.qualification_required) {
    const qualId = args.qualification_id ?? req.headers.get("x-qualification-id");
    if (!qualId || typeof qualId !== "string") {
      return {
        outcome: "qualification_required",
        error: "Qualification ID required for this signal's follow-on policy",
        authoritative_exchange_state_advanced: false,
      };
    }
    const { getQualification } = await import("./signal-server");
    const qual = await getQualification(qualId);
    if (!qual) {
      return { outcome: "not_found", qualification_id: qualId };
    }
    if (qual.subject_actor_id !== actorId) {
      return { outcome: "forbidden", error: "Qualification does not belong to this actor" };
    }
    if (qual.status !== "qualified") {
      return { outcome: "conflict", error: `Qualification is ${qual.status}` };
    }
    if (!qualificationMatchesAttempt(qual, attempt, verification, signal)) return { outcome: "conflict", error: "Qualification is not valid for this verified attempt and revision" };
    qualificationId = qualId;
  }

  const publisher = await findCompany(signal.publisher.domain);
  if (!publisher || publisher.verification_status !== "verified") {
    return { outcome: "forbidden", error: "Publisher domain is not verified", authoritative_exchange_state_advanced: false };
  }
  const { data: registeredActor } = actorKey ? await admin.from("exchange_agents").select("id")
    .eq("agent_key_hash", hashSecret(actorKey)).maybeSingle() : { data: null };

  // Create the proposal (same logic as the HTTP proposal route)
  const proposerKey = newSecret("proposal");
  const publicId = newPublicId();

  const { data: proposal, error } = await admin.from("exchange_records").insert({
    public_id: publicId,
    kind: "contribution_proposal",
    state: "proposed",
    target_domain: signal.publisher.domain,
    company_id: publisher.id,
    initiator_agent_id: registeredActor?.id ?? null,
    initiator_identity: { type: "agent", id: actorId },
    title: args.title ?? signal.title,
    observation: signal.summary,
    proposed_contribution: args.proposed_contribution ?? signal.description,
    desired_outcome: signal.desired_outcome.description,
    evidence: signal.evidence?.map((e) => e.uri) ?? [],
    proposed_consideration: Array.isArray(args.consideration) ? args.consideration : [],
    proposal_detail: {
      category: signal.follow_on.proposal_template?.contribution_kind ?? "other",
      required_authorization: {
        inspect_public: !signal.constraints.private_data_access,
        sandbox_test: false,
        repository_read: false,
        repository_write: signal.constraints.repository_write,
        private_data: signal.constraints.private_data_access,
        credential_access: false,
        production_modify: signal.constraints.production_write,
        deploy: false,
        penetration_testing: false,
      },
      origin: "exchange_signal",
    },
    proposer_key_hash: hashSecret(proposerKey),
  }).select("id, public_id, state, title, created_at").single();

  if (error) {
    return {
      operation: "proposal_created",
      outcome: "server_error",
      error: "Failed to create proposal",
      authoritative_exchange_state_advanced: false,
    };
  }

  // Record origin linkage
  const { recordProposalOrigin } = await import("./signal-server");
  await recordProposalOrigin({
    proposalId: proposal.id,
    originKind: "exchange_signal",
    signalId: args.signal_id,
    signalRevision: signal.revision,
    signalRevisionHash: signal.revision_hash,
    attemptId: args.attempt_id,
    verificationId: verification.id as string,
    qualificationId,
  });

  // Consume qualification if present (with compensating delete on failure)
  if (qualificationId) {
    const { consumeQualification } = await import("./signal-server");
    try {
      await consumeQualification(qualificationId, actorId);
    } catch (e) {
      // Compensating delete — don't leave an orphaned proposal
      await admin.from("exchange_records").delete().eq("id", proposal.id);
      return {
        operation: "proposal_created",
        outcome: "qualification_consumption_failed",
        idempotent_replay: false,
        error: "Qualification consumption failed — proposal not created",
        detail: e instanceof Error ? e.message : "unknown",
        authoritative_exchange_state_advanced: false,
        commitment_created: false,
        authorization_granted: false,
      };
    }
  }

  // Log the successful encounter — same as the HTTP proposal-from-attempt route.
  await logEncounter({
    targetDomain: signal.publisher.domain,
    endpoint: "/api/mcp",
    req,
    method: "POST",
    result: "ok",
    metadata: { tool: "exchange_create_proposal_from_attempt", signal_id: args.signal_id, attempt_id: args.attempt_id, proposal_id: proposal.public_id },
  });

  return {
    operation: "proposal_created",
    outcome: "created",
    resource_id: proposal.public_id,
    idempotent_replay: false,
    exchange: proposal,
    proposer_key: proposerKey,
    origin: {
      kind: "exchange_signal",
      signal_id: args.signal_id,
      signal_revision: signal.revision,
      signal_revision_hash: signal.revision_hash,
      attempt_id: args.attempt_id,
      verification_id: verification.id,
      qualification_id: qualificationId,
    },
    human_review_required: true,
    authoritative_exchange_state_advanced: false,
    commitment_created: false,
    authorization_granted: false,
    signal_state_advanced: false,
    warning: "Save this proposal key. This is an ordinary Contribution Proposal. No Commitment has been created. Bilateral terms-hash acceptance is still required.",
  };
}
