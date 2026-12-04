import { describe, it, expect } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";

import { validateSnapshot } from "@/lib/ingest/payload-schema";
import { canonicalBytes } from "@/lib/ingest/canonical.mjs";
import { snapshotHash, verifySignature } from "@/lib/ingest/signature";

function base(): Record<string, unknown> {
  return {
    schema_version: "1.1",
    codename: "TransVaultOrigin",
    device_id: "1f0c9a4e-2b6d-4a1c-9e3f-7d5b2a8c4e10",
    submitted_at: "2026-12-04T18:30:00.000Z",
    window: { type: "30d", start: "2026-11-04T00:00:00.000Z", end: "2026-12-04T00:00:00.000Z" },
    platform: { primary: "claude", models: ["claude-opus-4-8"] },
    core_metrics: {
      compression_ratio: 0.9, prompt_complexity: 41.2, cross_thread_score: 73,
      session_depth_avg: 5, token_throughput: 100,
    },
    background_metrics: { message_volume: 500, account_age_days: 365, total_messages_lifetime: 25000 },
    raw_telemetry: {
      sessions_count: 100, turns_total: 500, tokens_total: 1000, tokens_input_fresh: 10,
      tokens_output: 20, tokens_cache_read: 900, tokens_cache_creation: 70, active_minutes_est: 1000,
    },
    tier: "free",
    agent: {
      version: "sigrank-mcp/0.9.15", ruleset_version: "rs-token-1",
      snapshot_hash: "sha256:x", public_key: "ed25519:pkMEwTRuT+XFpOhInnMvZt98yKgy8MfhBTqPTv8h+NQ=",
    },
  };
}

function block(): Record<string, unknown> {
  return {
    tool: "tokenpull-integrity", version: "0.1.0", hash: "0123456789abcdef", window: "30d",
    checks: {
      record_integrity: { flags: 19, score: 0.97, codes: { time_backwards: 19 } },
      source_agreement: { flags: 1, score: null, codes: {} },
      cross_adapter: { flags: null, score: null, codes: {} },
    },
    flagCount: 20,
  };
}

describe("integrity block in the snapshot schema", () => {
  it("payload without a block is unchanged (accepted, no integrity key)", () => {
    const r = validateSnapshot(base());
    expect(r.ok).toBe(true);
    if (r.ok) expect("integrity" in r.data).toBe(false);
  });

  it("accepts a valid block (including a check that did not run) and keeps it", () => {
    const r = validateSnapshot({ ...base(), integrity: block() });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.integrity).toEqual(block());
  });

  it("rejects an extra field on the block, a check, or the payload", () => {
    expect(validateSnapshot({ ...base(), integrity: { ...block(), note: "x" } }).ok).toBe(false);
    const withCheckExtra = block();
    (withCheckExtra.checks as Record<string, unknown>).record_integrity = {
      flags: 1, score: 1, codes: {}, line: 4,
    };
    expect(validateSnapshot({ ...base(), integrity: withCheckExtra }).ok).toBe(false);
  });

  it("rejects free text: bad hash, bad names, wrong tool, bad window, negative counts", () => {
    const bad = (patch: Record<string, unknown>) =>
      validateSnapshot({ ...base(), integrity: { ...block(), ...patch } }).ok;
    expect(bad({ hash: "not hex at all!!!" })).toBe(false);
    expect(bad({ tool: "other" })).toBe(false);
    expect(bad({ window: "1y" })).toBe(false);
    expect(bad({ flagCount: -1 })).toBe(false);
    expect(bad({ checks: { "Has Spaces": { flags: 0, score: 0, codes: {} } } })).toBe(false);
    expect(bad({ checks: { ok: { flags: 0, score: 0, codes: { "a b": 1 } } } })).toBe(false);
    expect(bad({ version: "x".repeat(33) })).toBe(false);
  });

  it("rejects __proto__/constructor/prototype keys and names without a leading letter", () => {
    const evil = JSON.parse('{"__proto__":{"flags":0,"score":0,"codes":{}}}');
    expect(validateSnapshot({ ...base(), integrity: { ...block(), checks: evil } }).ok).toBe(false);
    for (const n of ["constructor", "prototype", "_x", "1a"]) {
      expect(
        validateSnapshot({ ...base(), integrity: { ...block(), checks: { [n]: { flags: 0, score: 0, codes: {} } } } }).ok,
      ).toBe(false);
    }
    const evilCode = JSON.parse('{"__proto__":1}');
    expect(
      validateSnapshot({ ...base(), integrity: { ...block(), checks: { c: { flags: 0, score: 0, codes: evilCode } } } }).ok,
    ).toBe(false);
  });

  it("integrity.window must match the snapshot window.type", () => {
    expect(validateSnapshot({ ...base(), integrity: { ...block(), window: "7d" } }).ok).toBe(false);
    const allTime = { ...base(), window: { ...(base().window as object), type: "all_time" } };
    expect(validateSnapshot({ ...allTime, integrity: { ...block(), window: "all" } }).ok).toBe(true);
    expect(validateSnapshot({ ...allTime, integrity: { ...block(), window: "30d" } }).ok).toBe(false);
    const today = { ...base(), window: { ...(base().window as object), type: "today" } };
    expect(validateSnapshot({ ...today, integrity: block() }).ok).toBe(false);
  });

  it("rejects oversized blocks (too many checks, too many codes)", () => {
    const manyChecks: Record<string, unknown> = {};
    for (let i = 0; i < 21; i++) manyChecks[`c${i}`] = { flags: 0, score: 0, codes: {} };
    expect(validateSnapshot({ ...base(), integrity: { ...block(), checks: manyChecks } }).ok).toBe(false);
    const manyCodes: Record<string, number> = {};
    for (let i = 0; i < 41; i++) manyCodes[`k${i}`] = 1;
    expect(
      validateSnapshot({
        ...base(),
        integrity: { ...block(), checks: { c: { flags: 1, score: 0, codes: manyCodes } } },
      }).ok,
    ).toBe(false);
  });
});

describe("canonicalization and signature cover the integrity block", () => {
  it("payloads without the block canonicalize exactly as before", () => {
    const p = base();
    const r = validateSnapshot(p);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // zod output must canonicalize byte-identically to the raw payload (models default aside).
    expect(canonicalBytes(r.data as Record<string, unknown>).equals(canonicalBytes(p))).toBe(true);
    expect(canonicalBytes(p).toString()).not.toContain("integrity");
  });

  it("block is part of the signed bytes: signature verifies, and tampering breaks it", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    const pk = `ed25519:${raw.toString("base64")}`;
    const signed = { ...base(), integrity: block() };
    const sig = sign(null, canonicalBytes(signed), privateKey).toString("base64");

    const parsed = validateSnapshot(signed);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const data = parsed.data as Record<string, unknown>;
    expect(verifySignature(data, sig, pk)).toBe(true);

    const tampered = structuredClone(data) as { integrity: { flagCount: number } };
    tampered.integrity.flagCount = 0;
    expect(verifySignature(tampered as unknown as Record<string, unknown>, sig, pk)).toBe(false);

    const stripped = structuredClone(data);
    delete stripped.integrity;
    expect(verifySignature(stripped, sig, pk)).toBe(false);
    expect(snapshotHash(data)).not.toBe(snapshotHash(stripped));
  });
});
