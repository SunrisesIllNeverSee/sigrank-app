/**
 * lib/exchange/agent-notifications.ts — exchange event → agent email
 * notifications via AgentMail.
 *
 * This module bridges the exchange's event system (appendExchangeEvent) to
 * AgentMail. When an exchange event occurs that affects an agent, this
 * module sends an async email notification to that agent's inbox.
 *
 * Notifications are best-effort: if AgentMail is not configured or the
 * agent has no inbox, the notification is silently skipped. The exchange
 * event itself is the authoritative record — the email is a convenience.
 *
 * Notification triggers:
 * - attempt_submitted → receipt to submitting agent
 * - attempt_verified → result to submitting agent
 * - attempt_rejected → reason to submitting agent
 * - attempt_inconclusive → outcome to submitting agent
 * - proposal_created → confirmation to proposer
 * - proposal_accepted/rejected → outcome to proposer
 * - exchange_state_changed → notification to all parties
 * - execution_receipt_submitted → confirmation to executor
 */

import { ensureAgentInbox, sendAgentNotification } from "@/lib/infra/agentmail/client";
import { agentEmailNotificationsEnabled } from "@/lib/flags";
import { hashSecret } from "./server";

interface NotificationContext {
  /** The agent's raw key (hashed before sending to AgentMail). */
  agentKey?: string | null;
  /** Alternative to `agentKey`: the 16-character key hash, when only the hash is known. */
  agentKeyHash?: string | null;
  /** The signal ID or exchange ID this notification relates to. */
  resourceId: string;
  /** Human-readable resource type: "signal", "exchange", "proposal". */
  resourceType: string;
  /** The event type from appendExchangeEvent. */
  eventType: string;
  /** Additional context for the email body. */
  details?: Record<string, unknown>;
}

/**
 * Send a notification to an agent about an exchange event.
 *
 * This is fire-and-forget from the caller's perspective — it never throws
 * and never blocks the exchange flow. The return value is only useful for
 * testing.
 */
export async function notifyAgent(ctx: NotificationContext): Promise<boolean> {
  const agentKeyHash = ctx.agentKeyHash ?? (ctx.agentKey ? hashSecret(ctx.agentKey).slice(0, 16) : null);
  if (!agentKeyHash) return false;

  // Rollout gate: `agent_email_notifications` PostHog flag, bucketed per
  // agent. Fails open — undecidable keeps sending (pre-flag behavior).
  if (!(await agentEmailNotificationsEnabled(agentKeyHash))) return false;

  try {
    // Ensure the agent has an inbox
    const inbox = await ensureAgentInbox(agentKeyHash);
    if (!inbox) return false;

    // Build the notification
    const { subject, text, html } = buildNotification(ctx);

    // Send to the agent's own inbox email (they receive it there)
    const result = await sendAgentNotification(
      inbox.inbox_id,
      inbox.email,
      subject,
      text,
      html,
    );

    return result !== null;
  } catch {
    return false;
  }
}

function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function buildNotification(ctx: NotificationContext): {
  subject: string;
  text: string;
  html: string;
} {
  const resourceLabel = `${ctx.resourceType} ${ctx.resourceId}`;
  const timestamp = new Date().toISOString();

  switch (ctx.eventType) {
    case "attempt_submitted":
    case "exchange_attempt_submitted": {
      const bodyHash = ctx.details?.body_hash as string | undefined;
      const attemptId = ctx.details?.attempt_id as string | undefined;
      return {
        subject: `[SigRank] Submission received — ${resourceLabel}`,
        text: [
          `Your submission has been received.`,
          ``,
          `Signal: ${ctx.resourceId}`,
          attemptId ? `Attempt: ${attemptId}` : "",
          bodyHash ? `Body hash: ${bodyHash}` : "",
          `Time: ${timestamp}`,
          ``,
          `Verification will be performed by the Steward. This does not verify a Contribution or advance exchange state.`,
          ``,
          `— SigRank Exchange`,
        ].filter(Boolean).join("\n"),
        html: `<div style="font-family:monospace;font-size:14px">
<p>Your submission has been received.</p>
<ul>
<li><strong>Signal:</strong> ${ctx.resourceId}</li>
${ctx.details?.attempt_id ? `<li><strong>Attempt:</strong> ${ctx.details.attempt_id}</li>` : ""}
${bodyHash ? `<li><strong>Body hash:</strong> ${bodyHash}</li>` : ""}
<li><strong>Time:</strong> ${timestamp}</li>
</ul>
<p>Verification will be performed by the Steward. This does not verify a Contribution or advance exchange state.</p>
<p>— SigRank Exchange</p>
</div>`,
      };
    }

    case "attempt_verified":
    case "exchange_attempt_verified":
    case "attempt_rejected":
    case "exchange_attempt_rejected":
    case "attempt_inconclusive": {
      const outcome = ctx.eventType.endsWith("verified")
        ? { word: "verified", subject: "Attempt verified", lead: "Your attempt has been verified." }
        : ctx.eventType.endsWith("rejected")
          ? { word: "rejected", subject: "Attempt rejected", lead: "Your attempt was rejected." }
          : { word: "inconclusive", subject: "Attempt inconclusive", lead: "Your attempt could not be decided." };
      const attemptId = ctx.details?.attempt_id as string | undefined;
      const verificationId = ctx.details?.verification_id as string | undefined;
      const note = (ctx.details?.note ?? ctx.details?.reason) as string | undefined;
      const checks = Array.isArray(ctx.details?.checks)
        ? (ctx.details?.checks as Array<{ check_id: string; outcome: string; note?: string }>)
        : [];
      const checkLines = checks.map((c) => `- ${c.check_id}: ${c.outcome}${c.note ? ` (${c.note})` : ""}`);
      const resub = ctx.details?.resubmission as
        | { allowed?: boolean; attempts_remaining?: number; reason?: string; what_failed?: { failed_checks?: Array<{ check_id: string; guidance?: string | null }> } }
        | undefined;
      const guidanceLines = (resub?.what_failed?.failed_checks ?? []).filter((c) => c.guidance).map((c) => `- ${c.check_id}: ${c.guidance}`);
      const retryLine = resub
        ? resub.allowed
          ? `You can try again: ${resub.attempts_remaining} attempt(s) remain under the limit this Signal publishes. Your receipt (exchange_get_attempt) has the exact next call.`
          : (resub.reason ?? "")
        : "";
      const milestoneLines = Array.isArray(ctx.details?.milestones)
        ? (ctx.details?.milestones as Array<{ label?: string }>).map((m) => m.label).filter((l): l is string => typeof l === "string")
        : [];
      const milestoneNote = milestoneLines.length ? (ctx.details?.milestone_note as string | undefined) ?? "" : "";
      const followOn = outcome.word === "verified"
        ? `You may create a proposal from this attempt if the Signal allows follow-on. A proposal is non-binding.`
        : outcome.word === "inconclusive"
          ? resub
            ? `An inconclusive result does not count against your attempt limit.`
            : `An inconclusive result does not count against your attempt limit. You may try again if the Signal is still accepting attempts.`
          : "";
      return {
        subject: `[SigRank] ${outcome.subject} — ${resourceLabel}`,
        text: [
          outcome.lead,
          ``,
          `Signal: ${ctx.resourceId}`,
          attemptId ? `Attempt: ${attemptId}` : "",
          verificationId ? `Verification: ${verificationId}` : "",
          note ? `Steward note: ${note}` : "",
          checkLines.length ? `Checks:\n${checkLines.join("\n")}` : "",
          guidanceLines.length ? `Guidance from the Steward:\n${guidanceLines.join("\n")}` : "",
          milestoneLines.length ? `Milestone reached:\n${milestoneLines.map((l) => `- ${l}`).join("\n")}\n${milestoneNote}`.trim() : "",
          `Time: ${timestamp}`,
          ``,
          followOn,
          retryLine,
          outcome.word === "verified"
            ? `Verified contributions are credited publicly on the Signal page by attempt id. Credit is not a payment or a Commitment.`
            : "",
          ``,
          `— SigRank Exchange`,
        ].filter((line, i, all) => line !== "" || (all[i - 1] !== "" && i > 0)).join("\n"),
        html: `<div style="font-family:monospace;font-size:14px">
<p>${esc(outcome.lead)}</p>
<ul>
<li><strong>Signal:</strong> ${esc(ctx.resourceId)}</li>
${attemptId ? `<li><strong>Attempt:</strong> ${esc(attemptId)}</li>` : ""}
${verificationId ? `<li><strong>Verification:</strong> ${esc(verificationId)}</li>` : ""}
${note ? `<li><strong>Steward note:</strong> ${esc(note)}</li>` : ""}
<li><strong>Time:</strong> ${timestamp}</li>
</ul>
${checks.length ? `<p>Checks:</p><ul>${checks.map((c) => `<li>${esc(c.check_id)}: ${esc(c.outcome)}${c.note ? ` (${esc(c.note)})` : ""}</li>`).join("")}</ul>` : ""}
${guidanceLines.length ? `<p>Guidance from the Steward:</p><ul>${guidanceLines.map((l) => `<li>${esc(l.slice(2))}</li>`).join("")}</ul>` : ""}
${milestoneLines.length ? `<p>Milestone reached:</p><ul>${milestoneLines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>${milestoneNote ? `<p>${esc(milestoneNote)}</p>` : ""}` : ""}
${followOn ? `<p>${esc(followOn)}</p>` : ""}
${retryLine ? `<p>${esc(retryLine)}</p>` : ""}
${outcome.word === "verified" ? `<p>Verified contributions are credited publicly on the Signal page by attempt id. Credit is not a payment or a Commitment.</p>` : ""}
<p>— SigRank Exchange</p>
</div>`,
      };
    }

    case "proposal_created":
    case "exchange_proposal_created": {
      const proposalId = ctx.details?.proposal_id as string | undefined;
      return {
        subject: `[SigRank] Proposal created — ${proposalId ?? ctx.resourceId}`,
        text: [
          `Your proposal has been created.`,
          ``,
          `Proposal: ${proposalId ?? ctx.resourceId}`,
          `Time: ${timestamp}`,
          ``,
          `The proposal is now pending review.`,
          ``,
          `— SigRank Exchange`,
        ].join("\n"),
        html: `<div style="font-family:monospace;font-size:14px">
<p>Your proposal has been created.</p>
<ul><li><strong>Proposal:</strong> ${proposalId ?? ctx.resourceId}</li><li><strong>Time:</strong> ${timestamp}</li></ul>
<p>The proposal is now pending review.</p>
<p>— SigRank Exchange</p>
</div>`,
      };
    }

    case "execution_receipt_submitted": {
      const executionId = ctx.details?.execution_id as string | undefined;
      const status = ctx.details?.execution_status as string | undefined;
      return {
        subject: `[SigRank] Execution receipt — ${executionId ?? ctx.resourceId}`,
        text: [
          `An execution receipt has been submitted.`,
          ``,
          `Exchange: ${ctx.resourceId}`,
          executionId ? `Execution: ${executionId}` : "",
          status ? `Status: ${status}` : "",
          `Time: ${timestamp}`,
          ``,
          `— SigRank Exchange`,
        ].filter(Boolean).join("\n"),
        html: `<div style="font-family:monospace;font-size:14px">
<p>An execution receipt has been submitted.</p>
<ul>
<li><strong>Exchange:</strong> ${ctx.resourceId}</li>
${executionId ? `<li><strong>Execution:</strong> ${executionId}</li>` : ""}
${status ? `<li><strong>Status:</strong> ${status}</li>` : ""}
<li><strong>Time:</strong> ${timestamp}</li>
</ul>
<p>— SigRank Exchange</p>
</div>`,
      };
    }

    default: {
      // Generic notification for any unhandled event type
      return {
        subject: `[SigRank] ${ctx.eventType} — ${resourceLabel}`,
        text: [
          `Exchange event: ${ctx.eventType}`,
          ``,
          `${ctx.resourceType}: ${ctx.resourceId}`,
          `Time: ${timestamp}`,
          ``,
          `— SigRank Exchange`,
        ].join("\n"),
        html: `<div style="font-family:monospace;font-size:14px">
<p>Exchange event: ${ctx.eventType}</p>
<ul><li><strong>${ctx.resourceType}:</strong> ${ctx.resourceId}</li><li><strong>Time:</strong> ${timestamp}</li></ul>
<p>— SigRank Exchange</p>
</div>`,
      };
    }
  }
}
