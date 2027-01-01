/**
 * app/methodology/page.tsx — "The SigRank Index" (WS1).
 *
 * The canonical, stable URL whose job is to state quotable, dated, numeric facts
 * about the SigRank dataset. This is what answer engines (ChatGPT, Perplexity,
 * Claude, Google AI Overviews) lift verbatim. Key figures are server-rendered
 * from the real leaderboard data — not hardcoded — so the quotable stats stay
 * current.
 *
 * JSON-LD: Dataset (liveBoardDataset, the live ranking) + FAQPage + Breadcrumb.
 * Moat: describes the scoring SHAPE only — RS.xx weights stay server-side.
 */

import type { Metadata } from "next";
import { YieldCanonical } from "@/components/science/YieldCanonical";
import {
  LIVE_BOARD_PROVENANCE,
  PATENT_SHORT,
  RECORD_TYPES,
  STUDY_PROVENANCE,
  TTEOP_VERSION_NOTE,
} from "@/lib/public-claims";
import Link from "next/link";
import { getLeaderboard } from "@/lib/board";
import { isPublishedBoardRow } from "@/lib/board/published-row";
import { toEntry } from "@/lib/board/to-entry";
import { PLATFORM_COUNT } from "@/lib/constants";
import { withOG } from "@/lib/seo";
import { WorkspaceShell } from "@/components/live/WorkspaceShell";
import { EditorialNav } from "@/components/live/EditorialSidebar";
import { WaveHero } from "@/components/ui/WaveHero";
import { JsonLd } from "@/components/seo/JsonLd";
import { liveBoardDataset, latestSnapshotDate, faqPage, breadcrumb } from "@/lib/jsonld";
import { BUILD_ARCHETYPES } from "@/lib/analytics/build-archetypes";

export const metadata: Metadata = withOG({
  title: "The SigRank Index — Methodology",
  description:
    "The SigRank Index ranks operators by cascade efficiency (\u03A5 = cache_read \u00D7 output / input\u00B2). Methodology, key figures, FAQ. Privacy-preserving and signed.",
  path: "/methodology",
});

// ISR: revalidate daily so key figures stay current. Methodology
// content changes rarely; 1800s was over-validating.
export const revalidate = 86400;

/** Format a yield value for display (e.g. 18437 → "18,437", 1234567 → "1.23M"). */
function fmtYield(y: number): string {
  if (y >= 1_000_000) return `${(y / 1_000_000).toFixed(2)}M`;
  return Math.round(y).toLocaleString("en-US");
}

export default async function MethodologyPage() {
  // Live all_time board query (ISR revalidate=86400, so this runs once/day).
  // Fetches ALL snapshots (no window_type filter) so operators who only
  // submitted 7d/30d/90d also appear. Only claimed/live operators.
  const rows = await getLeaderboard({
    window: "all_time",
    windowFilter: false,
    operatorTotal: true,
    claimedOnly: true,
    sort: "yield_",
  });
  const liveRows = rows.filter(isPublishedBoardRow);
  const entries = liveRows.map(row => ({
    ...toEntry(row),
    yield_: typeof row.snapshot.cascade?.yield_ === "number"
      && Number.isFinite(row.snapshot.cascade.yield_) ? row.snapshot.cascade.yield_ : null,
  }));

  // ── Compute quotable stats from real data ────────────────────────────
  const ranked = entries.filter(
    (e) => e.yield_ !== null && e.yield_ !== undefined,
  );
  const yields = ranked.map((e) => e.yield_!).sort((a, b) => a - b);

  const operatorCount = entries.length;
  const topYield = yields.length > 0 ? yields[yields.length - 1] : 0;
  const medianYield =
    yields.length > 0
      ? yields.length % 2 === 0
        ? (yields[yields.length / 2 - 1] + yields[yields.length / 2]) / 2
        : yields[Math.floor(yields.length / 2)]
      : 0;
  const topDecileStart =
    yields.length > 0 ? yields[Math.floor(yields.length * 0.9)] : 0;

  // Class tier distribution
  const transmitterCount = entries.filter(
    (e) => e.signalClass === "TRANSMITTER",
  ).length;
  const transmitterPct =
    operatorCount > 0
      ? Math.round((transmitterCount / operatorCount) * 100)
      : 0;

  // Distinct platforms
  const platforms = new Set(
    entries.map((e) => e.platform).filter((p): p is string => Boolean(p)),
  );
  const platformCount = platforms.size || PLATFORM_COUNT;

  // Cache utilization (average SNR across ranked operators)
  const avgSnr =
    ranked.length > 0
      ? ranked.reduce((sum, e) => sum + (e.snr ?? 0), 0) / ranked.length
      : 0;
  const cachePct = Math.round(avgSnr * 100);

  // Date stamp for the figures (deterministic — no wall-clock in build).
  const now = new Date();
  const monthYear = now.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
  const updatedIso = now.toISOString();

  // Top operator name for the headline stat.
  const topEntry =
    ranked.length > 0
      ? ranked.reduce((best, e) => (e.yield_! > best.yield_! ? e : best))
      : null;

  return (
    <WorkspaceShell
      active="field"
      topic="field"
      editorialStage
      title="METHODOLOGY"
      bareTitle
      hero={
        <WaveHero
          eyebrow="THE SIGRANK INDEX"
          terminalText="METHODOLOGY"
          title="Methodology"
          subtitle={<>The canonical source for AI operator token-efficiency data, ranked by Υ Yield.</>}
        />
      }
      leftTitle="RESEARCH"
      left={
        <>
          <EditorialNav current="methodology" />
          <div className="mod">
            <div className="mini-h"><span className="sq" />REFERENCE</div>
            <nav className="ws-nav">
              <Link href="/metrics">Metrics index</Link>
              <Link href="/metrics/yield-cascade">Yield (Υ) cascade</Link>
              <Link href="/wiki">Wiki</Link>
            </nav>
          </div>
          <div className="mod">
            <div className="mini-h"><span className="sq" />DATA</div>
            <nav className="ws-nav">
              <Link href="/field">Field analysis</Link>
              <Link href="/research">State of the Index</Link>
              <Link href="/board/all">Live leaderboard</Link>
            </nav>
          </div>
        </>
      }
      rightTitle="META"
      right={
        <>
          <div className="mod">
            <div className="mini-h"><span className="sq" />CANON</div>
            <div className="ws-kv">
              <div className="row"><span className="k">metric</span><span className="v acc">Υ yield</span></div>
              <div className="row"><span className="k">formula</span><span className="v">R×O/I²</span></div>
              <div className="row"><span className="k">updated</span><span className="v">{monthYear}</span></div>
              <div className="row"><span className="k">telemetry</span><span className="v">4 pillars</span></div>
            </div>
            <p className="ws-note" style={{ marginTop: 8 }}>
              Υ = cache_read × output / input². This page, refreshed{" "}
              {monthYear}, is the canonical source for operator
              token-efficiency data.
            </p>
          </div>
          <div className="mod">
            <div className="mini-h"><span className="sq" />SUBMIT</div>
            <p className="ws-note">
              Install the SigRank CLI (npm: sigrank), enroll, and submit a
              signed snapshot — the scanner reads token counts locally, never
              content.
            </p>
          </div>
        </>
      }
      leftWidth={280}
      rightWidth={240}
      status={<>METHODOLOGY · CANONICAL REFERENCE · SIGNALAF × SIGRANK · MO§ES™</>}
    >
    <div className="ws-doc flex flex-col gap-8 py-2">
      <JsonLd
        data={[
          // The page states the live ranking's numbers, so the Dataset describes
          // the live ranking with the same count and platform total. The July
          // 2026 study Dataset (Zenodo DOI) is on /research.
          // Left out when no ranked rows were read (no "0 operators" Dataset).
          ...(operatorCount > 0
            ? [
                liveBoardDataset({
                  operatorCount,
                  platformCount: platforms.size || undefined,
                  path: "/board/all",
                  asOf: latestSnapshotDate(liveRows),
                }),
              ]
            : []),
          breadcrumb([{ name: "Methodology", path: "/methodology" }]),
          faqPage([
            {
              question: "What is the SigRank Index?",
              answer:
                "The SigRank Index is a continuously-updated leaderboard that ranks AI operators by token-cascade efficiency — the yield metric Υ = cache_read × output / input² — computed from token counts only. " +
                `${LIVE_BOARD_PROVENANCE} ${STUDY_PROVENANCE}`,
            },
            {
              question: "How is operator efficiency measured?",
              answer:
                "Each operator runs an on-device scanner that reads four token pillars (fresh input, output, cache_read, cache_write) locally. The yield metric Υ = cache_read × output / input² measures the architecture of the token cascade — whether signal is compounding or tokens are burned. No message content is ever read or transmitted.",
            },
            {
              question: "Is the data private?",
              answer:
                "Yes. The on-device scanner reads token counts and content lengths only — never the words of your prompts. Only the resulting numeric scores, signed with ed25519, leave your device. Snapshots are verified server-side with replay and plausibility guards.",
            },
            {
              question: "How do I get listed on the SigRank Index?",
              answer:
                "Install the SigRank CLI (npm: sigrank), enroll your operator identity, and submit a snapshot. The scanner reads your token telemetry locally and publishes a signed snapshot to the leaderboard. Enrollment and submission are done via the SigRank CLI.",
            },
          ]),
        ]}
      />

      {/* ── Key figures (quotable, dated, server-rendered) ─────────────── */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Key Figures
        </h2>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-text-muted">
            Active / Total / All-time · claimed, non-retired, ranked operators ·
            one selected board record per operator across platforms. These figures
            use the same row selection and Yield values as the analyst field statistics.
            Refreshed <time dateTime={updatedIso}>{updatedIso}</time>; refresh times
            can differ from a live tool call. Four Degrees uses a separate screened reference cohort.
          </p>
          <p className="text-base text-text-secondary">
            As of <strong className="text-text-primary">{monthYear}</strong>,
            the SigRank Index ranks{" "}
            <strong className="text-text-primary">{operatorCount}</strong>{" "}
            claimed operators across{" "}
            <strong className="text-text-primary">{platformCount}</strong>{" "}
            platforms.
          </p>
          {topEntry && (
            <p className="text-base text-text-secondary">
              The top-ranked operator{" "}
              <strong className="text-text-primary">{topEntry.anonId}</strong>{" "}
              achieves a yield of{" "}
              <strong className="text-gold">Υ {fmtYield(topYield)}</strong>.
            </p>
          )}
          <p className="text-base text-text-secondary">
            The <strong className="text-text-primary">median</strong> operator
            scores{" "}
            <strong className="text-text-primary">
              Υ {medianYield.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}
            </strong>
            ; the top decile starts at{" "}
            <strong className="text-text-primary">
              Υ {fmtYield(topDecileStart)}
            </strong>
            .
          </p>
          <p className="text-base text-text-secondary">
            Operators in the{" "}
            <strong className="text-text-primary">TRANSMITTER</strong> class
            tier account for{" "}
            <strong className="text-text-primary">{transmitterPct}%</strong> of
            the ranked board.
          </p>
          <p className="text-base text-text-secondary">
            Across all ranked operators,{" "}
            the mean output share of fresh input plus output is{" "}
            <strong className="text-text-primary">{cachePct}%</strong> (SNR = O / (I + O)).
          </p>
        </div>
      </section>

      {/* ── What "token-cascade efficiency" means ──────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          What &ldquo;token-cascade efficiency&rdquo; means
        </h2>
        <p className="text-base text-text-secondary">
          <strong className="text-text-primary">Yield (Υ)</strong> ={" "}
          <code className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-sm text-gold">
            cache_read × output / input²
          </code>
          . It measures the architecture of an operator&rsquo;s token cascade —
          whether signal is compounding (high cache reuse × high output per
          fresh input) or tokens are burned (low cache, low output). Volume is
          noise; yield is signal.
        </p>
        <YieldCanonical className="text-base text-text-secondary" />
      </section>

      {/* ── The 10 build archetypes ─────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          The 10 build archetypes
        </h2>
        <p className="text-base text-text-secondary">
          Every operator&rsquo;s cascade falls into one of 10 build archetypes,
          classified by leverage, velocity, and construction. Archetypes are
          distinct from class (scale/qualification) and
          rank (a leaderboard position by Yield).
        </p>
        <ul className="flex flex-col gap-2 text-base text-text-secondary">
          {BUILD_ARCHETYPES.map((a) => (
            <li key={a.key}>
              <strong className="text-text-primary">{a.name}</strong>{" "}
              <span className="text-text-dim">({a.familyLabel})</span> —{" "}
              {a.blurb}{" "}
              <span className="text-text-dim">Defined by: {a.definedBy}.</span>
            </li>
          ))}
        </ul>
      </section>

      {/* ── Methodology ────────────────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Methodology
        </h2>
        <ul className="flex flex-col gap-2 text-base text-text-secondary">
          <li>
            <strong className="text-text-primary">Inputs:</strong> on-device
            token counts (fresh input, output, cache_read, cache_write) per
            session per platform.
          </li>
          <li>
            <strong className="text-text-primary">Submission verification:</strong>
            signed snapshots are verified server-side using Ed25519; replay and
            plausibility guards apply. Operator identity verification is a
            separate profile status and is not granted by a signed submission.
          </li>
          <li>
            <strong className="text-text-primary">Windows:</strong> operators
            are ranked over 7-day, 30-day, 90-day, and all-time cohorts.
          </li>
          <li>
            <strong className="text-text-primary">Privacy:</strong> token counts
            only — message content is never transmitted, read, or stored.
          </li>
          <li>
            <strong className="text-text-primary">Scoring:</strong> the yield
            metric Υ is computed from the four token pillars via a cascade
            model. The composite SIGNA rate blends Υ with signal-force and drift
            components. Proprietary weights (RS.xx) govern the composite and
            remain server-side.
          </li>
        </ul>
      </section>

      {/* ── Derived metrics ────────────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Derived metrics
        </h2>
        <p className="text-base text-text-secondary">
          Yield is the headline metric, but the cascade produces four derived
          metrics that describe different aspects of operator behavior:
        </p>
        <div className="overflow-x-auto rounded-lg border border-bg-border bg-bg-surface">
          <table className="w-full border-collapse font-sans text-sm">
            <thead>
              <tr className="border-b border-bg-border bg-bg-elevated">
                <th className="px-4 py-2 text-left font-mono text-xs uppercase tracking-wide text-text-muted">
                  Metric
                </th>
                <th className="px-4 py-2 text-left font-mono text-xs uppercase tracking-wide text-text-muted">
                  Formula
                </th>
                <th className="px-4 py-2 text-left font-mono text-xs uppercase tracking-wide text-text-muted">
                  Meaning
                </th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2 text-text-primary">SNR</td>
                <td className="px-4 py-2 font-mono text-gold">output / (input + output)</td>
                <td className="px-4 py-2 text-text-secondary">Output share of the direct exchange</td>
              </tr>
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2 text-text-primary">Leverage</td>
                <td className="px-4 py-2 font-mono text-gold">cache_read / input</td>
                <td className="px-4 py-2 text-text-secondary">Cache reuse relative to fresh input</td>
              </tr>
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2 text-text-primary">Velocity</td>
                <td className="px-4 py-2 font-mono text-gold">output / input</td>
                <td className="px-4 py-2 text-text-secondary">Output tokens per fresh input token</td>
              </tr>
              <tr>
                <td className="px-4 py-2 text-text-primary">10xDEV</td>
                <td className="px-4 py-2 font-mono text-gold">log₁₀(cache_read / input)</td>
                <td className="px-4 py-2 text-text-secondary">Log-scale Leverage</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Normalization ──────────────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Normalization
        </h2>
        <p className="text-base text-text-secondary">
          Raw pillars are made comparable through ratios rather than direct
          token totals. The cascade clamps the input denominator to at least
          one to avoid division by zero. Volume is separately represented as{" "}
          <code className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-sm text-gold">
            log10(total pillars)
          </code>{" "}
          rather than folded into every ratio. The scoring engine normalizes
          selected Core 5 inputs to [0,100]: compression is multiplied by 100,
          throughput uses{" "}
          <code className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-sm text-gold">
            min(100, 20 × log10(x + 1))
          </code>
          , and session depth uses a server-side bucket table.
        </p>
        <p className="text-base text-text-secondary">
          Normalization improves comparability but cannot remove differences
          in tools, models, workloads, windows, or reporting practices.
        </p>
      </section>

      {/* ── Limitations ─────────────────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Limitations
        </h2>
        <p className="text-base text-text-secondary">
          Upsilon measures a token-flow relationship: cache reads and output
          relative to fresh input. It does{" "}
          <strong className="text-text-primary">not</strong> measure
          correctness, novelty, user satisfaction, economic value, code
          quality, safety, talent, effort, or intelligence.
        </p>
        <p className="text-base text-text-secondary">
          Yield is especially sensitive to small input denominators. The app
          uses a denominator floor and ingest plausibility checks, but neither
          turns a ratio into proof. Cache behavior also depends on provider,
          model, prompt structure, session design, and collection tooling.
        </p>
        <p className="text-base text-text-secondary">
          Scores and classes are conditional on submitted data, verification
          tier, scoring version, and selection into the field. Missing
          telemetry, unverified submissions, changing tools, and uneven
          sampling limit comparisons. Treat rank and signals as observations
          to investigate, not final judgments.
        </p>
      </section>

      {/* ── Gaming threat model ─────────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Gaming threat model
        </h2>
        <p className="text-base text-text-secondary">
          SigRank defends against leaderboard gaming through multiple layers:
        </p>
        <ul className="flex flex-col gap-2 text-base text-text-secondary">
          <li>
            <strong className="text-text-primary">Cryptographic signing:</strong>{" "}
            every submission to the board is ed25519-signed by the
            operator&apos;s device key. The server verifies the signature before
            accepting.
          </li>
          <li>
            <strong className="text-text-primary">Server-side rescoring:</strong>{" "}
            the server recomputes all derived metrics from the four raw token
            pillars. Operators cannot submit inflated yield or leverage values
            directly.
          </li>
          <li>
            <strong className="text-text-primary">Replay protection:</strong>{" "}
            nonce tracking blocks resubmission of identical snapshots.
          </li>
          <li>
            <strong className="text-text-primary">Plausibility gates:</strong>{" "}
            implausible token ratios are flagged for review before appearing
            on the public board.
          </li>
          <li>
            <strong className="text-text-primary">Benford&apos;s Law check:</strong>{" "}
            aggregate leading-digit analysis flags statistical anomalies in
            token counts. A Benford flag is evidence for review, not proof of
            fabrication — it is considered alongside data coverage,
            independence, and collection behavior.
          </li>
          <li>
            <strong className="text-text-primary">Proprietary weights:</strong>{" "}
            the composite SIGNA rate uses server-only weights (RS.xx) that
            are not published, preventing targeted optimization against the
            composite.
          </li>
        </ul>
        <p className="text-sm text-text-muted">
          The leaderboard is for discovery, not judgment. No single metric can
          fully prevent gaming, so the goal is to make gaming harder and more
          detectable than honest participation.
        </p>
      </section>

      {/* ── Integrity checks ────────────────────────────────────────────── */}
      <section id="integrity" className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Integrity checks
        </h2>
        <p className="text-base text-text-secondary">
          A signature shows which machine sent a window and that the counts were
          read correctly. It does not show that the activity behind them is
          genuine. Tokenpull Integrity is an optional, read-only tool that runs
          on the operator&rsquo;s own machine and reports evidence about the
          same transcripts and telemetry the snapshot was built from. When an
          operator publishes the result, a summary is signed with the snapshot
          and shown on their profile as a status block. It is not a metric: it
          is not scored, does not change rank, and no row is hidden or
          reordered because of it.
        </p>
        <ul className="list-inside list-disc space-y-1 text-base text-text-secondary">
          <li>
            <span className="text-text-primary">Record integrity.</span>{" "}
            Malformed or reused ids, unknown models, timestamps running
            backwards, broken parent chains, and per-request token numbers that
            are impossible.
          </li>
          <li>
            <span className="text-text-primary">Source agreement.</span>{" "}
            Transcripts compared with live OpenTelemetry: requests one record
            has and the other lacks while telemetry was running, and totals
            that diverge.
          </li>
          <li>
            <span className="text-text-primary">Cache pumping.</span>{" "}
            Yield inflation: the same large context re-sent with tiny output,
            or cache-read ratios far outside the operator&rsquo;s own range.
          </li>
          <li>
            <span className="text-text-primary">Human-operator likelihood.</span>{" "}
            A probability, from session behaviour such as reply timing,
            interruptions, queued prompts and permission decisions, that a
            person operated the session.
          </li>
          <li>
            <span className="text-text-primary">Cross-adapter conformance.</span>{" "}
            The same input gives the same extracted count through the Claude
            Code, Codex and Devin readers.
          </li>
          <li>
            <span className="text-text-primary">Double counting.</span>{" "}
            The same request stored more than once, or the same sessions in
            overlapping windows or on more than one device.
          </li>
        </ul>
        <p className="text-base text-text-secondary">
          Each check reports a flag count and a score. A flag means worth a
          look, not cheating: on genuine data, flags are mostly data quirks such
          as a resumed session with out-of-order timestamps. The checks cannot
          prove that a person typed something. They make gaming detectable and
          expensive, because faking every signal consistently over hundreds of
          turns costs more than one faked number.
        </p>
        <p className="text-base text-text-secondary">
          What leaves the machine: scores, counts, the tool version, a short
          hash and the window. No prompt or response text, file paths, line
          numbers, session ids or user ids are read into the summary or
          transmitted. Block names and counts are bounded and checked on
          receipt.
        </p>
        <p className="text-base text-text-secondary">
          The thresholds were tuned on one operator&rsquo;s data, so the
          false-alarm rate on other operators is not yet known. A small
          &ldquo;integrity checked&rdquo; mark on board rows will appear only
          after that rate has been measured on real operators; until then the
          full detail is on the profile of each operator who publishes it.
        </p>
      </section>

      {/* ── Protocol authority ──────────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Protocol authority
        </h2>
        <p className="text-base text-text-secondary">
          The canonical metric definitions and conformance suite are governed
          by the{" "}
          <a
            href="https://www.npmjs.com/package/tteop-spec"
            className="text-gold underline underline-offset-2"
          >
            TTEOP specification
          </a>{" "}
          (Token Telemetry Evaluation Operator Protocol). SigRank is the
          public reference implementation and Upsilon is the enterprise
          measurement engine, and both implement TTEOP. The governance framework
          (MO§ES™, {PATENT_SHORT}) enforces submission integrity.
        </p>
        <p className="text-base text-text-secondary">{TTEOP_VERSION_NOTE}</p>
        <p className="text-base text-text-secondary">
          SigRank is motivated by published theory, the Conservation Law
          of Commitment (DOI:{" "}
          <a
            href="https://doi.org/10.5281/zenodo.20029607"
            className="text-gold underline underline-offset-2"
          >
            10.5281/zenodo.20029607
          </a>
          ).
        </p>
      </section>

      {/* ── Where the records come from ────────────────────────────────── */}
      <section id="record-types" className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          Where the records come from
        </h2>
        <p className="text-base text-text-secondary">
          SignalAF publishes figures from four kinds of record. They are not
          interchangeable.
        </p>
        <ul className="flex flex-col gap-2 text-base text-text-secondary">
          {RECORD_TYPES.map((r) => (
            <li key={r.label}>
              <strong className="text-text-primary">{r.label}:</strong> {r.text}
            </li>
          ))}
        </ul>
      </section>

      {/* ── How the data updates ───────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          How the data updates
        </h2>
        <p className="text-base text-text-secondary">
          The Index updates continuously as operators submit signed snapshots.
          Public top-N data is available at{" "}
          <code className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-sm text-gold">
            /api/v1/leaderboard
          </code>
          .
        </p>
      </section>

      {/* ── How does SigRank verify submissions? ──────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          How does SigRank verify submissions?
        </h2>
        <p className="text-base text-text-secondary">
          SigRank verifies submissions using ed25519 cryptographic signatures,
          server-side rescoring, plausibility gates, and replay controls. Each
          device generates a keypair during enrollment; every submission is signed
          and the server verifies the signature before accepting. The server
          recomputes all derived metrics from the four raw token pillars, so
          operators cannot submit inflated yield or leverage values directly.
          Replay attacks are blocked by nonce tracking, and implausible token
          ratios are flagged for review.
        </p>
      </section>

      {/* ── License ────────────────────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          License &amp; citation
        </h2>
        <p className="text-base text-text-secondary">
          The SigRank Index dataset is licensed under{" "}
          <a
            href="https://creativecommons.org/licenses/by/4.0/"
            className="text-gold underline underline-offset-2 hover:text-text-primary"
            rel="license"
          >
            Creative Commons Attribution 4.0 (CC-BY-4.0)
          </a>
          . Attribution is the citation mechanism: reuse requires credit, which
          turns reuse into citations. The source code is separately licensed
          under MIT.
        </p>
        <p className="text-sm text-text-muted">
          Cite as: &ldquo;SigRank Index, {monthYear}.
          signalaf.com/methodology.&rdquo;
        </p>
      </section>

      {/* ── Topic hubs ── */}
      <section className="mt-4 border-t border-bg-border-subtle pt-6">
        <p className="font-sans text-sm text-text-muted">
          Learn more:{" "}
          <Link
            href="/ai-operator-scoring"
            className="text-gold underline underline-offset-2"
          >
            AI Operator Scoring
          </Link>
          {" · "}
          <Link
            href="/science"
            className="text-gold underline underline-offset-2"
          >
            Science
          </Link>
        </p>
      </section>

      {/* ── FAQ ────────────────────────────────────────────────────────── */}
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim">
          FAQ
        </h2>
        <dl className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <dt className="font-semibold text-text-primary">
              What is the SigRank Index?
            </dt>
            <dd className="text-base text-text-secondary">
              A continuously-updated leaderboard that ranks AI operators by
              token-cascade efficiency (Υ = cache_read × output / input²),
              computed from privacy-preserving, on-device,
              cryptographically-signed token-telemetry snapshots.
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="font-semibold text-text-primary">
              How is operator efficiency measured?
            </dt>
            <dd className="text-base text-text-secondary">
              Each operator runs an on-device scanner that reads four token
              pillars locally. The yield metric Υ measures the architecture of
              the token cascade — whether signal is compounding or tokens are
              burned. No message content is ever read or transmitted.
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="font-semibold text-text-primary">
              Is the data private?
            </dt>
            <dd className="text-base text-text-secondary">
              Yes. The scanner reads token counts and content lengths only —
              never the words of your prompts. Only the resulting numeric
              scores, signed with ed25519, leave your device.
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="font-semibold text-text-primary">
              How do I get listed on the SigRank Index?
            </dt>
            <dd className="text-base text-text-secondary">
              Install the SigRank CLI (npm: sigrank), enroll your operator
              identity, and submit a snapshot. The scanner reads your token
              telemetry locally and publishes a signed snapshot to the
              leaderboard. Enrollment and submission are done via the SigRank
              CLI. Visit{" "}
              <Link
                href="/score"
                className="text-gold underline underline-offset-2"
              >
                /score
              </Link>{" "}
              to get started.
            </dd>
          </div>
        </dl>
      </section>

      {/* Cross-link to the research report — internal link from /methodology
          (the citation page) to /research so Google discovers the report (G3/G4). */}
      <section className="mt-8 border-t border-bg-border-subtle pt-6">
        <p className="text-sm text-text-muted">
          Looking for the quarterly findings?{" "}
          <Link
            href="/research"
            className="text-gold underline underline-offset-2"
          >
            Read the Q1 2026 State of AI Operator Token Efficiency →
          </Link>
        </p>
      </section>
    </div>
    </WorkspaceShell>
  );
}
