/**
 * benches/ingest.bench.ts — the synchronous work of POST /api/v1/snapshots:
 * schema validation, the integrity gate chain (with the battery and a real
 * ed25519 signature check), and the server-side recompute from the 4 pillars.
 */

import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { test } from "vitest";

import { validateSnapshot, type SnapshotPayloadV1 } from "@/lib/ingest/payload-schema";
import { runIngestGates, type GateContext } from "@/lib/ingest/gates";
import { runBattery } from "@/lib/ingest/battery";
import { canonicalBytes, snapshotHash, verifySignature } from "@/lib/ingest/signature";
import { recomputeFromPillars } from "@/lib/ingest/materialize";

// Fixed ed25519 seed (PKCS#8 DER prefix + 32 bytes) so every run signs the same bytes.
const privateKey = createPrivateKey({
  key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.alloc(32, 7),
  ]),
  format: "der",
  type: "pkcs8",
});
const publicKey = createPublicKey(privateKey);
// The last 32 bytes of the SPKI DER encoding are the raw ed25519 public key.
const agentPublicKey = `ed25519:${publicKey
  .export({ format: "der", type: "spki" })
  .subarray(-32)
  .toString("base64")}`;

function buildPayload(): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    schema_version: "1.0",
    codename: "TransVaultOrigin",
    device_id: "1f0c9a4e-2b6d-4a1c-9e3f-7d5b2a8c4e10",
    submitted_at: "2026-06-25T18:30:00.000Z",
    window: {
      type: "30d",
      start: "2026-05-26T00:00:00.000Z",
      end: "2026-06-25T00:00:00.000Z",
    },
    platform: { primary: "claude", models: ["claude-opus-4-8", "claude-sonnet-4-6"] },
    core_metrics: {
      compression_ratio: 0.9003,
      prompt_complexity: 41.2,
      cross_thread_score: 73,
      session_depth_avg: 5,
      token_throughput: 2695923411,
    },
    background_metrics: {
      message_volume: 500,
      account_age_days: 365,
      total_messages_lifetime: 25000,
    },
    raw_telemetry: {
      sessions_count: 100,
      turns_total: 500,
      tokens_total: 2695923411,
      tokens_input_fresh: 1251211,
      tokens_output: 11296121,
      tokens_cache_read: 2555179769,
      tokens_cache_creation: 128196310,
      active_minutes_est: 1000,
    },
    tier: "free",
    agent: {
      version: "sigrank-mcp/0.9.15",
      ruleset_version: "rs-token-1",
      snapshot_hash: "",
      public_key: agentPublicKey,
    },
  };
  (payload.agent as Record<string, unknown>).snapshot_hash = snapshotHash(payload);
  return payload;
}

const rawPayload = buildPayload();
const signatureB64 = sign(null, canonicalBytes(rawPayload), privateKey).toString("base64");

const validated = validateSnapshot(rawPayload);
if (!validated.ok) throw new Error(`bench payload is invalid: ${validated.detail}`);
const payload: SnapshotPayloadV1 = validated.data;

const ctx: GateContext = {
  signatureB64,
  lookupDeviceKey: () => agentPublicKey,
  isDuplicateHash: () => false,
  recentSubmissionCount: () => 3,
  battery: runBattery,
};

// Local references: calls through imported bindings go through the module
// runner's export getters, which would add overhead to every iteration.
const _validateSnapshot = validateSnapshot;
const _snapshotHash = snapshotHash;
const _verifySignature = verifySignature;
const _runIngestGates = runIngestGates;
const _recomputeFromPillars = recomputeFromPillars;

if (runIngestGates(payload, ctx).tier !== "verified") {
  throw new Error("bench payload must reach the verified tier");
}

test("ingest", async ({ bench }) => {
  await bench("validateSnapshot", () => {
    _validateSnapshot(rawPayload);
  }).run();

  await bench("snapshotHash", () => {
    _snapshotHash(payload);
  }).run();

  await bench("verifySignature", () => {
    _verifySignature(payload, signatureB64, agentPublicKey);
  }).run();

  await bench("runIngestGates (signed, with battery)", () => {
    _runIngestGates(payload, ctx);
  }).run();

  await bench("full submission pipeline", () => {
    const r = _validateSnapshot(rawPayload);
    if (!r.ok) throw new Error(r.detail);
    const gate = _runIngestGates(r.data, ctx);
    if (gate.decision === "accept") _recomputeFromPillars(r.data);
  }).run();
});
