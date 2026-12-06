// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import Ajv from "ajv";
import { NextRequest } from "next/server";

const fixtures = vi.hoisted(() => ({ row: {
  operator: { operator_id: "synthetic-1", codename: "synthetic-one", claimed: true, primary_domain: "claude", display_name: null, current_supporter_tier: null },
  snapshot: { cascade: null, class_tier: "POWER I", signa_rate: 1, compression_ratio: 0.5, prompt_complexity: { value: 2 }, ruleset_version: "v1", session_depth: 1, signal_force: 1 },
  telemetry: null, global_rank: 1, percentile: 100, snapshot_date: "2026-01-01", window_type: "30d",
} }));
vi.mock("@/lib/board", () => ({
  getMetricLeaders: async () => [fixtures.row], getLeaderboard: async () => [fixtures.row], getOperator: async () => fixtures.row, isOperatorRetired: async () => false,
  getHallOfSignal: async () => [{ reward_id: "RW.28", title: "Synthetic record", value: "5x", operator_codename: "synthetic-one", date: "2026-01-01", isPlaceholder: false }],
}));
vi.mock("@/lib/board/batched-windows", () => ({ computeBatchedWindows: async () => null }));
vi.mock("@/lib/infra/api-gate", () => ({ rateLimit: () => ({ ok: true }), rateLimitHeaders: () => ({}), rateLimitedResponse: vi.fn(), enforceListGate: (_req: unknown, limit: number) => ({ limit, gated: true }) }));
import { GET as openapi } from "@/app/openapi.json/route";
import { GET as metrics } from "@/app/api/v1/metrics/leaders/route";
import { GET as hall } from "@/app/api/v1/hall-of-signal/route";
import { GET as submissions } from "@/app/api/v1/submissions/route";
import { GET as operator } from "@/app/api/v1/operators/[codename]/route";

describe("public REST response schema fixtures", () => {
  it("validates real serialized metric/submission/operator and both hall record branches", async () => {
    const spec = await (await openapi()).json();
    const ajv = new Ajv({ strict: false, validateFormats: false });
    const request = new NextRequest("https://signalaf.com/api/v1/metrics/leaders?metric=yield");
    const responses = [
      ["Leaderboard", await metrics(request)],
      ["HallOfSignal", await hall(request)],
      ["Operator", await operator(request, { params: Promise.resolve({ codename: "synthetic-one" }) })],
    ] as const;
    for (const [name, response] of responses) {
      const validate = ajv.compile({ ...spec.components.schemas[name], components: spec.components });
      const body = await response.json();
      expect(validate(body), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true);
      const invalid = { ...body };
      delete invalid[spec.components.schemas[name].required[0]];
      expect(validate(invalid)).toBe(false);
    }
    const result = await (await submissions(request)).json();
    const validate = ajv.compile(spec.components.schemas.SubmissionEntry);
    expect(result.entries).toHaveLength(1);
    expect(validate(result.entries[0]), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ ...result.entries[0], yield_: "incorrect-type" })).toBe(false);
  });
  it("keeps unique callable operation names, resolvable schema references and schemas for every nonpremium response", async () => {
    const spec = await (await openapi()).json();
    const names = new Set<string>();
    for (const [path, methods] of Object.entries(spec.paths)) {
      if (path.startsWith("/premium/")) continue; // explicitly excluded owner scope
      for (const operation of Object.values(methods as Record<string, Record<string, any>>)) {
        expect(operation.operationId).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
        expect(names.has(operation.operationId)).toBe(false);
        names.add(operation.operationId);
        for (let response of Object.values(operation.responses) as Record<string, any>[]) {
          if (response.$ref) response = spec.components.responses[response.$ref.split("/").at(-1)];
          expect(Object.keys(response.content ?? {}), `${path} response content`).not.toHaveLength(0);
          for (const media of Object.values(response.content) as Record<string, any>[]) expect(media.schema).toBeDefined();
        }
      }
    }
    const visit = (node: any): void => {
      if (!node || typeof node !== "object") return;
      if (node.$ref?.startsWith("#/")) {
        let target: any = spec;
        for (const part of node.$ref.slice(2).split("/")) target = target?.[part];
        expect(target, node.$ref).toBeDefined();
      }
      for (const child of Object.values(node)) visit(child);
    };
    visit(spec);
    expect(spec.paths["/contact"].post["x-retry-boundary"]).toContain("duplicate");
    expect(spec.paths["/ingest-parse"].post["x-retry-boundary"]).toContain("no database writes");
  });
});
