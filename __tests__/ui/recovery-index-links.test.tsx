/**
 * signalaf.com SEO recovery (2026-12-01): internal links that
 * must be real <a href> in the SERVER-rendered HTML.
 *   - board window links + core-page links (LearnCompareLinks)
 *   - leaderboard row names → /user/<codename> (components/live/rows.tsx)
 * renderToStaticMarkup is the server render: what it prints is what a crawler
 * gets before any JavaScript runs.
 */
import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LearnCompareLinks } from "@/components/home/LearnCompareLinks";
import { BoardRow } from "@/components/live/rows";
import { BOARD_WINDOWS } from "@/lib/board/windows";
import { isSitemapMember } from "@/lib/seo/search-index-policy";
import type { LiveOperator } from "@/lib/board/live-types";
import type { TopSets } from "@/components/live/utils";

const hrefsOf = (html: string) =>
  [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("a")].map((a) => a.getAttribute("href"));

describe("LearnCompareLinks (server HTML)", () => {
  const html = renderToStaticMarkup(<LearnCompareLinks current="/board/all" />);
  const hrefs = hrefsOf(html);

  it("links every board window as a plain <a href>", () => {
    for (const w of BOARD_WINDOWS) {
      expect(html).toMatch(new RegExp(`<a [^>]*href="/board/${w.slug}"`));
    }
  });

  it("links the core pages that had no body link before", () => {
    for (const p of [
      "/claude-code-usage", "/codex-usage", "/gemini-cli-usage", "/board/7d", "/board/90d", "/sigrank",
      "/methodology", "/science", "/metrics", "/tools/yield-calculator",
    ]) {
      expect(hrefs).toContain(p);
    }
  });

  it("links only sitemap members (indexable, not googlebot-noindex, not a profile)", () => {
    expect(hrefs.length).toBeGreaterThan(15);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const h of hrefs) expect(isSitemapMember(h as string), h as string).toBe(true);
  });

  it("marks only the current page", () => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const cur = [...doc.querySelectorAll('a[aria-current="page"]')].map((a) => a.getAttribute("href"));
    expect(cur).toEqual(["/board/all"]);
    expect(renderToStaticMarkup(<LearnCompareLinks />)).not.toContain("aria-current");
  });

  it("keeps all 22 links in the closed board disclosure server HTML", () => {
    const compact = renderToStaticMarkup(<LearnCompareLinks current="/board/all" collapsed />);
    const doc = new DOMParser().parseFromString(compact, "text/html");
    const disclosure = doc.querySelector("details.ws-learn-disclosure");
    expect(disclosure?.hasAttribute("open")).toBe(false);
    expect(disclosure?.querySelector("summary")?.textContent).toBe("Explore SigRank");
    expect(hrefsOf(compact)).toEqual(hrefs);
    expect(hrefsOf(compact)).toHaveLength(22);
  });

  it("adds no nofollow and hides nothing", () => {
    expect(html).not.toMatch(/nofollow|sr-only|hidden|display:\s*none/);
  });
});

describe("the link block is rendered where it is needed", () => {
  const src = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8");
  it("on every board window, not only the homepage", () => {
    const board = src("app/board/[window]/board-window.tsx");
    expect(board).toMatch(/<LearnCompareLinks current=\{home \? "\/" : `\/board\/\$\{win\.slug\}`\} collapsed \/>/);
    expect(board).not.toMatch(/home && <LearnCompareLinks/);
  });
  it.each([
    ["app/field/page.tsx", "/field"],
    ["app/metrics/page.tsx", "/metrics"],
    ["app/blog/page.tsx", "/blog"],
    ["app/science/page.tsx", "/science"],
  ])("on the hub page %s", (file, path) => {
    expect(src(file)).toContain(`<LearnCompareLinks current="${path}" />`);
    // server component page: no "use client" at the top
    expect(src(file).trimStart().startsWith('"use client"')).toBe(false);
  });
});

const tt = Object.fromEntries(
  ["tot", "day", "yield", "snr", "vel", "lev", "dev", "ratio", "eff", "cost"].map((k) => [k, []]),
) as unknown as TopSets;
const op = (over: Partial<LiveOperator> = {}) =>
  ({
    name: "Example Op", codename: "example op", handle: "@example", pct: 57, cost: "—",
    num: {}, snr: 0.5, vel: 1, dev: 1, scalev: 8, ...over,
  }) as LiveOperator;
const row = (o: LiveOperator, onSelect = vi.fn(), onPeek?: (i: number) => void) => (
  <table>
    <tbody>
      <BoardRow o={o} i={3} r={10} viewMode="ops" colMode="metrics" tt={tt} rawRank={1} selected={false} onSelect={onSelect} onPeek={onPeek} />
    </tbody>
  </table>
);

describe("leaderboard row name (server HTML + click behaviour)", () => {
  it("is a real anchor to the encoded profile URL", () => {
    const html = renderToStaticMarkup(row(op()));
    const a = new DOMParser().parseFromString(html, "text/html").querySelector("a.nmtxt");
    expect(a?.getAttribute("href")).toBe("/user/example%20op");
    expect(a?.textContent).toBe("Example Op");
  });

  it("is nofollow unless the row is flagged index-eligible", () => {
    const rel = (o: LiveOperator) =>
      new DOMParser().parseFromString(renderToStaticMarkup(row(o)), "text/html").querySelector("a.nmtxt")?.getAttribute("rel") ?? null;
    expect(rel(op())).toBe("nofollow");
    expect(rel(op({ indexable: false }))).toBe("nofollow");
    expect(rel(op({ indexable: true }))).toBeNull();
  });

  it("a plain click still selects the row and does not navigate", () => {
    const onSelect = vi.fn();
    const { container } = render(row(op(), onSelect));
    const a = container.querySelector("a.nmtxt") as HTMLAnchorElement;
    const notCancelled = fireEvent.click(a);
    expect(notCancelled).toBe(false); // default navigation prevented
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  it("a plain click on any other cell of the row still selects it (handler ignores defaultPrevented)", () => {
    const onSelect = vi.fn();
    const { container } = render(row(op(), onSelect));
    const cell = container.querySelector("td.pin-rank") as Element;
    fireEvent.click(cell);
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  it("Alt+click still opens the quickview, not the profile", () => {
    const onSelect = vi.fn();
    const onPeek = vi.fn();
    const { container } = render(row(op(), onSelect, onPeek));
    const notCancelled = fireEvent.click(container.querySelector("a.nmtxt") as Element, { altKey: true });
    expect(notCancelled).toBe(false);
    expect(onPeek).toHaveBeenCalledWith(3);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Cmd/Ctrl/Shift click is left to the browser (open in new tab/window)", () => {
    const { container } = render(row(op()));
    const a = container.querySelector("a.nmtxt") as Element;
    for (const mod of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
      expect(fireEvent.click(a, mod)).toBe(true);
    }
  });

  it("adds no extra tab stop to the row", () => {
    const { container } = render(row(op()));
    expect(container.querySelector("a.nmtxt")?.getAttribute("tabindex")).toBe("-1");
  });
});

describe("unranked member profile links use the shared policy", () => {
  const member = (over = {}) => ({ identity_status: "public_profile" as const, metrics: null, ...over });
  it("are rel=nofollow while a member has no metric snapshot or the switch is off", async () => {
    const { urMemberProfileRel } = await import("@/lib/seo/indexing-policy");
    expect(urMemberProfileRel(member())).toBe("nofollow");
    expect(urMemberProfileRel(member({ identity_status: "not_publicly_listed" }))).toBe("nofollow");
    expect(urMemberProfileRel(member({ metrics: {} }))).toBe("nofollow"); // switch off
  });
  it("the workspace no longer hard-codes nofollow on the member link; /s/ share stays nofollow", () => {
    const ws = readFileSync(resolve(__dirname, "../../components/live/LiveBoardWorkspace.tsx"), "utf8");
    expect(ws).toContain("rel={urMemberProfileRel(member)}");
    expect(ws).not.toMatch(/<Link className="nmtxt" rel="nofollow"/);
    expect(ws).toMatch(/href=\{`\/s\/\$\{encodeURIComponent\(selOp\.slug\)\}`\} rel="nofollow"/);
  });
});
