// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const rows = [
    { id: "public", status: "published", visibility: "public", current_revision: 1, created_at: "2026-01-01" },
    { id: "private", status: "published", visibility: "private", current_revision: 1, created_at: "2026-01-02" },
    { id: "participants", status: "published", visibility: "participants_only", current_revision: 1, created_at: "2026-01-03" },
    { id: "publisher", status: "published", visibility: "publisher_visible", current_revision: 1, created_at: "2026-01-04" },
    { id: "draft", status: "draft", visibility: "public", current_revision: 1, created_at: "2026-01-05" },
    { id: "closed", status: "closed", visibility: "public", current_revision: 1, created_at: "2026-01-06", closed_at: "2026-12-04T09:25:17Z" },
    { id: "paused", status: "paused", visibility: "public", current_revision: 1, created_at: "2026-01-07" },
  ];
  const calls: string[] = [];
  function from(table: string) {
    let data: Record<string, unknown>[] = table === "exchange_signals" ? rows : [{ signal_id: "public", revision: 2, canonical_document: { signal_id: "uncommitted-private", participation: { visibility: "private" } } }, ...rows.map(r => ({ signal_id: r.id, revision: 1, revision_hash: "hash-" + r.id, canonical_document: { signal_id: r.id, status: "published", participation: { visibility: r.visibility } } }))];
    calls.push(table);
    let max = Infinity;
    const q = {
      select: () => q,
      order: () => q,
      limit: (n: number) => { max = n; return q; },
      eq: (key: string, value: unknown) => { data = data.filter(r => r[key] === value); return q; },
      in: (key: string, values: unknown[]) => { data = data.filter(r => values.includes(r[key])); return q; },
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data: data.slice(0, max), error: null })),
    };
    return q;
  }
  return { from, calls };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/exchange/server", () => ({ getExchangeAdmin: () => ({ from: h.from }), normalizeDomain: (s: string) => s, safeEqual: () => false }));

import { getSignal, listSignals } from "@/lib/exchange/signal-server";
import { computeRevisionHash } from "@/lib/exchange-gateway/src/signal-revision";
describe("public Exchange Signal discovery boundary", () => {
  beforeEach(() => { h.calls.length = 0; });
  it("returns only public documents, narrowed by an explicit published filter", async () => {
    expect((await listSignals({})).signals).toEqual([
      { signal_id: "public", status: "published", revision_hash: "hash-public", participation: { visibility: "public" }, lifecycle: { status: "published", closed_at: null, accepting_attempts: true, participation_reason: "open" } },
      { signal_id: "closed", status: "published", revision_hash: "hash-closed", participation: { visibility: "public" }, lifecycle: { status: "closed", closed_at: "2026-12-04T09:25:17Z", accepting_attempts: false, participation_reason: "closed" } },
      { signal_id: "paused", status: "published", revision_hash: "hash-paused", participation: { visibility: "public" }, lifecycle: { status: "paused", closed_at: null, accepting_attempts: false, participation_reason: "paused" } },
    ]);
    expect((await listSignals({ status: "published" })).signals).toEqual([{ signal_id: "public", status: "published", revision_hash: "hash-public", participation: { visibility: "public" }, lifecycle: { status: "published", closed_at: null, accepting_attempts: true, participation_reason: "open" } }]);
  });
  it("attaches live lifecycle state without changing the published document", async () => {
    for (const id of ["closed", "paused"]) {
      const served = await getSignal(id, { publicOnly: true });
      expect(served?.lifecycle?.status).toBe(id);
      expect(served?.status).toBe("published");
    }
    expect((await getSignal("closed", { publicOnly: true }))?.lifecycle?.closed_at).toBe("2026-12-04T09:25:17Z");
    expect((await listSignals({ status: "closed" })).signals.map(s => s.lifecycle?.status)).toEqual(["closed"]);
    // A read pinned to a revision returns the stored document with no live state.
    expect((await getSignal("closed", { revision: 1, revisionHash: "hash-closed" }))?.lifecycle).toBeUndefined();
  });
  it("keeps a served document verifiable against its revision hash", async () => {
    const stored = { signal_id: "s", revision: 1, status: "published", title: "t" } as never;
    const served = { ...(stored as object), canonical_url: "https://x", revision_hash: "h", lifecycle: { status: "closed", closed_at: "2026-12-04T09:25:17Z", accepting_attempts: false, participation_reason: "closed" } } as never;
    expect(computeRevisionHash(served)).toBe(computeRevisionHash(stored));
  });
  it("does not allow a draft status filter to override the public boundary", async () => {
    expect(await listSignals({ status: "draft" })).toEqual({ signals: [], next_cursor: null });
    expect(h.calls).not.toContain("exchange_signal_revisions");
  });
  it("denies restricted and draft details before looking up revisions", async () => {
    for (const id of ["private", "participants", "publisher", "draft"]) {
      expect(await getSignal(id, { publicOnly: true })).toBeNull();
    }
    expect(h.calls).not.toContain("exchange_signal_revisions");
    expect(await getSignal("public", { publicOnly: true })).toEqual({ signal_id: "public", status: "published", revision_hash: "hash-public", participation: { visibility: "public" }, lifecycle: { status: "published", closed_at: null, accepting_attempts: true, participation_reason: "open" } });
  });
  it("preserves internal callers that independently enforce authorization", async () => {
    expect(await getSignal("private")).toEqual({ signal_id: "private", status: "published", revision_hash: "hash-private", participation: { visibility: "private" }, lifecycle: { status: "published", closed_at: null, accepting_attempts: true, participation_reason: "open" } });
  });
});
