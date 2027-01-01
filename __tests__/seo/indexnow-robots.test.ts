import { describe, it, expect, vi } from "vitest";
import robots, { robotsWithSchemaMap } from "@/app/robots";
import { isGoogleOnlyNoindex } from "@/lib/seo/search-index-policy";
import {
  buildIntendedUrlSet,
  selectIndexNowUrls,
  submitIndexNow,
  createDailyBudget,
  isIndexNowEnabled,
  MAX_URLS_PER_RUN,
  INDEXNOW_KEY,
} from "@/lib/indexnow";

const ORIGIN = "https://signalaf.com";
const op = (codename: string, claimed: boolean, snap = true) => ({
  codename, claimed, status: "active", profile_visibility: "public", has_metric_snapshot: snap,
});
const intended = buildIntendedUrlSet(ORIGIN, ["all", "7d"], [op("alice", true), op("bob", false), op("carol", true, false)]);

describe("robots.txt", () => {
  const rules = robots().rules as { userAgent: string; crawlDelay?: number }[];
  it("has no Crawl-delay in any group", () => {
    for (const r of rules) expect(r.crawlDelay).toBeUndefined();
  });
  it("keeps every named AI-bot group and the * group", () => {
    const names = rules.map((r) => r.userAgent);
    for (const n of ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "ChatGPT-User", "Claude-User", "Perplexity-User", "GPTBot", "ClaudeBot", "CCBot", "Google-Extended", "Applebot-Extended", "Bytespider", "meta-externalagent", "*"]) {
      expect(names).toContain(n);
    }
    const star = rules.find((r) => r.userAgent === "*") as unknown as { disallow: string[] };
    expect(star.disallow).toEqual(["/api/", "/auth/", "/internal/"]);
  });
  it("lets the * group reach the three public MCP endpoints", () => {
    const star = rules.find((r) => r.userAgent === "*") as unknown as { allow: string[] };
    expect(star.allow).toEqual(expect.arrayContaining(["/api/mcp", "/api/docs/mcp", "/api/exchange/mcp"]));
  });
  it("explicitly declares content-use permissions in the default group", () => {
    const text = robotsWithSchemaMap(`${ORIGIN}/schemamap.xml`);
    const groups = text.split("\n\n");
    const defaultGroup = groups.find((group) => group.startsWith("User-Agent: *\n"));
    expect(defaultGroup).toContain("Content-Signal: search=yes, ai-input=yes, ai-train=yes\n");
    expect(text.match(/^Content-Signal:/gm)).toHaveLength(1);
    expect(text).toContain(`schemamap: ${ORIGIN}/schemamap.xml`);
    expect(text).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
  });
});

describe("IndexNow selection", () => {
  it("accepts intended static and board URLs", () => {
    const r = selectIndexNowUrls([`${ORIGIN}/`, `${ORIGIN}/board/all`], intended, ORIGIN);
    expect(r.urls).toHaveLength(2);
  });
  it("accepts a googlebot-noindex /vs page: IndexNow reaches Bing, not Google", () => {
    expect(isGoogleOnlyNoindex("/vs/vals-ai")).toBe(true);
    const r = selectIndexNowUrls([`${ORIGIN}/vs/vals-ai`], intended, ORIGIN);
    expect(r.urls).toEqual([`${ORIGIN}/vs/vals-ai`]);
  });
  it("accepts a claimed eligible profile (googlebot-noindex only) and rejects unclaimed ones", () => {
    const ok = selectIndexNowUrls([`${ORIGIN}/user/alice`], intended, ORIGIN);
    expect(ok.urls).toEqual([`${ORIGIN}/user/alice`]);
    const bad = selectIndexNowUrls([`${ORIGIN}/user/bob`, `${ORIGIN}/user/carol`], intended, ORIGIN);
    expect(bad.urls).toEqual([]);
    expect(bad.rejected.map((x) => x.reason)).toEqual(["not-intended", "not-intended"]);
  });
  it("rejects REDIRECT-class and unclassified routes", () => {
    const r = selectIndexNowUrls([`${ORIGIN}/ai-coding-analytics`, `${ORIGIN}/not-a-route`], intended, ORIGIN);
    expect(r.urls).toEqual([]);
  });
  it("filters noindex pages, unclaimed/no-snapshot profiles and other hosts", () => {
    const r = selectIndexNowUrls(
      [`${ORIGIN}/user/bob`, `${ORIGIN}/user/carol`, `${ORIGIN}/settings`, `${ORIGIN}/search?q=x`, "https://evil.example/methodology", "http://signalaf.com/methodology", "not a url"],
      intended, ORIGIN);
    expect(r.urls).toEqual([]);
    expect(r.rejected.map((x) => x.reason)).toEqual(["not-intended", "not-intended", "not-intended", "not-intended", "other-host", "other-host", "invalid-url"]);
  });
  it("dedupes after normalisation (slash, fragment)", () => {
    const r = selectIndexNowUrls([`${ORIGIN}/methodology`, `${ORIGIN}/methodology/`, `${ORIGIN}/methodology#x`], intended, ORIGIN);
    expect(r.urls).toEqual([`${ORIGIN}/methodology`]);
    expect(r.deduped).toBe(2);
  });
  it("respects the per-run cap", () => {
    // Synthetic intended set: the cap must hold regardless of which pages are intended.
    const candidates = Array.from({ length: 500 }, (_, i) => `${ORIGIN}/page-${i}`);
    const big = new Set(candidates);
    const r = selectIndexNowUrls(candidates, big, ORIGIN);
    expect(r.urls).toHaveLength(MAX_URLS_PER_RUN);
    expect(r.overRunCap).toBe(300);
  });
});

describe("IndexNow submission", () => {
  const urls = [`${ORIGIN}/methodology`, `${ORIGIN}/science`];
  it("is off by default: only the exact string 'true' enables it", () => {
    expect(isIndexNowEnabled({})).toBe(false);
    expect(isIndexNowEnabled({ INDEXNOW_ENABLED: "1" })).toBe(false);
    expect(isIndexNowEnabled({ INDEXNOW_ENABLED: "true" })).toBe(true);
  });
  it("dry-run makes no network call", async () => {
    const f = vi.fn();
    const r = await submitIndexNow(urls, { origin: ORIGIN, intended, enabled: false, fetchImpl: f as unknown as typeof fetch });
    expect(f).not.toHaveBeenCalled();
    expect(r.mode).toBe("dry-run");
    expect(r.networkCall).toBe(false);
    expect(r.urls).toHaveLength(2);
  });
  it("sends one batch with the served key when enabled, and enforces the daily budget", async () => {
    const f = vi.fn(async () => new Response("", { status: 200 }));
    const budget = createDailyBudget(3);
    const r1 = await submitIndexNow(urls, { origin: ORIGIN, intended, enabled: true, fetchImpl: f as unknown as typeof fetch, budget });
    expect(f).toHaveBeenCalledTimes(1);
    const body = JSON.parse((f.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.key).toBe(INDEXNOW_KEY);
    expect(body.host).toBe("signalaf.com");
    expect(body.urlList).toEqual(urls);
    expect(r1.mode).toBe("submitted");
    const r2 = await submitIndexNow(urls, { origin: ORIGIN, intended, enabled: true, fetchImpl: f as unknown as typeof fetch, budget });
    expect(r2.urls).toHaveLength(1);
    expect(r2.overDayCap).toBe(1);
    const r3 = await submitIndexNow(urls, { origin: ORIGIN, intended, enabled: true, fetchImpl: f as unknown as typeof fetch, budget });
    expect(r3.networkCall).toBe(false);
  });
});
