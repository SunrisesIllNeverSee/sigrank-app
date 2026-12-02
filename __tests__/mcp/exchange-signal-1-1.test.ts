// @vitest-environment node
/**
 * exchange-signal/1.1: version union, optional requirements, golden hashes for
 * the live 1.0 revisions, the published JSON Schema, and the worked examples.
 */
import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ExchangeSignalInputSchema,
  ExchangeSignalInputSchema10,
  ExchangeSignalInputSchema11,
  SignalAttemptInputSchema,
  SignalAttemptSubmissionSchema,
} from "@/lib/exchange-gateway/src/signal-schema";
import { computeRevisionHash } from "@/lib/exchange-gateway/src/signal-revision";
import { EXCHANGE_EXAMPLES, resolveExampleName } from "@/lib/exchange-gateway/examples";
import { validateSubmissionFormat } from "@/lib/exchange/submission-validation";
import { GET as schema11 } from "@/app/schemas/exchange-signal/1.1/route";
import { GET as schema10 } from "@/app/schemas/exchange-signal/1.0/route";
import { GET as exampleRoute } from "@/app/schemas/exchange-signal/1.1/examples/[name]/route";
import { GET as examplesIndex } from "@/app/schemas/exchange-signal/1.1/examples/route";
import { NextRequest } from "next/server";
import { vi } from "vitest";

vi.mock("@/lib/exchange/server", async (orig) => ({ ...(await orig<typeof import("@/lib/exchange/server")>()), logEncounter: vi.fn(async () => {}) }));

const root = (p: string) => resolve(__dirname, "../..", p);
const json = (p: string) => JSON.parse(readFileSync(root(p), "utf8"));

describe("golden hashes: live 1.0 revisions are unchanged", () => {
  const fixture = json("__tests__/fixtures/exchange/live-signal-revisions-1.0.json") as { revisions: Array<Record<string, any>> };

  it("has the four live revisions", () => expect(fixture.revisions).toHaveLength(4));

  for (const [index, stored] of fixture.revisions.entries()) {
    it(`revision ${index + 1} hashes to its recorded revision_hash`, () => {
      const { revision_hash, ...document } = stored;
      expect(computeRevisionHash(document as never)).toBe(revision_hash);
    });

    it(`revision ${index + 1} survives a pass through the version-union parser byte for byte`, () => {
      // What a publisher would have sent: the stored document minus fields the server adds.
      const { revision_hash, signal_id, revision, canonical_url, publisher, status, ...input } = stored;
      const parsed = ExchangeSignalInputSchema.parse({ ...input, signal_id });
      expect(parsed.schema_version).toBe("exchange-signal/1.0");
      expect("requirements" in parsed).toBe(false);
      const rebuilt = {
        ...parsed, signal_id, revision, canonical_url, publisher, status,
        timestamps: { ...parsed.timestamps, published_at: stored.timestamps.published_at },
      };
      expect(computeRevisionHash(rebuilt as never)).toBe(revision_hash);
    });
  }
});

describe("version union", () => {
  const base = EXCHANGE_EXAMPLES.signal.document as Record<string, any>;
  const { example: _marker, requirements, ...core } = base;

  it("accepts 1.0 without requirements and adds no field", () => {
    const parsed = ExchangeSignalInputSchema.parse({ ...core, schema_version: "exchange-signal/1.0" });
    expect(Object.keys(parsed)).not.toContain("requirements");
  });

  it("rejects requirements on a 1.0 document instead of dropping them", () => {
    const result = ExchangeSignalInputSchema10.safeParse({ ...core, schema_version: "exchange-signal/1.0", requirements });
    expect(result.success).toBe(false);
    expect(ExchangeSignalInputSchema.safeParse({ ...core, schema_version: "exchange-signal/1.0", requirements }).success).toBe(false);
    expect("requirements" in ExchangeSignalInputSchema10.parse({ ...core, schema_version: "exchange-signal/1.0" })).toBe(false);
  });

  it("accepts 1.1 with no requirements, and does not invent a default", () => {
    const parsed = ExchangeSignalInputSchema.parse({ ...core, schema_version: "exchange-signal/1.1" });
    expect(parsed.schema_version).toBe("exchange-signal/1.1");
    expect("requirements" in parsed).toBe(false);
  });

  it("accepts a partial requirements block and adds no defaults to it", () => {
    const parsed = ExchangeSignalInputSchema11.parse({ ...core, schema_version: "exchange-signal/1.1", requirements: { difficulty: "standard" } });
    expect(parsed.requirements).toEqual({ difficulty: "standard" });
  });

  it("rejects unknown requirement keys instead of stripping them", () => {
    expect(ExchangeSignalInputSchema11.safeParse({ ...core, schema_version: "exchange-signal/1.1", requirements: { difficulty: "standard", reward: "10" } }).success).toBe(false);
  });

  it("rejects an unknown schema version", () => {
    expect(ExchangeSignalInputSchema.safeParse({ ...core, schema_version: "exchange-signal/9.9" }).success).toBe(false);
  });

  it("still forces the non-obligation invariants on 1.1", () => {
    expect(ExchangeSignalInputSchema.safeParse({ ...core, schema_version: "exchange-signal/1.1", consideration: { ...core.consideration, creates_obligation: true } }).success).toBe(false);
    expect(ExchangeSignalInputSchema.safeParse({ ...core, schema_version: "exchange-signal/1.1", follow_on: { ...core.follow_on, commitment_automatic: true } }).success).toBe(false);
  });

  it("includes requirements in the hashed document", () => {
    const a = ExchangeSignalInputSchema.parse({ ...core, schema_version: "exchange-signal/1.1", requirements: { difficulty: "standard" } });
    const b = ExchangeSignalInputSchema.parse({ ...core, schema_version: "exchange-signal/1.1", requirements: { difficulty: "advanced" } });
    const doc = (s: any) => ({ ...s, signal_id: "sig_x", revision: 1 });
    expect(computeRevisionHash(doc(a))).not.toBe(computeRevisionHash(doc(b)));
  });
});

describe("published JSON Schemas", () => {
  const ajv11 = new Ajv2020({ strict: false }).compile(json("lib/exchange-gateway/exchange-signal-1.1.schema.json"));
  const ajv10 = new Ajv2020({ strict: false }).compile(json("lib/exchange-gateway/exchange-signal-1.0.schema.json"));

  it("serves 1.1 at its own $id and leaves 1.0 as it was", async () => {
    const r11 = await schema11(new NextRequest("https://signalaf.com/schemas/exchange-signal/1.1"));
    const doc11 = await r11.json();
    expect(doc11.$id).toBe("https://signalaf.com/schemas/exchange-signal/1.1");
    expect(doc11.properties.schema_version.const).toBe("exchange-signal/1.1");
    const r10 = await schema10(new NextRequest("https://signalaf.com/schemas/exchange-signal/1.0"));
    const doc10 = await r10.json();
    expect(doc10.$id).toBe("https://signalaf.com/schemas/exchange-signal/1.0");
    expect(doc10.properties.requirements).toBeUndefined();
  });

  it("agrees with zod on the example Signal and on a bad requirement", () => {
    const { example: _e, ...signal } = EXCHANGE_EXAMPLES.signal.document as Record<string, any>;
    expect(ExchangeSignalInputSchema.safeParse(signal).success).toBe(true);
    expect(ajv11(signal)).toBe(true);
    const bad = { ...signal, requirements: { difficulty: "expert" } };
    expect(ExchangeSignalInputSchema.safeParse(bad).success).toBe(false);
    expect(ajv11(bad)).toBe(false);
    // A 1.1 document is not a valid 1.0 document and the reverse.
    expect(ajv10(signal)).toBe(false);
  });

  it("agrees with zod on every live 1.0 revision", () => {
    const fixture = json("__tests__/fixtures/exchange/live-signal-revisions-1.0.json") as { revisions: Array<Record<string, any>> };
    for (const stored of fixture.revisions) {
      const { revision_hash, signal_id, revision, canonical_url, publisher, status, ...input } = stored;
      expect(ExchangeSignalInputSchema.safeParse(input).success).toBe(true);
      expect(ajv10(input)).toBe(true);
    }
  });
});

describe("worked examples", () => {
  it("each carries example: true", () => {
    for (const entry of Object.values(EXCHANGE_EXAMPLES)) expect((entry.document as { example?: unknown }).example).toBe(true);
  });

  it("validate against the live zod schemas", () => {
    const { example: _a, ...signal } = EXCHANGE_EXAMPLES.signal.document as Record<string, any>;
    const { example: _b, ...attempt } = EXCHANGE_EXAMPLES.attempt.document as Record<string, any>;
    const { example: _c, ...submission } = EXCHANGE_EXAMPLES.submission.document as Record<string, any>;
    const s = ExchangeSignalInputSchema.safeParse(signal);
    expect(s.success, JSON.stringify(s.error?.issues)).toBe(true);
    const a = SignalAttemptInputSchema.safeParse(attempt);
    expect(a.success, JSON.stringify(a.error?.issues)).toBe(true);
    const sub = SignalAttemptSubmissionSchema.safeParse(submission);
    expect(sub.success, JSON.stringify(sub.error?.issues)).toBe(true);
  });

  it("the example submission passes the example Signal's format checks, and a body missing a field does not", () => {
    const signal = ExchangeSignalInputSchema.parse((({ example, ...rest }) => rest)(EXCHANGE_EXAMPLES.signal.document as Record<string, any>));
    const submission = EXCHANGE_EXAMPLES.submission.document as { media_type: string; body: string };
    expect(validateSubmissionFormat(signal.submission, { mediaType: submission.media_type, body: submission.body }).ok).toBe(true);
    expect(validateSubmissionFormat(signal.submission, { mediaType: submission.media_type, body: "{}" }).ok).toBe(false);
  });

  it("the example Signal does not label itself starter", () => {
    expect((EXCHANGE_EXAMPLES.signal.document as any).requirements.difficulty).not.toBe("starter");
  });

  it("are served at the documented paths, with or without .json", async () => {
    for (const [name, entry] of Object.entries(EXCHANGE_EXAMPLES)) {
      expect(resolveExampleName(name)).toBe(name);
      expect(resolveExampleName(entry.file)).toBe(name);
      const res = await exampleRoute(new NextRequest(`https://signalaf.com/schemas/exchange-signal/1.1/examples/${entry.file}`), { params: Promise.resolve({ name: entry.file }) });
      expect(res.status).toBe(200);
      expect((await res.json()).example).toBe(true);
    }
    const missing = await exampleRoute(new NextRequest("https://signalaf.com/x"), { params: Promise.resolve({ name: "nope" }) });
    expect(missing.status).toBe(404);
    const index = await (await examplesIndex()).json();
    expect(index.examples).toHaveLength(3);
  });
});
