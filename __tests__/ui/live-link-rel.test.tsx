import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";

vi.mock("@/components/profile-v2/PassportCard", () => ({ PassportCard: () => null }));
vi.mock("@/components/live/WatchButton", () => ({ WatchButton: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import { ProfileActions } from "@/components/live/ProfileActions";
import { BoardBriefings } from "@/components/live/BoardBriefings";
import { SharePreview } from "@/components/live/OperatorDock";
import type { LiveOperator } from "@/lib/board/live-types";

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});

const op = (codename: string, indexable?: boolean) =>
  ({ codename, name: codename, slug: codename, last: "10/20/26", age: 5, indexable }) as unknown as LiveOperator;

describe("ProfileActions", () => {
  it("PROFILE link: plain when eligible, nofollow otherwise", () => {
    const rel = (o: LiveOperator) =>
      render(<ProfileActions op={o} />).container.querySelector('a[href^="/user/"]')?.getAttribute("rel");
    expect(rel(op("ok", true))).toBeNull();
    expect(rel(op("no", false))).toBe("nofollow");
    expect(rel(op("unk"))).toBe("nofollow");
  });
});

describe("BoardBriefings (server-rendered)", () => {
  it("profile links carry rel per eligibility", () => {
    const html = renderToString(
      <BoardBriefings ops={[op("okop", true), op("badop", false)]} stats={[]} leader={{ codename: "outsider", name: "Out" }} />,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    const rel = (c: string) => doc.querySelector(`a[href="/user/${c}"]`)?.getAttribute("rel") ?? null;
    expect(rel("okop")).toBeNull();
    expect(rel("badop")).toBe("nofollow");
    expect(rel("outsider")).toBe("nofollow");
  });
});

describe("SharePreview", () => {
  it("renders a real /s/ href with rel=nofollow in server HTML", () => {
    const d = {
      codename: "xoxo", name: "xoxo", klass: "BASE", rank: 1, arch: null,
      op: { ...op("xoxo", false), slug: "xoxo", num: { yield: 1, lev: 1 }, snr: 1, vel: 1, dev: 1, scalev: 1, nc: false, platform: "x" },
    };
    const html = renderToString(<SharePreview d={d as never} population={{ count: 1, tag: "T" }} />);
    const anchors = [...new DOMParser().parseFromString(html, "text/html").querySelectorAll('a[href^="/s/"]')];
    expect(anchors.length).toBe(2);
    for (const a of anchors) {
      expect(a.getAttribute("href")).toBe("/s/xoxo#share-holocard");
      expect(a.getAttribute("rel")).toBe("nofollow");
    }
  });
});
