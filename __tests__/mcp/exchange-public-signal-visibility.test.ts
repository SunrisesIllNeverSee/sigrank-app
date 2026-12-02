// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const rows = [
    { id: "public", status: "published", visibility: "public", current_revision: 1, created_at: "2026-01-01" },
    { id: "private", status: "published", visibility: "private", current_revision: 1, created_at: "2026-01-02" },
    { id: "participants", status: "published", visibility: "participants_only", current_revision: 1, created_at: "2026-01-03" },
    { id: "publisher", status: "published", visibility: "publisher_visible", current_revision: 1, created_at: "2026-01-04" },
    { id: "draft", status: "draft", visibility: "public", current_revision: 1, created_at: "2026-01-05" },
  ];
  const calls: string[] = [];
  function from(table: string) {
    let data: Record<string, unknown>[] = table === "exchange_signals" ? rows : [{ signal_id: "public", revision: 2, canonical_document: { signal_id: "uncommitted-private", participation: { visibility: "private" } } }, ...rows.map(r => ({ signal_id: r.id, revision: 1, revision_hash: "hash-" + r.id, canonical_document: { signal_id: r.id, participation: { visibility: r.visibility } } }))];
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
describe("public Exchange Signal discovery boundary", () => {
  beforeEach(() => { h.calls.length = 0; });
  it("returns only published public documents with default and explicit published filters", async () => {
    for (const filters of [{}, { status: "published" as const }]) {
      expect((await listSignals(filters)).signals).toEqual([{ signal_id: "public", revision_hash: "hash-public", participation: { visibility: "public" } }]);
    }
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
    expect(await getSignal("public", { publicOnly: true })).toEqual({ signal_id: "public", revision_hash: "hash-public", participation: { visibility: "public" } });
  });
  it("preserves internal callers that independently enforce authorization", async () => {
    expect(await getSignal("private")).toEqual({ signal_id: "private", revision_hash: "hash-private", participation: { visibility: "private" } });
  });
});
