/**
 * app/gemini-cli-usage/page.tsx: "Gemini CLI usage" guide (search buildout, Dec 2026).
 *
 * Same structure as /claude-code-usage and /codex-usage (UsageGuide).
 * Every Gemini CLI line was checked on 2026-12-09 against the google-gemini/gemini-cli
 * docs (reference/commands, cli/token-caching, cli/session-management, cli/telemetry).
 * The SigRank mapping describes the sigrank-mcp Gemini adapter (adapters/index.mjs).
 * No quota numbers: they are not stated in the pages checked. Re-check on every edit
 * and update CHECKED.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { withOG } from "@/lib/seo";
import { UsageGuide, type UsageFaq, type UsageSection } from "@/components/usage/UsageGuide";

const PATH = "/gemini-cli-usage";
const TITLE = "Gemini CLI usage: check token usage and read the cache figure";
const DESCRIPTION =
  "How to check Gemini CLI token usage with /stats, when cached tokens show up, where session data is stored, and how SigRank measures it. Checked against Google's Gemini CLI docs.";
const CHECKED = "Checked against Google's Gemini CLI docs on December 9, 2026.";
const PUBLISHED = "2026-12-09"; // keep equal to the /gemini-cli-usage lastModified in lib/seo/sitemap-entries.ts

export const metadata: Metadata = withOG({
  title: TITLE,
  description: DESCRIPTION,
  path: PATH,
});

const A = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} className="text-gold underline underline-offset-2" rel="noopener">
    {children}
  </a>
);

const SECTIONS: UsageSection[] = [
  {
    id: "check",
    heading: "Check your usage in Gemini CLI",
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>
          <strong className="text-text-primary">
            <code>/stats</code>
          </strong>{" "}
          shows detailed statistics for the current session.
        </li>
        <li>
          <strong className="text-text-primary">
            <code>/stats session</code>
          </strong>{" "}
          is the default view: duration, tool calls and performance metrics.
        </li>
        <li>
          <strong className="text-text-primary">
            <code>/stats model</code>
          </strong>{" "}
          shows usage by model, including token counts and quota information.
        </li>
        <li>
          <strong className="text-text-primary">
            <code>/stats tools</code>
          </strong>{" "}
          breaks usage down by tool.
        </li>
        <li>
          These figures cover the current session. To compare sessions over time, read the saved
          session files (below).
        </li>
      </ul>
    ),
  },
  {
    id: "cache",
    heading: "Cached tokens",
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>
          Google says you can see your token usage and cached token savings with{" "}
          <code>/stats</code>. Cached tokens appear in the output when they are available.
        </li>
        <li>
          Token caching is available to API key users (a Gemini API key) and Vertex AI users. It is
          not available to users who sign in with OAuth: Google says the Code Assist API does not
          support cached content creation at this time.
        </li>
        <li>
          So an empty cache figure is not necessarily a problem. It depends on how you authenticate.
        </li>
      </ul>
    ),
  },
  {
    id: "data",
    heading: "Where Gemini CLI keeps session data",
    body: (
      <>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Sessions are stored in <code>~/.gemini/tmp/&lt;project_hash&gt;/chats/</code>, where the
            project hash identifies the project root. Each project has its own history.
          </li>
          <li>
            Google lists what a saved session holds: prompts and responses, tool inputs and outputs,
            token usage statistics, and reasoning summaries when available.
          </li>
          <li>
            Automatic cleanup is set under <code>general.sessionRetention</code> in{" "}
            <code>settings.json</code>. By default in current versions, it is on and keeps
            sessions for 30 days (<code>maxAge</code> defaults to <code>30d</code>).
          </li>
        </ul>
        <p>
          With that default, token history older than 30 days may already be gone from disk.
        </p>
      </>
    ),
  },
  {
    id: "telemetry",
    heading: "Telemetry, if you want a metric stream",
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>
          Gemini CLI can emit an OpenTelemetry metric called <code>gemini_cli.token.usage</code>.
          Its token types are input, output, thought, cache and tool.
        </li>
        <li>
          Telemetry is off by default. Turn it on with <code>enabled</code> under{" "}
          <code>telemetry</code> in <code>.gemini/settings.json</code>, or set{" "}
          <code>GEMINI_TELEMETRY_ENABLED</code> to true. When on, the target defaults to local, with
          the OTLP endpoint at <code>http://localhost:4317</code>.
        </li>
        <li>You do not need telemetry for <code>npx sigrank</code>.</li>
      </ul>
    ),
  },
  {
    id: "track",
    heading: "Track usage across sessions with SigRank",
    body: (
      <>
        <p>
          <code>npx sigrank</code> reads the Gemini CLI session files in{" "}
          <code>~/.gemini/tmp</code> on your machine and works out your token cascade there. It reads
          the token counts only:
        </p>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong className="text-text-primary">Input.</strong> Prompt tokens minus the cached
            tokens, so input is the fresh part.
          </li>
          <li>
            <strong className="text-text-primary">Cache read.</strong> The cached token count.
          </li>
          <li>
            <strong className="text-text-primary">Output.</strong> Output tokens plus thought
            (reasoning) tokens.
          </li>
          <li>
            <strong className="text-text-primary">Cache write.</strong> Gemini CLI logs do not expose
            it, so SigRank records it as zero and marks Gemini figures as estimated.
          </li>
        </ul>
        <p>
          Yield uses cache read, output and input, so it still works without cache write. If you
          sign in with OAuth, cache read will be near zero for the reason above, and your Yield will
          reflect that.
        </p>
      </>
    ),
  },
  {
    id: "yield",
    heading: "Usage tells you how much. Yield tells you how well.",
    body: (
      <>
        <p>
          SigRank scores the cascade with Yield: cache read × output ÷ input². Fresh input is
          squared, so re-sending context drags the score down fast and reusing it pushes the score
          up. Leverage (cache reuse per fresh input) and Velocity (output per fresh input) show the
          two halves.{" "}
          <Link href="/methodology" className="text-gold underline underline-offset-2">
            How Yield works
          </Link>
          {" · "}
          <Link href="/guides/how-to-improve-your-yield" className="text-gold underline underline-offset-2">
            How to improve your Yield
          </Link>
        </p>
        <p>
          Run <code>npx sigrank</code> to see yours, and <code>npx sigrank enroll</code> to join the
          board. <code>npx sigrank submit --dry-run</code> shows the exact payload first, and nothing
          is published until you run <code>npx sigrank submit</code>. Token counts only: prompts and
          responses are never read or sent, even though Gemini CLI session files contain them.
        </p>
        <p>
          <Link href="/claude-code-usage" className="text-gold underline underline-offset-2">
            Claude Code usage
          </Link>
          {" · "}
          <Link href="/codex-usage" className="text-gold underline underline-offset-2">
            Codex usage
          </Link>
          {" · "}
          <Link href="/alternatives/ccusage-alternatives" className="text-gold underline underline-offset-2">
            More token tracking tools
          </Link>
        </p>
      </>
    ),
  },
];

const FAQS: UsageFaq[] = [
  {
    question: "How do I check my Gemini CLI token usage?",
    answer:
      "Type /stats in a Gemini CLI session. /stats model shows token counts and quota information by model.",
  },
  {
    question: "Why don't I see cached tokens in /stats?",
    answer:
      "Cached tokens only show when they are available. Token caching works with a Gemini API key or Vertex AI, not with OAuth sign-in.",
  },
  {
    question: "Where does Gemini CLI store my sessions?",
    answer:
      "In ~/.gemini/tmp/<project_hash>/chats/. By default in current versions (general.sessionRetention), sessions are kept for 30 days.",
  },
  {
    question: "Can I get Gemini CLI token usage as metrics?",
    answer:
      "Yes. With telemetry enabled, Gemini CLI emits gemini_cli.token.usage with input, output, thought, cache and tool token types. Telemetry is off by default.",
  },
  {
    question: "How does SigRank measure Gemini CLI?",
    answer:
      "npx sigrank reads token counts from the session files on your machine: fresh input, cache read and output (with thought tokens counted as output). Cache write is not exposed, so Gemini figures are marked as estimated.",
  },
  {
    question: "Does SigRank read my prompts?",
    answer:
      "No. Token counts only. Prompts and responses are never read or sent, and nothing is published until you run npx sigrank submit.",
  },
];

export default function GeminiCliUsagePage() {
  return (
    <UsageGuide
      tool="gemini"
      path={PATH}
      crumb="Gemini CLI usage"
      title={TITLE}
      description={DESCRIPTION}
      h1={TITLE}
      lead={
        <p>
          Type <code>/stats</code> in a Gemini CLI session. <code>/stats model</code> shows token
          counts and quota information by model, and cached token savings appear when caching is
          available to you.
        </p>
      }
      checked={CHECKED}
      datePublished={PUBLISHED}
      dateModified={PUBLISHED}
      sections={SECTIONS}
      faqs={FAQS}
      sources={
        <>
          Sources:{" "}
          <A href="https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/commands.md">
            Gemini CLI commands
          </A>
          ,{" "}
          <A href="https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/token-caching.md">
            token caching
          </A>
          ,{" "}
          <A href="https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/session-management.md">
            session management
          </A>
          ,{" "}
          <A href="https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/telemetry.md">
            telemetry
          </A>
          .
        </>
      }
    />
  );
}
