/**
 * lib/exchange/signal-eligibility.ts — one rule for "does this Signal accept a
 * new attempt right now", shared by MCP, the HTTP API, the opportunity feed,
 * attempt creation and submission validation.
 *
 * A Signal accepts a new attempt only when all of these hold:
 * - its live lifecycle status (the signal row, not the hashed document) is `published`;
 * - its revision's `expires_at` has not been reached;
 * - its revision's `accepts_attempts_until` has not been reached.
 *
 * Deadlines are exclusive and compared in UTC epoch milliseconds: a deadline T
 * accepts at any instant before T and refuses at T itself. A deadline that does
 * not parse as a timestamp refuses (fail closed) rather than being ignored.
 *
 * This decides new participation only. An attempt that already exists keeps the
 * rights it was created with: it is submitted and verified against its pinned
 * revision whatever the Signal's lifecycle is now.
 *
 * Pure and dependency-free so the same code runs on the server and in tests.
 */

export type ParticipationReason =
  | "open"
  | "not_published"
  | "paused"
  | "closed"
  | "withdrawn"
  | "expired"
  | "attempt_window_closed"
  | "invalid_deadline";

export interface SignalParticipation {
  accepting_attempts: boolean;
  reason: ParticipationReason;
}

export interface ParticipationInput {
  /** Live lifecycle status from the signal row. */
  status: string | null | undefined;
  expires_at?: string | null;
  accepts_attempts_until?: string | null;
}

/** Plain-language explanation for each reason, shared by HTTP and MCP replies. */
export const PARTICIPATION_MESSAGES: Record<ParticipationReason, string> = {
  open: "This Signal is accepting new attempts.",
  not_published: "This Signal is not published.",
  paused: "This Signal is paused by its publisher and is not accepting new attempts. It may reopen.",
  closed: "This Signal is closed and no longer accepts new attempts.",
  withdrawn: "This Signal was withdrawn and no longer accepts new attempts.",
  expired: "This Signal has expired and no longer accepts new attempts.",
  attempt_window_closed: "The window for new attempts on this Signal has closed.",
  invalid_deadline: "This Signal's deadline could not be read, so it is not accepting new attempts.",
};

const STATUS_REASONS: Record<string, ParticipationReason> = {
  paused: "paused",
  closed: "closed",
  withdrawn: "withdrawn",
  expired: "expired",
};

/** True when `now` is at or past the deadline, or the deadline does not parse. Null/absent means no deadline. */
function deadlineState(deadline: string | null | undefined, nowMs: number): "open" | "passed" | "invalid" {
  if (deadline === null || deadline === undefined || deadline === "") return "open";
  const t = Date.parse(deadline);
  if (!Number.isFinite(t)) return "invalid";
  return nowMs >= t ? "passed" : "open";
}

export function signalParticipation(input: ParticipationInput, now: Date = new Date()): SignalParticipation {
  const status = input.status ?? "";
  if (status !== "published") {
    return { accepting_attempts: false, reason: STATUS_REASONS[status] ?? "not_published" };
  }
  const nowMs = now.getTime();
  const expiry = deadlineState(input.expires_at, nowMs);
  const window = deadlineState(input.accepts_attempts_until, nowMs);
  if (expiry === "invalid" || window === "invalid") return { accepting_attempts: false, reason: "invalid_deadline" };
  if (expiry === "passed") return { accepting_attempts: false, reason: "expired" };
  if (window === "passed") return { accepting_attempts: false, reason: "attempt_window_closed" };
  return { accepting_attempts: true, reason: "open" };
}

/** Thrown by attempt creation when the write-time check refuses, carrying the same reason the pre-checks return. */
export class SignalNotAcceptingError extends Error {
  readonly reason: ParticipationReason;
  constructor(reason: ParticipationReason, message: string) {
    super(message);
    this.name = "SignalNotAcceptingError";
    this.reason = reason;
  }
}

/**
 * Participation for a served Signal document: the live status attached as
 * `lifecycle` when present (current-revision reads), else the document's own
 * status, and the deadlines of the revision the document is.
 */
export function documentParticipation(
  signal: {
    status?: string;
    lifecycle?: { status?: string } | null;
    timestamps?: { expires_at?: string | null; accepts_attempts_until?: string | null } | null;
  },
  now: Date = new Date(),
): SignalParticipation {
  return signalParticipation(
    {
      status: signal.lifecycle?.status ?? signal.status,
      expires_at: signal.timestamps?.expires_at ?? null,
      accepts_attempts_until: signal.timestamps?.accepts_attempts_until ?? null,
    },
    now,
  );
}
