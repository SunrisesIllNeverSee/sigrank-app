import type { Metadata } from "next";
import Link from "next/link";
import { withOG } from "@/lib/seo";
import { ChatGptListingLink } from "@/components/plugin/ChatGptListingLink";
import { ClaudeListingLink } from "@/components/plugin/ClaudeListingLink";

export const metadata: Metadata = withOG({
  title: "SigRank | SignalAF Plugin",
  description: "Performative stats and benchmarks for AI users, not models. Explore and interpret the SignalAF AI Operator Leaderboard in ChatGPT, Codex and Claude.",
  path: "/plugin",
});

const ANALYST_MCP_URL = "https://analyst.signalaf.com/api/plugins/sigrank/mcp";

const ADMIN_TOOLS = [
  { name: "get_leaderboard", summary: "Reads the public board for 7d, 30d, 90d or all time.", access: "Read-only" },
  { name: "get_operator", summary: "Reads one public operator profile by codename.", access: "Read-only" },
  { name: "compare_operators", summary: "Compares two public operators over a common window.", access: "Read-only" },
  { name: "get_field_stats", summary: "Reads full-field token means, medians, extrema, distributions and sample sizes.", access: "Read-only" },
  { name: "get_platform_stats", summary: "Compares platform token distributions with sample sizes, overlap and period coverage.", access: "Read-only" },
  { name: "get_historical_board", summary: "Explores the frozen July 31, 2026 reference board with sorting, statistics and paginated rows.", access: "Read-only" },
  {
    name: "report_beta_bug",
    summary: "Emails a bug report to hello@signalaf.com, only when the user explicitly asks to send it.",
    access: "Sends email",
  },
] as const;

export default function PluginPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:py-16">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-gold">AI Operator Leaderboard</p>
      <h1 className="mt-3 font-mono text-3xl font-bold leading-tight text-text-primary sm:text-4xl">
        SigRank | SignalAF
      </h1>
      <p className="mt-4 font-sans text-lg text-text-secondary">
        Performative stats and benchmarks for AI users, not models.
      </p>

      <section className="mt-10 space-y-4 font-sans text-sm leading-relaxed text-text-secondary">
        <h2 className="font-mono text-xl font-bold text-text-primary">What the plugin does</h2>
        <p>
          Explore the live 7-day, 30-day, 90-day and all-time boards, read public operator profiles,
          compare operating structures, and understand field statistics. The plugin helps explain
          relationships among fresh input, generated output, context construction and reuse.
          Sort by the metric you want to explore, read full-field token statistics, or compare platform groups.
          The frozen July 2026 reference board is available through a separate historical tool.
          In Codex, an existing local SigRank identity can locate its public profile by codename.
          In Claude, look up any operator by its public codename.
        </p>
        <p>
          Tokenpull measures → SigRank evaluates → SignalAF publishes. The plugin interprets those
          results; it does not scan local logs, enroll an operator, or submit a measurement. Metrics
          describe observable AI operating structure, not intelligence, productivity or work quality.
          Archetypes describe operating patterns, not personality.
        </p>
      </section>

      <section className="mt-10 space-y-4 font-sans text-sm leading-relaxed text-text-secondary" aria-labelledby="plugin-install-heading">
        <h2 id="plugin-install-heading" className="font-mono text-xl font-bold text-text-primary">
          Use SigRank in your AI client
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <article className="min-w-0 rounded border border-border-base bg-surface p-5">
            <h3 className="font-mono text-lg font-semibold text-text-primary">ChatGPT &amp; Codex</h3>
            <p className="mt-3">
              Find SigRank | SignalAF Analyst in the ChatGPT Plugin Directory to explore the
              public leaderboard, operator profiles and field comparisons.
            </p>
            <ChatGptListingLink />
            <p className="mt-3 text-xs">
              This Analyst plugin also supports Codex. It reads public results; it does not
              submit your telemetry.
            </p>
          </article>

          <article className="min-w-0 rounded border border-border-base bg-surface p-5">
            <h3 className="font-mono text-lg font-semibold text-text-primary">Claude</h3>
            <p className="mt-3">
              Find SigRank | SignalAF Analyst in Claude&apos;s directory with the button below, or open{" "}
              <strong className="text-text-primary">Plugins</strong> in the sidebar
              (<strong className="text-text-primary">Customize</strong> on some accounts) and search for{" "}
              <strong className="text-text-primary">SignalAF</strong>, then add it. It works in Claude
              chat, Cowork and Claude Code when you use the same account.
            </p>
            <ClaudeListingLink />
            <h4 className="mt-5 font-mono text-sm font-semibold text-text-primary">Or set it up by hand</h4>
            <p className="mt-3">
              In Claude Code, add the plugin from its GitHub marketplace:
            </p>
            <pre className="mt-3 whitespace-pre-wrap break-all rounded border border-border-base bg-surface p-3 font-mono text-xs text-text-primary">
              {"/plugin marketplace add SunrisesIllNeverSee/signalaf-analyst-claude\n/plugin install signalaf-analyst@signalaf"}
            </pre>
            <p className="mt-3">
              For Claude chat and Cowork, open <strong className="text-text-primary">Plugins</strong>
              {" "}(or <strong className="text-text-primary">Customize → Connectors</strong>), choose{" "}
              <strong className="text-text-primary">Add custom connector</strong>, and enter this server URL:
            </p>
            <pre className="mt-3 whitespace-pre-wrap break-all rounded border border-border-base bg-surface p-3 font-mono text-xs text-text-primary">
              {ANALYST_MCP_URL}
            </pre>
            <p className="mt-3">
              Name it <strong className="text-text-primary">SignalAF Analyst</strong>, select{" "}
              <strong className="text-text-primary">No sign in</strong> if asked, and enable the connector
              for your chat. It uses the same public Analyst server as ChatGPT and Codex.
            </p>
            <a
              className="mt-3 inline-block text-gold underline underline-offset-4"
              href="https://github.com/SunrisesIllNeverSee/signalaf-analyst-claude"
            >
              View the Claude plugin on GitHub
            </a>
          </article>
        </div>
      </section>

      <section className="mt-10 space-y-4 font-sans text-sm leading-relaxed text-text-secondary">
        <h2 className="font-mono text-xl font-bold text-text-primary">Boards and data</h2>
        <p>
          The Total / All board ranks claimed operators. The broader By platform / All view and
          general field breakdown can include unclaimed public rows. An unclaimed row is not
          automatically a historical seed. The plugin names the selected window, view, population,
          available operating ratios and provenance so those scopes stay distinct.
        </p>
        <Link className="text-gold underline underline-offset-4" href="/board/30d">
          Open the 30-day board
        </Link>
      </section>

      <section className="mt-10 space-y-4 font-sans text-sm leading-relaxed text-text-secondary">
        <h2 className="font-mono text-xl font-bold text-text-primary">Get on the board</h2>
        <p>
          This connector reads public board records; it does not measure you. To appear on the board,
          create a connect code in{" "}
          <Link className="text-gold underline underline-offset-4" href="/settings">Settings</Link>,
          then run these SigRank CLI commands in order:
        </p>
        <pre className="whitespace-pre-wrap break-words rounded border border-border-base bg-surface p-3 font-mono text-xs text-text-primary">
          {"npx sigrank enroll\nnpx sigrank submit --dry-run\nnpx sigrank submit"}
        </pre>
        <p>
          Review the dry-run payload before publishing a signed submission. The CLI is separate
          from this plugin.
        </p>
      </section>

      <section id="it-admins" className="mt-10 scroll-mt-20 space-y-4 font-sans text-sm leading-relaxed text-text-secondary">
        <h2 className="font-mono text-xl font-bold text-text-primary">For IT admins</h2>
        <p>
          <strong className="text-text-primary">Authentication: none.</strong> The connector is public
          and needs no accounts, API keys, OAuth or SSO. Six tools are read-only;{" "}
          <span className="font-mono">report_beta_bug</span> sends one email to hello@signalaf.com,
          only when the user explicitly asks.
        </p>
        <p>
          <strong className="text-text-primary">Server URL</strong> (Streamable HTTP):
        </p>
        <pre className="overflow-x-auto rounded border border-border-base bg-surface p-3 font-mono text-xs text-text-primary">
          {ANALYST_MCP_URL}
        </pre>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-base font-mono text-text-primary">
                <th className="py-2 pr-4 font-semibold">Tool</th>
                <th className="py-2 pr-4 font-semibold">What it does</th>
                <th className="py-2 font-semibold">Access</th>
              </tr>
            </thead>
            <tbody>
              {ADMIN_TOOLS.map(tool => (
                <tr key={tool.name} className="border-b border-border-base align-top">
                  <td className="py-2 pr-4 font-mono text-text-primary">{tool.name}</td>
                  <td className="py-2 pr-4">{tool.summary}</td>
                  <td className="py-2">{tool.access}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          <strong className="text-text-primary">Data handling.</strong> The server receives only tool
          arguments: codenames, time windows, board views and filters, and, for a bug report, the
          report text and an optional reply email. It does not receive prompts, conversation content or
          account identity used to sign in to SignalAF. AI clients may also supply pseudonymous
          user and conversation identifiers. When enabled, Plugins Radar receives these identifiers
          with tool names, status, timing, response size and language to measure connector usage.
          Argument values and fingerprints, results, error text, IP addresses, raw user-agent strings
          and location fields are excluded from Radar events. Lookups are not stored in a SignalAF database. A short diagnostic log line
          (method, tool name, client name and user agent, but no arguments) is written only when a
          request stalls or times out, and our hosting provider keeps standard request logs under its
          own retention. Rate-limit counters keyed by IP address expire within about an hour. Bug
          reports are kept while the issue is open and for up to 90 days after it closes, as set out in
          the privacy policy.
        </p>
        <p>
          <strong className="text-text-primary">Network.</strong> The connector needs outbound HTTPS
          to <span className="font-mono">analyst.signalaf.com</span> only. Add it to your allowlist if
          your organization restricts domains.
        </p>
        <p>
          <strong className="text-text-primary">Disabling.</strong> Admins can turn the connector off
          for the whole organization in Claude&apos;s connector settings, like any other connector.
          The Claude plugin has its own control: hide it on the Plugins page in Organization settings.
        </p>
        <p>
          <strong className="text-text-primary">Contact.</strong>{" "}
          <a className="text-gold underline underline-offset-4" href="mailto:hello@signalaf.com">hello@signalaf.com</a>
          {" · "}
          <Link className="text-gold underline underline-offset-4" href="/privacy">Privacy policy</Link>
          {" · "}
          <Link className="text-gold underline underline-offset-4" href="/terms">Terms</Link>
        </p>
      </section>

      <section className="mt-10 space-y-4 font-sans text-sm leading-relaxed text-text-secondary">
        <h2 className="font-mono text-xl font-bold text-text-primary">Beta support</h2>
        <p>
          The beta troubleshooter can help draft a short reproducible bug report. It sends a report
          to SignalAF support only after you approve the displayed contents. Do not include
          passwords, private logs or conversation transcripts.
        </p>
        <div className="flex flex-wrap gap-5">
          <Link className="text-gold underline underline-offset-4" href="/contact">Report an issue</Link>
          <Link className="text-gold underline underline-offset-4" href="/privacy">Privacy policy</Link>
          <Link className="text-gold underline underline-offset-4" href="/terms">Terms</Link>
        </div>
      </section>
    </div>
  );
}
