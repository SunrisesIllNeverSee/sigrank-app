import { describe, expect, it } from "vitest";
import { csvCell } from "@/lib/export/csv";

describe("shared CSV cell formatting", () => {
  it.each(["=SUM(A1)", "+cmd", "-cmd", "@SUM(A1)", " \t=cmd", "\r\n=cmd", "\uFEFF=cmd"])("escapes spreadsheet text formulas: %s", text => {
    const expected = `'${text}`;
    expect(csvCell(text)).toBe(/[",\r\n]/.test(expected) ? `"${expected.replace(/"/g, '""')}"` : expected);
  });
  it("quotes delimiters and CRLF, preserves numeric negatives and null cells", () => {
    expect(csvCell('a,"b"\r\nc')).toBe('"a,""b""\r\nc"');
    expect(csvCell(-2)).toBe("-2");
    expect(csvCell(null)).toBe("");
    expect(csvCell("ordinary")).toBe("ordinary");
  });
});
