import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { LearnCompareLinks } from "@/components/home/LearnCompareLinks";
import { MiniBoard } from "@/components/home/MiniBoard";
import {
  GOOGLE_INDEX_KEEP_ALTERNATIVES,
  GOOGLE_INDEX_KEEP_VS,
  isGoogleOnlyNoindex,
} from "@/lib/seo/search-index-policy";
import { OPERATOR_PROFILES_SEARCH_INDEXABLE } from "@/lib/seo/indexing-policy";
import type { LeaderboardRow } from "@/lib/board/types";

describe("homepage Learn / Compare links", () => {
  const hrefs = () =>
    [...render(<LearnCompareLinks />).container.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    );

  it("links the index-eligible target pages", () => {
    const h = hrefs();
    for (const p of [
      "/token-telemetry",
      "/ai-operator-scoring",
      "/metrics",
      "/guides/how-to-measure-ai-coding-efficiency",
      ...GOOGLE_INDEX_KEEP_VS,
      ...GOOGLE_INDEX_KEEP_ALTERNATIVES,
    ]) {
      expect(h).toContain(p);
    }
  });

  it("never links a googlebot-noindex page or a share page", () => {
    for (const h of hrefs()) {
      expect(h).not.toMatch(/^\/s\//);
      expect(isGoogleOnlyNoindex(h as string)).toBe(false);
    }
  });

  it("every link has a readable label (no raw slug) and markup is plain links", () => {
    const { container } = render(<LearnCompareLinks />);
    expect(container.innerHTML).not.toMatch(/sr-only|hidden|display:\s*none/);
    for (const a of container.querySelectorAll("a")) {
      expect(a.textContent).not.toMatch(/^[a-z0-9-]+$/);
      expect((a.textContent ?? "").length).toBeGreaterThan(3);
    }
  });
});

const row = (codename: string, over: Record<string, unknown>, pending = false) =>
  ({
    operator: {
      operator_id: codename,
      codename,
      display_name: codename,
      claimed: true,
      status: "active",
      profile_visibility: "public",
      ...over,
    },
    snapshot: { cascade: null },
    global_rank: 1,
    pending,
    telemetry: { fresh_input: 1, output: 1, cache_create: 1, cache_read: 1 },
  }) as unknown as LeaderboardRow;

describe("MiniBoard profile links", () => {
  // Owner decision 2026-12-01: profiles are out of the index site-wide, so the
  // claimed public profile is nofollow too (it was a plain link before).
  it("renders rel=nofollow for every profile while profile indexing is off", () => {
    const rows = [
      row("okop", {}),
      row("seedop", { claimed: false }),
      row("privop", { profile_visibility: "private" }),
      row("nosnap", {}, true),
    ];
    const { container } = render(<MiniBoard metric="yield" rows={rows} />);
    const rel = (c: string) => container.querySelector(`a[href="/user/${c}"]`)?.getAttribute("rel");
    expect(OPERATOR_PROFILES_SEARCH_INDEXABLE).toBe(false);
    expect(rel("okop")).toBe("nofollow");
    expect(rel("seedop")).toBe("nofollow");
    expect(rel("privop")).toBe("nofollow");
    expect(rel("nosnap")).toBe("nofollow");
  });
});
