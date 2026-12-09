"use client";

import { useState } from "react";
import { markdownEncodeCodename } from "@/lib/badge/svg";

/** Copyable Markdown README badge that links back to the profile. */
export function ReadmeBadgeSnippet({ codename, origin }: { codename: string; origin: string }) {
  const [copied, setCopied] = useState(false);
  const enc = markdownEncodeCodename(codename);
  const snippet = `[![SigRank](${origin}/badge/${enc}.svg)](${origin}/user/${enc})`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable: the text is selectable */
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-mono text-xs text-text-muted">README badge</span>
      <code className="max-w-full select-all overflow-x-auto rounded-md border border-bg-border px-2 py-1 font-mono text-xs text-text-secondary">
        {snippet}
      </code>
      <button
        type="button"
        onClick={copy}
        className="rounded-md border border-bg-border px-3 py-1.5 font-mono text-xs text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
