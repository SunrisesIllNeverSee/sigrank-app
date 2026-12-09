import type { Metadata } from "next";
import Link from "next/link";
import { withOG } from "@/lib/seo";

export const metadata: Metadata = {
  ...withOG({
    title: "SigRank SignalAF Sandbox — Synthetic Scoring Example",
    description:
      "A read-only synthetic scoring example for integration tests. Invented token counts, no authentication, no database access, nothing written to production.",
    path: "/sandbox",
  }),
  alternates: { canonical: "/sandbox" },
};

export default function SandboxPage() {
  return (
    <>
      <div className="mx-auto max-w-4xl px-4 py-12">
        <p className="font-mono text-xs uppercase tracking-[0.18em] text-gold">SignalAF developers</p>
        <h1 className="mt-3 font-mono text-3xl font-bold text-text-primary sm:text-4xl">Sandbox</h1>
        <p className="mt-4 max-w-3xl font-sans text-base leading-relaxed text-text-secondary">
          The sandbox is a fixed synthetic scoring example. It lets an agent or developer exercise a
          SignalAF endpoint without touching production data. The token counts are invented. They are
          not an operator, account, leaderboard entry or production submission.
        </p>

        <section className="mt-10">
          <h2 className="font-mono text-xl font-bold text-text-primary">Try it</h2>
          <pre className="mt-4 overflow-x-auto rounded-lg border border-bg-border bg-bg-surface p-5 font-mono text-sm text-text-secondary">
            curl -s https://signalaf.com/api/sandbox/reference
          </pre>
          <ul className="mt-4 list-disc space-y-2 pl-5 font-sans text-sm text-text-secondary">
            <li>
              <Link href="/api/sandbox/reference" className="text-gold hover:text-text-primary">
                GET /api/sandbox/reference
              </Link>
              : returns four invented pillar values and the metrics computed from them.
            </li>
            <li>The response sets <code>environment: &quot;synthetic&quot;</code> and <code>persisted: false</code>.</li>
            <li>No authentication, no database access, no writes.</li>
          </ul>
        </section>

        <section className="mt-10">
          <h2 className="font-mono text-xl font-bold text-text-primary">Limits</h2>
          <p className="mt-3 font-sans text-sm leading-relaxed text-text-secondary">
            There is no hosted write sandbox. To test against your own telemetry, run{" "}
            <code>npx sigrank</code> locally. Keep test writes off production. See{" "}
            <Link href="/developers" className="text-gold hover:text-text-primary">/developers</Link> and{" "}
            <Link href="/auth.md" className="text-gold hover:text-text-primary">/auth.md</Link>.
          </p>
        </section>
      </div>
    </>
  );
}
