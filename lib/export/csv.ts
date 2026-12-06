/** CSV quoting plus spreadsheet formula protection for untrusted text cells. */
export function csvCell(value: string | number | boolean | null | undefined): string {
  let text = value == null ? "" : String(value);
  // Numeric values are data; text beginning with a formula marker after whitespace
  // is escaped with a literal apostrophe before CSV quoting.
  if (typeof value === "string" && /^[\s\uFEFF]*[=+@-]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
