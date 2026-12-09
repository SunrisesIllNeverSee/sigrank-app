import { createHash } from "node:crypto";

/** The public compare operation has no user-specific result. Keys are opaque
 * random tokens scoped to this operation; never reuse them for another event. */
export function compareRequestIdentity(key: string, body: string | Uint8Array) {
  if (!/^[A-Za-z0-9._~-]{16,128}$/.test(key)) return null;
  const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
  return { keyHash: hash(`compare-bump:v1:${key}`), requestHash: hash(body) };
}

/** Bound memory before decoding; hash bytes so malformed UTF-8 cannot alias. */
export async function readCompareBody(request: Request): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    return body;
  } finally { reader.releaseLock(); }
}

type RpcClient = {
  rpc: (name: string, args: Record<string, string>) => PromiseLike<{
    data: unknown; error: unknown;
  }>;
};

/** Fail closed: a missing RPC, failed transaction or malformed result must
 * never fall back to an unguarded increment. */
export async function bumpCompareIdempotently(client: RpcClient | null, key: string, body: string | Uint8Array) {
  const identity = compareRequestIdentity(key, body);
  if (!identity) return { status: 400, error: "invalid_idempotency_key" } as const;
  if (!client) return { status: 503, error: "idempotency_unavailable" } as const;
  try {
    const { data, error } = await client.rpc("increment_compare_idempotently", {
      p_key_hash: identity.keyHash, p_request_hash: identity.requestHash,
    });
    if (error || !["created", "replayed", "conflict"].includes(String(data))) {
      return { status: 503, error: "idempotency_unavailable" } as const;
    }
    if (data === "conflict") return { status: 409, error: "idempotency_conflict" } as const;
    return { status: 200, replayed: data === "replayed" } as const;
  } catch {
    return { status: 503, error: "idempotency_unavailable" } as const;
  }
}
