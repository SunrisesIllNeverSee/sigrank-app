# Cloudflare infrastructure telemetry for SignalAF

Separate operational measurement from operator intelligence. The read-only collector uses native Workers invocation aggregates and MOSES zone HTTP aggregates for a completed UTC day. These datasets overlap; never add them together or treat them as operators, users, MCP tool calls, or contribution receipts. Workers without a returned row remain unobserved, not proven idle. Cloudflare can sample/revise native data.

Run dry first:
```sh
node scripts/ops/cloudflare-infra-snapshot.mjs --day=2026-12-01
```

Environment: CF_ANALYTICS_READ_TOKEN (new least-privilege Account Analytics Read + Zone Analytics Read scoped to the connected account and mos2es.com), CF_ANALYTICS_ACCOUNT_ID, CF_ANALYTICS_MOSES_ZONE_ID. Use existing POSTHOG_KEY project ingestion key only when explicitly publishing with --publish. No credentials in code, URLs, args or output. The host is fixed to Cloudflare's API and the existing US PostHog project ingestion host; no raw identifiers, payloads, paths or source networks. Capture identity is a service label, person processing disabled. Stable event UUIDs support retry deduplication; provider ingestion dedup must be verified before scheduling.

Event cloudflare_infra_daily, schema_version 1. One row per UTC day and source surface. Monitor sum(requests) within a single source_dataset, edge_5xx for zones, errors and status_counts for Workers, and coverage independently. Not a canonical SigRank metric. No raw security event grouping, AI calls, paid features or routing changes.

Activation gates: owner provisions scoped token in the existing secret manager; dry run reconciles with native dashboard; authorized test publication verified against PostHog; then add a daily scheduled job and Scout query using this independent dataset. Do not schedule until those gates pass. Native Cloudflare notifications remain the immediate alert channel. Legacy analytics Worker remains a separate surface.
