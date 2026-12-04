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

describe("IntegrityPanel", () => {
  it("renders nothing with no block", () => {
    const { container } = render(<IntegrityPanel entries={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders every check generically with label fallback, version, hash, window and last run", () => {
    const block = parseIntegrityBlock(raw("30d"))!;
    render(<IntegrityPanel entries={[{ submittedAt: "2026-12-04T18:30:00.000Z", block }]} />);
    expect(screen.getByText("Record integrity")).toBeTruthy();
    expect(screen.getByText("Brand new check")).toBeTruthy();
    expect(screen.getByText("not run")).toBeTruthy();
    expect(screen.getByText(/tokenpull-integrity 0\.1\.0 · 0123456789abcdef/)).toBeTruthy();
    expect(screen.getByText("30 days")).toBeTruthy();
    expect(screen.getByText(/2026-12-04 18:30 UTC/)).toBeTruthy();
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

  it("labels known names and falls back for unknown", () => {
    expect(integrityCheckLabel("human_likelihood")).toBe("Human-operator likelihood");
    expect(integrityCheckLabel("some_new_check")).toBe("Some new check");
  });
});

describe("IntegrityMark", () => {
  it("shows window text and nothing without one", () => {
    const { container, rerender } = render(<IntegrityMark window="7d" />);
    expect(container.textContent).toBe("integrity checked · 7 days");
    rerender(<IntegrityMark window={null} />);
    expect(container.firstChild).toBeNull();
  });
});
