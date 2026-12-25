import type { Metadata } from "next";
import Link from "next/link";
import { withOG } from "@/lib/seo";
import { EditorialWorkspaceFrame } from "@/components/live/EditorialWorkspaceFrame";

/**
 * app/privacy/page.tsx — standalone Privacy Policy page (owner 2026-07-16:
 * "lets make sure we have terms privacy etc that cover data").
 *
 * The /about page retains anchored copies (#privacy, #terms) for backwards-
 * compatible footer links, but these standalone pages are the canonical URLs
 * going forward — cleaner for SEO, direct linking, and legal compliance.
 */
export const metadata: Metadata = withOG({
  title: "Privacy Policy",
  description:
    "How SigRank collects, uses, and protects your data. From your sessions we take token counts only — never prompt content. The site also uses standard web analytics.",
  path: "/privacy",
});

export default function PrivacyPage() {
  return (
    <EditorialWorkspaceFrame
      topic="legal"
      title="PRIVACY POLICY"
      rightTitle="META"
      right={
        <>
          <div className="mod">
            <div className="mini-h"><span className="sq" />PRIVACY</div>
            <div className="ws-kv">
              <div className="row"><span className="k">updated</span><span className="v">2026-12-25</span></div>
              <div className="row"><span className="k">collected</span><span className="v acc">token counts</span></div>
              <div className="row"><span className="k">site</span><span className="v">web analytics</span></div>
              <div className="row"><span className="k">never</span><span className="v">prompts · code</span></div>
            </div>
            <p className="ws-note" style={{ marginTop: 8 }}>
              From your sessions: token counts only. The website itself uses PostHog and Google Analytics.
            </p>
          </div>
        </>
      }
      status={<>PRIVACY POLICY · SIGNALAF × SIGRANK · MO§ES™</>}
    >
    <div className="ws-doc mx-auto flex max-w-2xl flex-col gap-6 py-8">
      <header className="flex flex-col gap-1">
        <h1 className="font-mono text-2xl font-bold tracking-wide text-text-primary">
          Privacy Policy
        </h1>
        <p className="font-mono text-[11px] text-text-dim">
          Last updated 2026-12-25
        </p>
      </header>

      <div className="flex flex-col gap-4 font-sans text-sm leading-relaxed text-text-secondary">
        <p>
          SigRank measures four token counts: input, output, cache-read, and
          cache-write. The local measurement agent does not collect prompt
          content, code, or conversation text.
          SigRank (&ldquo;we&rdquo;, operated under MO§ES™ / Ello Cello LLC)
          is built privacy-first. This policy explains what we collect, what
          we never collect, and how your data is used.
        </p>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            What we collect
          </h2>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>
              <span className="text-text-primary">Token telemetry</span> —
              token counts, content lengths, and model identifiers measured by
              the local agent. These produce your numeric scores.
            </li>
            <li>
              <span className="text-text-primary">Account identity</span> —
              when you sign in with GitHub, X, LinkedIn, or an email magic link, we
              receive an identifier and email from that provider to create
              your account.
            </li>
            <li>
              <span className="text-text-primary">
                Profile details you choose to add
              </span>{" "}
              — display name, optional handle, bio, location, links, and an
              avatar image.
            </li>
            <li>
              <span className="text-text-primary">Support and beta reports</span>
              {" "}— when you contact us or explicitly send a plugin bug report,
              we receive the summary, reproduction steps, expected and actual
              behavior, surface, board window and optional plugin version, tool
              name and reply email you provide. The plugin
              does not attach your full chat, local logs, or token telemetry.
            </li>
          </ul>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            SigRank | SignalAF Analyst in ChatGPT, Codex and Claude
          </h2>
          <p>
            The Analyst plugin retrieves public leaderboard statistics and
            public operator profiles. These lookups do not require a SignalAF
            account. We receive the tool arguments needed for your request,
            such as an operator codename, board window or comparison scope.
            The plugin does not receive your full conversation or access your
            private local logs. Local measurement and telemetry submission use
            separate services covered by this policy.
          </p>
          <p>
            When enabled, Plugins Radar receives Analyst connector usage events:
            tool name, success or error category, response time and size, language,
            protocol and server version, and pseudonymous user and conversation
            identifiers supplied by your AI client. These help us measure usage
            and reliability. We exclude tool argument values and fingerprints,
            tool results, error text, IP addresses, raw user-agent strings and
            location fields from these events. Pseudonymous identifiers can link
            calls from the same client account; they are not an install count.
          </p>
          <p>
            Beta reports are optional. You can review, edit or decline a report
            before sending it. Approved reports are delivered through Resend
            to hello@signalaf.com so our support team can investigate the issue
            and reply if you provide an email address. Report contents are not
            published on the leaderboard.
          </p>
          <p>
            To limit spam, the reporting service uses the incoming request IP
            address in a rate-limit counter. The counter is held in Upstash
            Redis, in our Supabase database if Redis is unavailable, or in
            memory. Redis counters are set to expire about an hour after their
            last update; the Supabase counter function deletes rows older than
            two days. The IP address is not attached to the bug report.
            Our hosting and email providers also process the request and
            delivery information needed to operate their services.
          </p>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            What we never collect
          </h2>
          <p>
            The local measurement agent reads only token counts and lengths —
            never the words of your prompts or AI conversations. It does not
            send transcripts. If you choose to include text in a support
            message, that message is sent to our support inbox.
          </p>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            Public vs. private
          </h2>
          <p>
            <span className="text-text-primary">Public by default:</span> your
            codename, display name, handle, avatar, bio, location, links, and
            your scores and rank — the leaderboard is a public, self-promotion
            surface.
          </p>
          <p>
            <span className="text-text-primary">Profile visibility toggle:</span>{" "}
            you can set your profile to <strong>Private</strong> from your
            profile editor. When private, only your codename and computed
            metrics (rank, Υ Yield, class) are visible to other users. Your
            display name, handle, avatar, bio, location, and links are hidden.
            You still appear on the leaderboard.
          </p>
          <p>
            <span className="text-text-primary">Always private:</span> your
            sign-in email and any payment identifiers. These are not shown
            on your profile, the board, or the public API.
          </p>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            Codename changes
          </h2>
          <p>
            You can change your codename from your profile editor. Your
            codename is your public identity and URL key
            (<code className="rounded bg-bg-elevated px-1 py-0.5 font-mono text-[11px] text-text-primary">signalaf.com/user/&lt;codename&gt;</code>).
            Changing it updates your profile URL. Previous URLs will not
            redirect — bookmark the new one.
          </p>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            Service providers
          </h2>
          <p>
            We use the following service providers to run SigRank. Each
            receives only the data needed for the purpose listed.
          </p>
          <ul className="flex list-disc flex-col gap-1.5 pl-5">
            <li>
              <span className="text-text-primary">Supabase</span> — sign-in (including the email magic link), the database that holds your account, profile, token telemetry and scores, and avatar image storage. It also holds request counters used for rate limiting as a fallback to Upstash, and an MCP call log that includes a keyed hash of the caller&rsquo;s IP address (a pseudonymous identifier).
            </li>
            <li>
              <span className="text-text-primary">Vercel</span> — hosting. Vercel Web Analytics and Speed Insights receive page views and page-performance measurements, and a few click events on our Vercel integration pages.
            </li>
            <li>
              <span className="text-text-primary">PostHog</span> — product analytics. In your browser it receives page views with the full page URL (including any query string) and UTM campaign parameters, page-leave events, web vitals (turned on by a setting in our PostHog project), unhandled error reports, named interaction events (such as opening a board or sharing a profile), and the automatic click and interaction capture that posthog-js provides by default, which our code does not turn off. It stores an identifier in local storage and a cookie. Browser events go through our own <code className="rounded bg-bg-elevated px-1 py-0.5 font-mono text-[11px] text-text-primary">/ingest</code> path. When you are signed in, we identify your browser to PostHog by your codename, which links earlier events from that browser to your codename; signing out resets the browser identifier if it was identified. Session replay, if turned on in our PostHog project, uses the masking configured in our code: all input values are masked and text on every element is masked, and the token paste field carries PostHog&rsquo;s <code className="rounded bg-bg-elevated px-1 py-0.5 font-mono text-[11px] text-text-primary">ph-no-capture</code> class. Whether replay records anything depends on our project settings. Our servers also send PostHog events keyed to your codename (for example when a device enrolls, a snapshot is submitted or an account is deleted), automated-crawler visit events keyed to the crawler name, and pseudonymous Analyst connector usage events keyed to a hash of the connector session ID, sent without a person profile. When an AI assistant calls our main SigRank MCP server, we send the same kind of usage event, plus the model name the assistant or its app reports and what the assistant says the call is for, chosen from a fixed list. Both answers are optional.
            </li>
            <li>
              <span className="text-text-primary">Google Analytics</span> — web analytics through Google Analytics 4 (gtag.js), loaded on every page with a standard configuration. We set no consent mode and send no custom events. It receives page views and visit information as described in Google&rsquo;s documentation.
            </li>
            <li>
              <span className="text-text-primary">Plugins Radar</span> — Analyst connector usage analytics, when enabled, as described above.
            </li>
            <li>
              <span className="text-text-primary">Resend</span> — email delivery for the contact form (your name, email address and message), account-removal requests, plugin beta reports, and internal alerts about flagged or rejected submissions (codename, platform, board window and reason).
            </li>
            <li>
              <span className="text-text-primary">Upstash</span> — Redis counters for rate limiting, set to expire after the rate-limit window (about an hour for beta reports). They can be keyed to a request IP address.
            </li>
            <li>
              <span className="text-text-primary">Cloudflare Workers</span> — searches sent to our search endpoint are forwarded to our own search worker running on Cloudflare.
            </li>
            <li>
              <span className="text-text-primary">AgentMail</span> — when enabled, notification email for Contribution Exchange agents (submission receipts, verification results, proposal status). The inbox is keyed to a 16-character prefix of a hash of the agent key, not the key itself. This is a persistent pseudonymous identifier.
            </li>
            <li>
              <span className="text-text-primary">Stripe</span> — payments, only if you choose to support the build, plus the billing portal and subscription management. Stripe handles card data directly; we never see or store it.
            </li>
            <li>
              <span className="text-text-primary">GitHub, X, LinkedIn</span> — sign-in providers you may choose. We receive an identifier and email from the one you use to create your account.
            </li>
          </ul>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">Cookies</h2>
          <p>
            We use these cookies and browser storage:
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>
              <span className="text-text-primary">Authentication cookie</span>{" "}
              — keeps you signed in (set by Supabase; named <code className="rounded bg-bg-elevated px-1 py-0.5 font-mono text-[11px] text-text-primary">sb-…-auth-token</code>).
            </li>
            <li>
              <span className="text-text-primary">Vercel integration cookie</span>{" "}
              — <code className="rounded bg-bg-elevated px-1 py-0.5 font-mono text-[11px] text-text-primary">vercel_integration_id</code>,
              set only if you install the Vercel integration; stores the
              installation ID for one hour.
            </li>
            <li>
              <span className="text-text-primary">PostHog</span> — an
              analytics identifier stored in local storage and in a
              cookie (<code className="rounded bg-bg-elevated px-1 py-0.5 font-mono text-[11px] text-text-primary">ph_…_posthog</code>, the SDK default name), plus a local-storage flag noting that this browser was identified by codename.
            </li>
            <li>
              <span className="text-text-primary">Google Analytics</span> —
              analytics cookies set by gtag.js (such as <code className="rounded bg-bg-elevated px-1 py-0.5 font-mono text-[11px] text-text-primary">_ga</code>).
            </li>
          </ul>
          <p>
            We also keep your theme choice and some display preferences in local
            storage. Our code sets no advertising cookies. You can block or clear
            analytics cookies in your browser settings; the site works without them.
          </p>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            Data retention &amp; deletion
          </h2>
          <p>
            Your token telemetry snapshots are kept until you delete them
            or delete your account. They are the historical record that powers
            your rank trajectory and cascade analysis.
          </p>
          <p>
            Support and beta reports are delivered by email to our support
            mailbox and are handled there, outside the SigRank database. You
            can ask us to delete a report or your contact details by emailing
            hello@signalaf.com; a SignalAF account is not required. We have no
            automatic deletion schedule for these emails, so they are kept until
            you ask us to delete them.
          </p>
          <p>
            From{" "}
            <Link
              href="/settings"
              className="text-text-muted underline hover:text-text-secondary"
            >
              Settings
            </Link>{" "}
            you have two deletion options:
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>
              <span className="text-text-primary">Delete my data</span> — deletes
              your snapshots, scored metrics, rank history, reports, badges,
              audit records, devices, and enrollment codes. Your account,
              profile, and billing stay intact. This also pauses future data
              collection. It does not remove data already held by providers:
              events sent to PostHog or Google Analytics, short-lived Upstash
              rate-limit counters, or messages in an AgentMail inbox.
            </li>
            <li>
              <span className="text-text-primary">Delete my account</span> —
              runs Delete my data first, then
              renames your board row to a retired codename (the row is kept),
              clears your display name and claim contact, removes your sign-in
              (including your email) from our authentication system, and cancels any
              active subscription. Stripe keeps its customer record for tax and
              refund purposes, and events already sent to PostHog or kept in
              provider logs are not deleted by this action. This is permanent and
              cannot be undone.
            </li>
          </ul>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            Consent &amp; opt-out
          </h2>
          <p>
            Before a device can send token telemetry, you must agree to the
            current{" "}
            <Link
              href="/terms"
              className="text-text-muted underline hover:text-text-secondary"
            >
              Terms of Service
            </Link>{" "}
            and{" "}
            <Link
              href="/privacy"
              className="text-text-muted underline hover:text-text-secondary"
            >
              Privacy Policy
            </Link>
            . We record the timestamp and version you accepted for audit and
            compliance purposes.
          </p>
          <p>
            You can pause data collection at any time from{" "}
            <Link
              href="/settings"
              className="text-text-muted underline hover:text-text-secondary"
            >
              Settings
            </Link>
            . While paused, your agent submissions will be rejected and no new
            telemetry is stored. Existing snapshots remain until you delete them.
          </p>
          <p>
            You can also delete your historical telemetry and revoke all connected
            devices from Settings while keeping your account. Account deletion
            also retires your codename and removes your sign-in.
          </p>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">Your choices</h2>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>
              Edit or clear your profile fields anytime from{" "}
              <Link
                href="/me/edit"
                className="text-text-muted underline hover:text-text-secondary"
              >
                your profile editor
              </Link>
              .
            </li>
            <li>
              Toggle your profile visibility between Public and Private.
            </li>
            <li>
              Change your codename (updates your profile URL).
            </li>
            <li>
              Pause data collection or delete your historical telemetry from{" "}
              <Link
                href="/settings"
                className="text-text-muted underline hover:text-text-secondary"
              >
                Settings
              </Link>
              .
            </li>
            <li>
              Delete your account permanently from{" "}
              <Link
                href="/settings"
                className="text-text-muted underline hover:text-text-secondary"
              >
                Settings
              </Link>
              .
            </li>
          </ul>
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="font-semibold text-text-primary">
            Changes &amp; contact
          </h2>
          <p>
            We may update this policy; material changes will be reflected by
            the date above. Questions:{" "}
            <a
              href="mailto:hello@signalaf.com"
              className="text-text-muted underline hover:text-text-secondary"
            >
              hello@signalaf.com
            </a>
            .
          </p>
        </section>
      </div>

      <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-bg-border pt-4">
        <Link
          href="/terms"
          className="font-mono text-xs text-text-muted transition-colors hover:text-text-secondary"
        >
          Terms of Service →
        </Link>
        <Link
          href="/eula"
          className="font-mono text-xs text-text-muted transition-colors hover:text-text-secondary"
        >
          EULA →
        </Link>
        <Link
          href="/docs/integrations/vercel"
          className="font-mono text-xs text-text-muted transition-colors hover:text-text-secondary"
        >
          Vercel Integration Docs →
        </Link>
      </div>
    </div>
    </EditorialWorkspaceFrame>
  );
}
