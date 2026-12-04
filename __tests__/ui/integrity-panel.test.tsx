import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { IntegrityPanel } from "@/components/profile-v2/IntegrityPanel";
import { IntegrityMark } from "@/components/sigrank/IntegrityMark";
import {
  integrityCheckLabel,
  latestIntegrityPerWindow,
  parseIntegrityBlock,
} from "@/lib/integrity/model";

const raw = (window: string, extra: Record<string, unknown> = {}) => ({
  tool: "tokenpull-integrity",
  version: "0.1.0",
  hash: "0123456789abcdef",
  window,
  checks: {
    record_integrity: { flags: 3, score: 0.5, codes: { time_backwards: 3 } },
    brand_new_check: { flags: null, score: null, codes: {} },
  },
  flagCount: 3,
  ...extra,
});

const mk = (window: string, checks: Record<string, { flags: number | null; score: number | null }>) =>
  parseIntegrityBlock({
    tool: "tokenpull-integrity", version: "0.1.0", hash: "0123456789abcdef", window,
    checks: Object.fromEntries(Object.entries(checks).map(([k, v]) => [k, { ...v, codes: {} }])),
    flagCount: 0,
  })!;

describe("IntegrityPanel", () => {
  it("renders nothing with no block", () => {
    const { container } = render(<IntegrityPanel entries={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders a checks x windows matrix: tick, count, dash, generic names, sorted windows", () => {
    const entries = [
      { submittedAt: "2026-12-04T10:00:00.000Z", block: mk("all", { record_integrity: { flags: 0, score: 1 } }) },
      {
        submittedAt: "2026-12-04T18:30:00.000Z",
        block: mk("7d", {
          record_integrity: { flags: 5, score: 0.9825 },
          brand_new_check: { flags: null, score: null },
        }),
      },
    ];
    render(<IntegrityPanel entries={entries} />);
    const heads = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(heads).toEqual(["Check", "7d", "all"]);
    expect(screen.getByText("Record integrity")).toBeTruthy();
    expect(screen.getByText("Brand new check")).toBeTruthy();

    const flagged = screen.getByLabelText("Record integrity, 7 days: 5 flags, score 0.983");
    expect(flagged.textContent).toBe("5");
    expect(flagged.getAttribute("data-status")).toBe("flag");
    expect(flagged.getAttribute("title")).toBe("Record integrity, 7 days: 5 flags, score 0.983");

    const clean = screen.getByLabelText("Record integrity, all time: 0 flags, score 1");
    expect(clean.textContent).toBe("✓");
    expect(clean.getAttribute("data-status")).toBe("ok");

    const notRun = screen.getByLabelText("Brand new check, 7 days: not run");
    expect(notRun.textContent).toBe("—");
    // window lacking the check -> dash, not an error
    const missing = screen.getByLabelText("Brand new check, all time: not run");
    expect(missing.textContent).toBe("—");
  });

  it("uses amber for flags (never red) and shows legend and newest-run footer", () => {
    const entries = [
      { submittedAt: "2026-12-01T00:00:00.000Z", block: mk("7d", { record_integrity: { flags: 2, score: 0.5 } }) },
      { submittedAt: "2026-12-04T18:30:00.000Z", block: mk("30d", { record_integrity: { flags: 0, score: 1 } }) },
    ];
    const { container } = render(<IntegrityPanel entries={entries} />);
    expect(container.innerHTML).not.toMatch(/#f87171|pv2-down|red/i);
    expect(container.innerHTML).toContain("#FF9A3C");
    expect(screen.getByText("clean")).toBeTruthy();
    expect(screen.getByText("flags: worth a look")).toBeTruthy();
    expect(screen.getByText("not run")).toBeTruthy();
    expect(screen.getByTestId("integrity-footer").textContent).toBe(
      "v0.1.0 · 01234567 · 2026-12-04 18:30 UTC",
    );
  });
});

describe("model", () => {
  it("rejects malformed stored blocks and never throws", () => {
    expect(parseIntegrityBlock(null)).toBeNull();
    expect(parseIntegrityBlock({ ...raw("30d"), hash: "zz" })).toBeNull();
    expect(parseIntegrityBlock({ ...raw("30d"), window: "1y" })).toBeNull();
    expect(parseIntegrityBlock(raw("30d", { checks: { "Bad Name": { flags: 0, score: 0, codes: {} } } }))).toBeNull();
  });

  it("keeps the newest entry per window in window order", () => {
    const rows = [
      { submittedAt: "2026-12-04", block: parseIntegrityBlock(raw("all")) },
      { submittedAt: "2026-12-03", block: parseIntegrityBlock(raw("7d")) },
      { submittedAt: "2026-12-02", block: parseIntegrityBlock(raw("all")) },
      { submittedAt: "2026-12-01", block: null },
    ];
    const out = latestIntegrityPerWindow(rows);
    expect(out.map((e) => e.block.window)).toEqual(["7d", "all"]);
    expect(out[1].submittedAt).toBe("2026-12-04");
  });

  it("rejects reserved keys and builds prototype-less maps", () => {
    const evil = JSON.parse('{"__proto__":{"flags":0,"score":0,"codes":{}}}');
    expect(parseIntegrityBlock(raw("30d", { checks: evil }))).toBeNull();
    expect(parseIntegrityBlock(raw("30d", { checks: { constructor: { flags: 0, score: 0, codes: {} } } }))).toBeNull();
    const ok = parseIntegrityBlock(raw("30d"))!;
    expect(Object.getPrototypeOf(ok.checks)).toBeNull();
  });

  it("labels known names and falls back for unknown", () => {
    expect(integrityCheckLabel("human_likelihood")).toBe("Human-operator likelihood");
    expect(integrityCheckLabel("some_new_check")).toBe("Some new check");
  });
});

describe("IntegrityMark", () => {
  it("shows window text and nothing without one", () => {
    const { container, rerender } = render(<IntegrityMark window="7d" />);
    expect(container.textContent).toBe("checked · 7d");
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("integrity checked, 7d");
    expect(container.querySelector("[data-tone]")?.getAttribute("data-tone")).toBe("clean");
    rerender(<IntegrityMark window="30d" flags={3} />);
    const m = screen.getByRole("img");
    expect(m.getAttribute("data-tone")).toBe("neutral");
    expect(m.getAttribute("aria-label")).toBe("integrity checked, 30d, 3 flags to look at");
    expect(m.textContent).toBe("checked · 30d");
    rerender(<IntegrityMark window="30d" flags={0} />);
    expect(screen.getByRole("img").getAttribute("data-tone")).toBe("clean");
    rerender(<IntegrityMark window={null} />);
    expect(container.firstChild).toBeNull();
  });
});
