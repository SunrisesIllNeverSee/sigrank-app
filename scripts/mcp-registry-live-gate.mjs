#!/usr/bin/env node
/**
 * Pre-publish gate for mcp-registry/*.server.json.
 *
 * Refuses to publish unless the LIVE production endpoint serves what the
 * manifest claims:
 *   - every advertised protocol version answers (legacy: initialize handshake
 *     that echoes the version, then tools/list; 2026-07-28: stateless
 *     per-request envelope tools/list),
 *   - for version-locked manifests (sigrank), the legacy initialize serverInfo.version
 *     equals the manifest version,
 *   - the anonymous tools/list tool set equals the manifest's `tools`
 *     (and `tool_count`).
 * Read-only: only initialize / tools/list are sent, no key is supplied.
 *
 * The comparison logic is pure (injected probe) and unit-tested with fixtures
 * in __tests__/mcp/registry-live-gate.test.ts. Run against production only
 * from the publish workflow or by the owner:
 *   node scripts/mcp-registry-live-gate.mjs [--dir mcp-registry]
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STATELESS_VERSION = "2026-07-28";
const META_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPS_KEY = "io.modelcontextprotocol/clientCapabilities";
const PUBLISHER_KEY = "io.modelcontextprotocol.registry/publisher-provided";
const ALLOWED_HOSTS = new Set(["signalaf.com"]);
// Manifests whose version must equal the live initialize serverInfo.version.
// The Exchange server reports its own version line, so it is not locked here.
const VERSION_LOCKED = new Set(["com.signalaf/sigrank"]);

/** What a manifest claims, normalised. */
export function claimsFromManifest(manifest) {
  const pub = manifest?._meta?.[PUBLISHER_KEY] ?? {};
  const remote = (manifest.remotes ?? []).find((r) => r.type === "streamable-http");
  return {
    name: manifest.name,
    version: manifest.version,
    url: remote?.url,
    protocolVersions: pub.protocol_versions ?? [],
    tools: pub.tools ?? [],
    toolCount: pub.tool_count,
    versionLocked: VERSION_LOCKED.has(manifest.name),
  };
}

/** Pure: returns a list of human-readable problems (empty = ok). */
export function compareClaimsToLive(claims, live) {
  const problems = [];
  if (!claims.url) problems.push(`${claims.name}: manifest has no streamable-http remote`);
  if (!claims.protocolVersions.length) problems.push(`${claims.name}: manifest advertises no protocol_versions`);
  if (claims.toolCount !== undefined && claims.toolCount !== claims.tools.length) {
    problems.push(`${claims.name}: manifest tool_count ${claims.toolCount} != tools.length ${claims.tools.length}`);
  }
  const want = [...claims.tools].sort();
  for (const version of claims.protocolVersions) {
    const r = live[version];
    if (!r) {
      problems.push(`${claims.name}: no live result for protocol ${version}`);
      continue;
    }
    if (r.error) {
      problems.push(`${claims.name}: protocol ${version} failed live: ${r.error}`);
      continue;
    }
    if (r.negotiated !== undefined && r.negotiated !== version) {
      problems.push(`${claims.name}: protocol ${version} negotiated down to ${r.negotiated}`);
    }
    if (claims.versionLocked && r.serverVersion !== undefined && r.serverVersion !== claims.version) {
      problems.push(`${claims.name}@${version}: manifest version ${claims.version} != live serverInfo.version ${r.serverVersion}`);
    }
    const got = [...(r.tools ?? [])].sort();
    const missing = want.filter((t) => !got.includes(t));
    const extra = got.filter((t) => !want.includes(t));
    if (missing.length) problems.push(`${claims.name}@${version}: manifest lists tools not served live: ${missing.join(", ")}`);
    if (extra.length) problems.push(`${claims.name}@${version}: live serves tools missing from manifest: ${extra.join(", ")}`);
  }
  return problems;
}

function parseBody(text) {
  const t = text.trim();
  if (!t) return null;
  const frame = t.match(/^data:\s*(.+)$/m);
  return JSON.parse(frame ? frame[1] : t);
}

/** Network probe. `fetchImpl` is injectable for tests. */
export async function probeLive(url, version, fetchImpl = fetch) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "user-agent": "signalaf-registry-gate/1",
  };
  const post = async (body, extra = {}) => {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
      // Never follow a redirect: a 3xx would send the probe (and its verdict) off the allow-listed host.
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status >= 300 && res.status < 400) throw new Error(`redirect refused (HTTP ${res.status})`);
    const text = await res.text();
    return { status: res.status, json: text ? parseBody(text) : null };
  };
  try {
    if (version === STATELESS_VERSION) {
      const meta = { [META_KEY]: version, [CAPS_KEY]: {} };
      const r = await post(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta } },
        { "mcp-protocol-version": version, "mcp-method": "tools/list" },
      );
      if (r.json?.error) return { error: `tools/list -> ${r.json.error.code} ${r.json.error.message}` };
      if (!Array.isArray(r.json?.result?.tools)) return { error: `tools/list HTTP ${r.status} without tools` };
      return { tools: r.json.result.tools.map((t) => t.name) };
    }
    const init = await post({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "signalaf-registry-gate", version: "1" } },
    });
    if (init.json?.error || !init.json?.result) return { error: `initialize -> HTTP ${init.status} ${init.json?.error?.message ?? "no result"}` };
    const negotiated = init.json.result.protocolVersion;
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": version });
    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-protocol-version": version });
    if (list.json?.error) return { negotiated, error: `tools/list -> ${list.json.error.code} ${list.json.error.message}` };
    const serverVersion = init.json.result.serverInfo?.version;
    return { negotiated, ...(serverVersion !== undefined ? { serverVersion } : {}), tools: (list.json?.result?.tools ?? []).map((t) => t.name) };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}

export async function runGate(manifests, probe = probeLive) {
  const problems = [];
  for (const m of manifests) {
    const claims = claimsFromManifest(m);
    if (claims.url) {
      const host = new URL(claims.url).hostname;
      if (!ALLOWED_HOSTS.has(host)) {
        problems.push(`${claims.name}: refusing to probe non-production host ${host}`);
        continue;
      }
    }
    const live = {};
    for (const v of claims.protocolVersions) live[v] = claims.url ? await probe(claims.url, v) : { error: "no url" };
    problems.push(...compareClaimsToLive(claims, live));
  }
  return problems;
}

async function main() {
  const dirArg = process.argv.indexOf("--dir");
  const dir = resolve(dirArg > -1 ? process.argv[dirArg + 1] : "mcp-registry");
  const manifests = readdirSync(dir)
    .filter((f) => f.endsWith(".server.json"))
    .map((f) => JSON.parse(readFileSync(resolve(dir, f), "utf8")));
  if (!manifests.length) {
    console.error(`no *.server.json in ${dir}`);
    process.exit(1);
  }
  const problems = await runGate(manifests);
  if (problems.length) {
    console.error("LIVE CONTRACT MISMATCH - do not publish:");
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`Live gate OK for ${manifests.map((m) => `${m.name}@${m.version}`).join(", ")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
