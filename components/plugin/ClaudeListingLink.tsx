"use client";

import { track } from "@/lib/infra/posthog/events";

// Official Claude directory listing: "SigRank | SignalAF Analyst".
export const CLAUDE_LISTING_URL =
  "https://claude.ai/plugins/id/aa5132cc-af50-4630-b7a3-0891f2d42e2a%40anthropic-plugin-directory";

/** Button-style link to the Claude listing; fires claude_directory_click (no-ops when PostHog is off). */
export function ClaudeListingLink() {
  return (
    <a
      className="mt-4 inline-flex min-h-11 items-center justify-center rounded border border-gold px-4 py-2 text-center font-mono text-xs font-semibold text-gold hover:bg-gold/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
      href={CLAUDE_LISTING_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => track.claudeDirectoryClicked({ source: "plugin_page" })}
    >
      Open in Claude
    </a>
  );
}
