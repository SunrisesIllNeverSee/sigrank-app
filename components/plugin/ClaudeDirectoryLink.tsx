"use client";

import { track } from "@/lib/infra/posthog/events";

// Claude's directory of plugins and connectors. The plugin is listed there as
// "SigRank | SignalAF Analyst"; replace this with its own listing URL once confirmed.
export const CLAUDE_DIRECTORY_URL = "https://claude.ai/directory";

/** Button-style link to Claude's directory; fires claude_directory_click (no-ops when PostHog is off). */
export function ClaudeDirectoryLink() {
  return (
    <a
      className="mt-4 inline-flex min-h-11 items-center justify-center rounded border border-gold px-4 py-2 text-center font-mono text-xs font-semibold text-gold hover:bg-gold/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
      href={CLAUDE_DIRECTORY_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => track.claudeDirectoryClicked({ source: "plugin_page" })}
    >
      Open Claude&apos;s directory
    </a>
  );
}
