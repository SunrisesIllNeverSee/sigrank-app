import { NextResponse } from "next/server";
import { SITE_ORIGIN } from "@/lib/seo";
import { z } from "zod";
import { snapshotPayloadSchema } from "@/lib/ingest/payload-schema";

export const revalidate = 3600;

const problemContent = {
  "application/json": { schema: { type: "object", description: "Legacy operation-specific JSON error. Inspect error, reason, status or detail.", properties: { error: { type: "string" }, reason: { type: "string" }, status: { type: "string" }, detail: { type: "string" }, message: { type: "string" }, code: { type: "string" } } } },
  "application/problem+json": {
    schema: { $ref: "#/components/schemas/Problem" },
  },
};

const errorJson = { "application/json": { schema: { type: "object", required: ["error"], properties: { error: { type: "string" }, detail: { type: "string" } } } } };

const commonErrors = {
  "400": { $ref: "#/components/responses/BadRequest" },
  "429": { $ref: "#/components/responses/RateLimited" },
  "500": { $ref: "#/components/responses/InternalError" },
};

export async function GET() {
  const spec = {
    openapi: "3.0.3",
    info: {
      title: "SigRank SignalAF API",
      version: "1.0.0",
      description:
        "Versioned public API for AI operator benchmark data. Read endpoints are public unless stated otherwise. Error formats vary by operation: shared infrastructure may return RFC 9457 Problem Details, while legacy handlers return operation-specific JSON. API versioning uses URL path segments (/api/v1, /api/v2, etc.). Breaking changes ship under a new major version. Deprecated operations return a Deprecation header (RFC 9745) and a Sunset header with the retirement date. See the versioning and deprecation policy at /developers#versioning.",
      contact: {
        name: "SigRank SignalAF",
        url: `${SITE_ORIGIN}/contact`,
      },
      "x-deprecation-policy": `${SITE_ORIGIN}/developers#versioning`,
      "x-sunset-policy": `${SITE_ORIGIN}/developers#versioning`,
    },
    externalDocs: {
      description: "SignalAF Developer Portal",
      url: `${SITE_ORIGIN}/developers`,
    },
    servers: [
      {
        url: `${SITE_ORIGIN}/api/v1`,
        description: "Production API v1",
      },
    ],
    "x-service-info": {
      name: "SigRank SignalAF",
      categories: ["ai-benchmarking", "operator-scoring", "token-efficiency", "developer-tools"],
      description:
        "Ranks AI operators by token-cascade efficiency using privacy-preserving token telemetry.",
      url: SITE_ORIGIN,
      docs: `${SITE_ORIGIN}/developers`,
      mcp: `${SITE_ORIGIN}/.well-known/mcp.json`,
      cli: "npx sigrank",
    },
    paths: {
      "/leaderboard": {
        get: {
          summary: "Get the operator leaderboard",
          description:
            "Get current AI-operator rankings by Yield with optional window, platform, and limit filters. Rate-limit state is returned in RateLimit headers.",
          operationId: "getLeaderboard",
          tags: ["leaderboard"],
          parameters: [
            {
              name: "window",
              in: "query",
              description: "Time window for leaderboard rankings: 7d, 30d, 90d, or all_time.",
              schema: { type: "string", enum: ["7d", "30d", "90d", "all_time"] },
            },
            {
              name: "limit",
              in: "query",
              description: "Maximum number of operators to return (1–2000, default 25).",
              schema: { type: "integer", default: 25, minimum: 1, maximum: 2000 },
            },
            { name: "platform", in: "query", description: "Filter by AI platform (e.g. claude, chatgpt).", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Leaderboard data",
              headers: {
                "RateLimit-Policy": { schema: { type: "string" } },
                RateLimit: { schema: { type: "string" } },
              },
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/Leaderboard" } },
              },
            },
            ...commonErrors,
          },
        },
      },
      "/operators/{codename}": {
        get: {
          summary: "Get an operator profile",
          description:
            "Retrieve a public operator profile by codename, including class tier, global rank, percentile, Yield, Leverage, Velocity, and SNR. Rate-limit state is returned in RateLimit headers.",
          operationId: "getOperator",
          tags: ["operators"],
          parameters: [
            {
              name: "codename",
              in: "path",
              required: true,
              description: "The operator's unique codename (e.g. signal-ae3b5c3c55).",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Operator profile",
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/Operator" } },
              },
            },
            "404": { $ref: "#/components/responses/NotFound" },
            ...commonErrors,
          },
        },
      },
      "/operators/{codename}/history": {
        get: {
          summary: "Get operator rank history",
          description:
            "Retrieve longitudinal rank history for a single operator, showing rank movement over time across snapshot windows.",
          operationId: "getOperatorHistory",
          tags: ["operators"],
          parameters: [
            {
              name: "codename",
              in: "path",
              required: true,
              description: "The operator's unique codename (e.g. signal-ae3b5c3c55).",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Rank history",
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/OperatorHistory" } },
              },
            },
            "404": { $ref: "#/components/responses/NotFound" },
            ...commonErrors,
          },
        },
      },
      "/metrics/leaders": {
        get: {
          summary: "Get operator leaders by metric",
          description:
            "Return the public rankings for a specified metric; anonymous list limits apply. Metric definitions are available at /methodology.",
          operationId: "getMetricLeaders",
          parameters: [{ name: "metric", in: "query", required: true, description: "Metric alias, such as yield, leverage, velocity, snr or op_ratio.", schema: { type: "string" } }],
          tags: ["metrics"],
          responses: {
            "200": {
              description: "Metric leaderboard",
              content: { "application/json": { schema: { $ref: "#/components/schemas/Leaderboard" } } },
            },
            ...commonErrors,
          },
        },
      },
      "/hall-of-signal": {
        get: {
          summary: "Get all-time records and badge holders",
          description:
            "Return all-time record holders and badge recipients across SigRank metrics. Includes category leaders and notable operator achievements.",
          operationId: "getHallOfSignal",
          tags: ["hall"],
          responses: {
            "200": {
              description: "Hall of Signal data",
              content: { "application/json": { schema: { $ref: "#/components/schemas/HallOfSignal" } } },
            },
            ...commonErrors,
          },
        },
      },
      "/snapshots": {
        post: {
          summary: "Submit a token telemetry snapshot",
          description: "Submit a token-telemetry snapshot signed by an enrolled device. A browser session is not required.",
          operationId: "submitSnapshot",
          "x-retry-boundary": "Signed append and possible board materialization; retry the identical signed payload/snapshot_hash only. Receipt may include persistence/verification flags; never regenerate submission identity on an ambiguous retry.",
          tags: ["submissions"],
          security: [{ agentSignature: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Snapshot" } },
            },
          },
          responses: {
            "202": { description: "Snapshot received; processing currently completes in this request. No pollable job resource is exposed.", content: { "application/json": { schema: { type: "object", required: ["status", "submission_id", "persisted"], properties: { status: { type: "string", enum: ["received"] }, submission_id: { type: "string" }, operator_id: { type: "string" }, persisted: { type: "boolean" }, flags: { type: "array", items: { type: "object" } }, scoring_eta_seconds: { type: "integer" } } } } } },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "429": { $ref: "#/components/responses/RateLimited" },
            "500": { $ref: "#/components/responses/InternalError" },
          },
        },
      },
      "/stats/compare-bump": {
        post: {
          operationId: "bumpComparisonCounter",
          summary: "Record a comparison event",
          description: "Increments the public comparisons counter. Optional Idempotency-Key: 16-128 URL-safe ASCII characters; use a random token per event. Replays with identical raw body bytes (maximum 8192 bytes) do not increment again for 24 hours; changed bytes return 409. Only hashes are stored. Unkeyed calls are best effort and may double count. Keyed calls return 503 (with Retry-After) while durable idempotency storage is unavailable; retry with the same key.",
          "x-retry-boundary": "Unkeyed event is non-idempotent. For a keyed retry keep the identical key and raw bytes within 24 hours; honor Retry-After and stop on 409.",
          tags: ["stats"],
          parameters: [{ name: "Idempotency-Key", in: "header", required: false, description: "Random token identifying this event.", schema: { type: "string", minLength: 16, maxLength: 128, pattern: "^[A-Za-z0-9._~-]+$" } }],
          responses: {
            "200": { description: "Event recorded or replayed", headers: { "Idempotency-Replayed": { description: "true when a previous request with this key was replayed (keyed requests only).", schema: { type: "boolean" } } }, content: { "application/json": { schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean", enum: [true] } } } } } },
            "400": { description: "Invalid idempotency key", content: errorJson },
            "409": { description: "Key reused with different body bytes", content: errorJson },
            "413": { description: "Keyed request body exceeds 8192 bytes", content: errorJson },
            "429": { description: "Rate limited", content: errorJson },
            "503": { description: "Durable idempotency unavailable; retry with the same key", content: errorJson },
          },
        },
      },
      "/contact": {
        post: {
          operationId: "sendContactMessage",
          "x-retry-boundary": "External email delivery. Timeout/500 may follow provider acceptance; automatic retry can duplicate delivery. No application idempotency guarantee.", summary: "Send a public contact message",
          description: "Public, IP rate limited. Sends through the email provider; retries may send duplicate messages. No Idempotency-Key guarantee is offered.",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email", "message"], properties: { name: { type: "string", maxLength: 100 }, email: { type: "string", format: "email", maxLength: 254 }, message: { type: "string", minLength: 1, maxLength: 5000 } } } } } },
          responses: { "200": { description: "Provider accepted message", content: { "application/json": { schema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["sent"] } } } } } }, "400": { description: "Invalid contact message", content: problemContent }, "429": { description: "Too many messages", content: problemContent }, "500": { description: "Provider failed", content: problemContent }, "503": { description: "Contact delivery not configured", content: problemContent } },
        },
      },
      "/submissions": {
        get: {
          operationId: "getSubmissions", summary: "Get raw trusted snapshot submissions",
          description: "Bounded top-N list, not a complete paginated corpus. Anonymous callers are capped; a configured x-api-key raises the cap. total counts returned entries only.",
          parameters: [{ name: "limit", in: "query", schema: { type: "integer", default: 200, minimum: 1, maximum: 1000 } }, { name: "window", in: "query", schema: { type: "string", enum: ["all", "7d", "30d", "90d", "all_time"], default: "all" } }, { name: "metric", in: "query", schema: { type: "string", default: "yield_" } }],
          responses: { "200": { description: "Bounded submissions envelope", content: { "application/json": { schema: { type: "object", required: ["window", "metric", "generated_at", "total", "entries"], properties: { window: { type: "string" }, metric: { type: "string" }, generated_at: { type: "string", format: "date-time" }, total: { type: "integer" }, entries: { type: "array", items: { $ref: "#/components/schemas/SubmissionEntry" } }, gated: { type: "boolean" }, note: { type: "string" } } } } } }, ...commonErrors },
        },
      },
      "/ingest-parse": {
        post: {
          operationId: "previewTelemetryPaste",
          "x-retry-boundary": "Computation only, no database writes; retries repeat computation.", summary: "Parse telemetry without persisting",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } } } },
          responses: { "200": { description: "Computed telemetry preview", content: { "application/json": { schema: { type: "object", required: ["ruleset", "input", "output", "cacheCreate", "cacheRead", "signaRate", "classTier"], properties: { ruleset: { type: "string" }, input: { type: "number" }, output: { type: "number" }, cacheCreate: { type: "number" }, cacheRead: { type: "number" }, signaRate: { type: "number" }, classTier: { type: "string" } } } } } }, "400": { description: "Invalid JSON or missing text", content: problemContent }, "422": { description: "Telemetry could not be parsed", content: problemContent } },
        },
      },
      "/ingest-paste": {
        post: {
          operationId: "submitTelemetryPaste",
          "x-retry-boundary": "Authenticated append-only review inbox plus analytics; best-effort storage and current generated identity do not provide durable exactly-once behavior. Ambiguous retries can create another inbox entry.", summary: "Score a paste and append it to the review inbox",
          description: "Requires browser session. Codename comes from the session. Computes synchronously and returns historical 202 plus estimated scoring time; there is no job status URL or polling contract. Does not publish to the board. Existing persistence is best effort, so receipt is not proof of durable storage.",
          "x-browser-session-required": true,
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["raw_paste"], properties: { raw_paste: { type: "string" }, window_type: { type: "string", default: "30d" }, window_end: { type: "string", format: "date-time" } } } } } },
          responses: { "202": { description: "Score computed and receipt acknowledged", content: { "application/json": { schema: { type: "object", required: ["status", "submission_id", "signa_rate", "class_tier"], properties: { status: { type: "string", enum: ["received"] }, submission_id: { type: "string" }, signa_rate: { type: "number" }, class_tier: { type: "string" }, scoring_eta_seconds: { type: "integer" } } } } } }, "400": { description: "Invalid paste body", content: problemContent }, "401": { description: "Browser session required", content: problemContent }, "422": { description: "Telemetry could not be parsed", content: problemContent } },
        },
      },
      "/premium/insights": {
        get: {
          summary: "Get premium operator insights",
          description:
            "Return premium operator insights including extended telemetry breakdowns and archetype analysis. Requires x402 USDC micropayment.",
          operationId: "getPremiumInsights",
          tags: ["premium"],
          "x-payment-info": {
            intent: "charge",
            method: "tempo",
            amount: "0.01",
            currency: "USDC",
          },
          responses: {
            "200": {
              description: "Premium insights data",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "402": {
              description: "Payment required",
              content: problemContent,
            },
            ...commonErrors,
          },
        },
      },
      "/premium/cascade-report": {
        get: {
          summary: "Get premium cascade analysis report",
          description:
            "Return a detailed token-cascade analysis report for a specific operator, including input/output/cache breakdowns and efficiency diagnostics. Requires x402 USDC micropayment.",
          operationId: "getCascadeReport",
          tags: ["premium"],
          parameters: [
            {
              name: "codename",
              in: "query",
              required: true,
              description: "The operator's unique codename to analyze.",
              schema: { type: "string" },
            },
          ],
          "x-payment-info": {
            intent: "charge",
            method: "tempo",
            amount: "0.05",
            currency: "USDC",
          },
          responses: {
            "200": {
              description: "Cascade report",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "402": { description: "Payment required", content: problemContent },
            ...commonErrors,
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
        agentSignature: { type: "apiKey", in: "header", name: "X-Agent-Signature", description: "Signature from the enrolled device for the submitted snapshot." },
      },
      responses: {
        BadRequest: {
          description: "Invalid request",
          content: problemContent,
        },
        Unauthorized: {
          description: "Authentication required",
          content: problemContent,
        },
        NotFound: {
          description: "Resource not found",
          content: problemContent,
        },
        RateLimited: {
          description: "Rate limit exceeded",
          headers: {
            "Retry-After": { schema: { type: "integer" }, description: "Seconds to wait before retrying." },
            "RateLimit-Policy": { schema: { type: "string" }, description: "Rate limit policy description." },
            RateLimit: { schema: { type: "string" }, description: "Current rate limit state." },
            "RateLimit-Limit": { schema: { type: "integer" }, description: "Maximum requests per window." },
            "RateLimit-Remaining": { schema: { type: "integer" }, description: "Remaining requests in window." },
            "RateLimit-Reset": { schema: { type: "integer" }, description: "Seconds until window resets." },
          },
          content: problemContent,
        },
        InternalError: {
          description: "Unexpected server error",
          content: problemContent,
        },
        Deprecated: {
          description: "This operation is deprecated and will be retired. See the Deprecation and Sunset headers for details.",
          headers: {
            Deprecation: {
              schema: { type: "boolean" },
              description: "Present and true when the operation is deprecated (RFC 8594).",
            },
            Sunset: {
              schema: { type: "string", format: "http-date" },
              description: "HTTP-date after which the deprecated operation will no longer be available (RFC 8594).",
            },
            Link: {
              schema: { type: "string" },
              description: "Link to the replacement operation or deprecation policy (rel='successor-version' or rel='deprecation-policy').",
            },
          },
          content: problemContent,
        },
      },
      schemas: {
        Problem: {
          type: "object",
          required: ["type", "title", "status", "detail", "code", "message"],
          properties: {
            type: { type: "string", format: "uri-reference" },
            title: { type: "string" },
            status: { type: "integer", minimum: 400, maximum: 599 },
            detail: { type: "string" },
            instance: { type: "string", format: "uri-reference" },
            code: { type: "string", description: "Stable machine-readable error code." },
            message: { type: "string", description: "Human-readable error message." },
            hint: { type: "string", description: "Recovery guidance for agents and developers." },
          },
        },
        Leaderboard: {
          type: "object", required: ["metric", "window", "generated_at", "ruleset_version", "total_operators", "entries"],
          properties: {
            metric: { type: "string" }, window: { type: "string" }, generated_at: { type: "string", format: "date-time" }, ruleset_version: { type: "string" },
            total_operators: { type: "integer", minimum: 0, description: "Count in this bounded response, not the full corpus." },
            entries: { type: "array", items: { $ref: "#/components/schemas/LeaderboardEntry" } },
            gated: { type: "boolean" }, note: { type: "string" }, mode: { type: "string" },
          },
        },
        LeaderboardEntry: {
          type: "object", required: ["rank", "operator_id", "codename", "claimed", "class_tier", "platform", "yield_"],
          properties: {
            rank: { type: "integer" }, operator_id: { type: "string" }, codename: { type: "string" }, claimed: { type: "boolean" },
            display_name: { type: "string", nullable: true }, class_tier: { type: "string" }, platform: { type: "string" }, window: { type: "string", nullable: true },
            yield_: { type: "number", nullable: true }, leverage: { type: "number", nullable: true }, velocity: { type: "number", nullable: true }, snr: { type: "number", nullable: true },
            signa_rate: { type: "number" }, percentile: { type: "number" }, is_placeholder: { type: "boolean" },
            input_tokens: { type: "number", nullable: true }, output_tokens: { type: "number", nullable: true }, cache_creation_tokens: { type: "number", nullable: true }, cache_read_tokens: { type: "number", nullable: true }, total_tokens: { type: "number", nullable: true },
          },
        },
        Operator: {
          type: "object", required: ["operator_id", "codename", "claimed", "class_tier", "current_rank", "current_metrics"],
          properties: {
            operator_id: { type: "string" }, codename: { type: "string" }, display_name: { type: "string", nullable: true }, claimed: { type: "boolean" }, class_tier: { type: "string" }, platform: { type: "string", nullable: true },
            supporter_tier: { type: "string", nullable: true }, verification_status: { type: "string", nullable: true }, account_age_days: { type: "integer" }, total_messages: { type: "integer" },
            current_rank: { type: "object", required: ["global", "percentile"], properties: { global: { type: "integer", nullable: true }, percentile: { type: "number" } } },
            current_metrics: { type: "object", required: ["signa_rate", "yield_", "leverage", "velocity", "snr"], properties: { signa_rate: { type: "number" }, yield_: { type: "number", nullable: true }, leverage: { type: "number", nullable: true }, velocity: { type: "number", nullable: true }, snr: { type: "number", nullable: true }, dev10x: { type: "number", nullable: true }, compression_ratio: { type: "number" }, session_depth: { type: "number" }, prompt_complexity: { type: "number" }, signal_force: { type: "number" }, drift_ratio: { type: "number", nullable: true } } },
            last_seen: { type: "string", format: "date-time" }, ruleset_version: { type: "string" }, is_placeholder: { type: "boolean" },
          },
        },
        SubmissionEntry: {
          type: "object", required: ["rank", "snapshot_id", "codename", "claimed", "yield_", "class_tier"],
          properties: {
            rank: { type: "integer" }, snapshot_id: { type: "string" }, codename: { type: "string" }, claimed: { type: "boolean" }, platform: { type: "string", nullable: true }, window: { type: "string", nullable: true }, class_tier: { type: "string" },
            yield_: { type: "number", nullable: true }, leverage: { type: "number", nullable: true }, snr: { type: "number", nullable: true }, op_ratio: { type: "number", nullable: true },
            input_tokens: { type: "number", nullable: true }, output_tokens: { type: "number", nullable: true }, cache_creation_tokens: { type: "number", nullable: true }, cache_read_tokens: { type: "number", nullable: true }, total_tokens: { type: "number", nullable: true }, submitted_at: { type: "string", nullable: true },
          },
        },
        HallOfSignal: {
          type: "object", required: ["generated_at", "categories"], properties: {
            generated_at: { type: "string", format: "date-time" }, categories: { type: "array", items: { type: "object", required: ["reward_id", "name"], properties: {
              reward_id: { type: "string" }, name: { type: "string" }, value: { type: "string", description: "Formatted record value, including any unit suffix." }, operator: { type: "string" }, achieved_at: { type: "string" },
              operators: { type: "array", items: { type: "string" } }, is_placeholder: { type: "boolean" }, note: { type: "string" },
            }, description: "Single-recipient records include value/operator/achieved_at; multi-recipient records include operators. Optional fields are omitted when unavailable." } },
          },
        },
        Snapshot: z.toJSONSchema(snapshotPayloadSchema, { target: "openapi-3.0", io: "input", unrepresentable: "any" }),
        OperatorHistory: {
          type: "object", required: ["codename", "claimed", "window", "points", "is_placeholder"],
          properties: {
            codename: { type: "string" }, claimed: { type: "boolean" }, window: { type: "string" }, is_placeholder: { type: "boolean" },
            points: { type: "array", items: { type: "object", properties: {
              date: { type: "string" }, signa_rate: { type: "number" }, yield_: { type: "number" }, global_rank: { type: "integer", nullable: true }, class_tier: { type: "string" },
            } } },
          },
        },
      },
    },
  };

  return new NextResponse(JSON.stringify(spec, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
