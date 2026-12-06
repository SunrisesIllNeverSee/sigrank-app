import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FieldEvidence } from "@/components/compare/FieldEvidence";

// The #697 and 92.4% figures come from the July 13, 2026 study (1,628 operators),
// the field the linked posts analyse; the frozen July 31 board (1,642) gives #701 / 92.7%.
describe("FieldEvidence population", () => {
  it("names the 1,628-operator study field, not the 1,642 archive board", () => {
    const html = renderToStaticMarkup(<FieldEvidence tool="ccusage" />);
    expect(html).toContain("July 13, 2026 study field of 1,628 operators");
    expect(html).not.toContain("1,642");
  });
});
