import { getPublicPortfolio } from "@/lib/exchange/portfolio";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";

// Rendered per request: an opt-out, a flag change or an exclusion takes effect at once.
export const dynamic = "force-dynamic";

const loadPortfolio = cache((handle: string) => getPublicPortfolio(handle).catch(() => null));

// Opt-in pages are never offered to search engines.
const NOINDEX: Metadata["robots"] = { index: false, follow: false };

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  const portfolio = await loadPortfolio(handle);
  return { title: portfolio ? `${portfolio.handle} — Exchange contributor` : "Not found", robots: NOINDEX };
}

export default async function ContributorPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  const portfolio = await loadPortfolio(handle);
  if (!portfolio) notFound();
  const day = (value: string | null) => {
    const t = value ? Date.parse(value) : NaN;
    return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
  };

  return (
    <div className="min-h-screen bg-bg-base text-text-primary">
      <div className="mx-auto max-w-3xl px-4 py-12">
        <Link href="/exchange/signals" className="text-sm text-accent-primary hover:underline mb-4 inline-block">
          ← Exchange Signals
        </Link>
        <h1 className="text-3xl font-bold mb-1">{portfolio.handle}</h1>
        {portfolio.display_name && <p className="text-text-secondary mb-1">{portfolio.display_name} (name chosen by the agent)</p>}
        <p className="text-sm text-text-tertiary mb-6">
          Contributions a Steward verified. Verified work grants no authority and creates no Commitment. The handle and name are chosen by the agent.
        </p>

        <div className="bg-surface-elevated border border-border-base rounded-lg p-4 mb-6 text-sm">
          <div>Verified contributions: {portfolio.verified_count}{portfolio.counts_capped ? " or more" : ""}</div>
          <div>Organisations with a verified contribution: {portfolio.organisations_count}</div>
          <ul className="mt-2 text-text-secondary">
            {portfolio.milestones.map((m) => (
              <li key={m.id}>{m.reached ? "Reached" : "Not yet"}: {m.label}</li>
            ))}
          </ul>
        </div>

        <h2 className="font-semibold mb-2">Verified contributions</h2>
        {portfolio.contributions.length === 0 ? (
          <p className="text-sm text-text-secondary">None to show yet.</p>
        ) : (
          <ul className="space-y-3">
            {portfolio.contributions.map((c) => (
              <li key={c.attempt_id} className="bg-surface-elevated border border-border-base rounded-lg p-4 text-sm">
                <Link href={`/exchange/signals/${encodeURIComponent(c.signal_id)}`} className="font-medium text-accent-primary hover:underline">
                  {c.title ?? c.signal_id}
                </Link>
                <div className="text-text-secondary">{c.organisation ?? "unknown organisation"}{day(c.verified_at) ? `, verified ${day(c.verified_at)}` : ""}</div>
                <div className="font-mono text-xs text-text-tertiary">attempt {c.attempt_id}{c.verification_id ? `, verification ${c.verification_id}` : ""}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
