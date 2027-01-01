import {
  YIELD_FORMULA,
  YIELD_INSTRUMENT,
  YIELD_RATIOS,
  YIELD_SCOPE,
  YIELD_SQUARE,
  YIELD_SYMBOLS,
  YIELD_THEORY,
} from "@/lib/public-claims";

/**
 * The owner-approved statement of what Yield is and how it relates to
 * Commitment Theory, in full. Edit the wording in lib/public-claims.ts only.
 */
export function YieldCanonical({
  className = "font-sans text-sm leading-relaxed text-text-secondary",
}: {
  className?: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className={className}>{YIELD_INSTRUMENT}</p>
      <p className={className}>{YIELD_RATIOS}</p>
      <p className={className}>
        <strong className="text-text-primary">{YIELD_FORMULA}</strong>
      </p>
      <p className={className}>{YIELD_SYMBOLS}</p>
      <p className={className}>{YIELD_SQUARE}</p>
      <p className={className}>{YIELD_THEORY}</p>
      <p className={className}>{YIELD_SCOPE}</p>
    </div>
  );
}
