import { describe, it, expect, vi, afterEach } from "vitest";

const entries = [
  { codename: "signal-aaaa000001", display_name: null, rank: 1 },
  { codename: "signal-bbbb000002", display_name: "Second", rank: 2 },
];

afterEach(() => {
  vi.doUnmock("@/lib/seo/indexing-policy");
  vi.resetModules();
});

describe("board ItemList follows the profile-indexing switch", () => {
  it("emits nothing while OPERATOR_PROFILES_SEARCH_INDEXABLE is false (its urls are googlebot-noindex profiles)", async () => {
    const policy = await import("@/lib/seo/indexing-policy");
    expect(policy.OPERATOR_PROFILES_SEARCH_INDEXABLE).toBe(false);
    const { leaderboardItemListIfIndexable } = await import("@/lib/jsonld");
    expect(leaderboardItemListIfIndexable(entries, "/board/all")).toEqual([]);
  });

  it("emits the list again, unchanged, when the switch is true", async () => {
    vi.resetModules();
    const actual = await vi.importActual<typeof import("@/lib/seo/indexing-policy")>("@/lib/seo/indexing-policy");
    vi.doMock("@/lib/seo/indexing-policy", () => ({ ...actual, OPERATOR_PROFILES_SEARCH_INDEXABLE: true }));
    const { leaderboardItemListIfIndexable, leaderboardItemList } = await import("@/lib/jsonld");
    const out = leaderboardItemListIfIndexable(entries, "/board/all");
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(leaderboardItemList(entries, "/board/all"));
    expect(out[0].itemListElement).toHaveLength(2);
  });
});
