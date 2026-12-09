import { REMOTE_TOOL_COUNT } from "@/lib/mcp/tools";

/** Shared by the /pricing page and its Markdown twin at /pricing.md. */
export const freeFeatures = [
  ["Public leaderboard", "/board/all", "Full operator rankings, all time windows"],
  ["Score calculator", "/score", "Paste token counts, get your Yield — no account"],
  ["REST API", "/developers", "Public reads, OpenAPI spec, rate-limited"],
  ["MCP server", "/mcp", `Streamable HTTP + CLI, ${REMOTE_TOOL_COUNT} remote tools, no auth required`],
  ["CLI tool", "/developers", "npx sigrank — local scanner and MCP server"],
  ["Field analysis", "/field", "Distribution of the July 2026 field: 1,498 operators after outliers are set aside"],
];

export const earlyTiers = [
  { range: "1–100", label: "Founding operators" },
  { range: "101–250", label: "Early operators" },
  { range: "251–500", label: "Build-stage operators" },
  { range: "501–750", label: "Build-stage operators" },
  { range: "751–1000", label: "Launch operators" },
];

export const PRICING_SUMMARY =
  "SignalAF is free during the build stage. The public leaderboard, REST API, MCP server, CLI, score calculator, and field analysis are available at no cost. Pricing may change as the platform matures. Operators who sign up during the build stage keep their access and receive tiered perks based on when they joined.";
