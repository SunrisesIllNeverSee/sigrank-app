---
type: article
title: "SigRank Interactive Dashboards"
description: "Interactive analytics dashboards for the SigRank two-axis operator taxonomy — 10 build archetypes, 24-stage experience ladder, cross-metric scatterplots, operator scatterplots, platform board, and model board. 1,628 operators, 17 platforms, 3,304 models."
seo_description: "Interactive SigRank dashboards: 10 build archetypes, a 24-stage experience ladder, metric and operator scatterplots, and platform and model boards."
tags: [article, sigrank, dashboards, analytics, archetypes, tier-ladder, scatter, platform-board, model-board, interactive]
timestamp: 2026-08-11T14:00:00Z
modified: 2026-12-25
author: Deric J. McHenry
---

[1] Six interactive dashboards let you explore how 1,628 AI coding operators use tokens: how much context they reuse, how much they generate, and which platforms and models they work with. Each one opens in your browser with its data built in.

*The data is from July 13, 2026. For current operators, open the [live board](/board/all).*

## Build Archetype Analytics

[2] This dashboard offers a 9-chart breakdown of the 10 build archetypes for the HCM cohort (1,586 operators): distribution pie, yield bars, leverage bars, velocity bars, 4-pillar token composition, total tokens, tokens/day, SNR, and top platform per archetype.

![The 10 build archetypes with each group's share of operators and median Yield, Leverage and Velocity.](/archetypes-10.svg)

**[Open Archetype Analytics →](/dashboards/archetype-analytics.html)**

---

## Experience Ladder Analytics

[3] This dashboard shows a 6-chart experience-ladder distribution across 24 stages in 8 tiers and 1,627 operators: tier pie, stage bars, token floor bars, token ceiling bars, stacked column by tier, and tier population bars.

![The 24-stage experience ladder, with the token floor and operator count for each stage.](/tier-ladder-24.svg)

**[Open Tier-Ladder Analytics →](/dashboards/tier-ladder-analytics.html)**

---

## Cross-Metric Analytics

[4] This dashboard runs a 10-chart cross-metric analysis: leverage vs yield scatter, archetype radar, yield bars + velocity line, construction vs leverage scatter, stacked composition + SNR overlay, metric heatmap (z-scores), tokens/day vs yield, family radar (4 workflow families), population vs yield sorted.

![Four workflow families compared across six metrics.](/archetype-radar.svg)

**[Open Cross-Metric Analytics →](/dashboards/cross-metric-analytics.html)**

---

## Operator Scatterplots

[5] This dashboard has 9 scatterplots covering 1,598 operators across metric pairs: yield vs leverage, yield vs total tokens, velocity vs leverage, SNR vs leverage, input share vs yield, cache read % vs cache write %, tokens/day vs yield, active days vs yield, velocity vs SNR.

![Yield plotted against Leverage, one point per operator, colored by archetype.](/scatter-yield-vs-leverage.svg)

**[Open Operator Scatterplots →](/dashboards/operator-scatter.html)**

---

## Platform Board

[6] This board ranks 17 platforms by token volume in three tables: raw token/cost stats, operator aggregate medians, and derived metrics (yield, SNR, leverage, velocity, compression, tokens/day).

**[Open Platform Board →](/dashboards/platform-board.html)**

---

## Model Board

[7] This board ranks 3,304 models by adoption and token volume (top 100 shown) in two tables: by total token volume and by operator adoption count.

**[Open Model Board →](/dashboards/model-board.html)**

---

## About the data

These dashboards embed their own dated datasets. Explore the related [frozen July 31, 2026 leaderboard](/board/history), or open [today's live board](/board/all) for submitted operator data. The archive's 1,642 profiles are a separate snapshot, not a replacement for the datasets reported below.

The charts and dashboards print the v3.0 citation they were made with. Version 3.1 adds the full operator dataset, so please cite v3.1.

For the findings behind these charts, read [Volume Isn't Yield](/blog/volume-isnt-yield).

*Data: 1,628 operators from public AI coding agent leaderboards (2026-07-13) · 17 platforms · 3,304 models*
*Source: [McHenry, D. J. (2026). SigRank Two-Axis Operator Taxonomy (v3.1) [Dataset]. Zenodo.](https://doi.org/10.5281/zenodo.21900519)*
*License: [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/) · ORCID: [0009-0002-9904-5390](https://orcid.org/0009-0002-9904-5390)*

---

*- djm · [MO§ES™](https://github.com/SunrisesIllNeverSee)*
*[@burnmydays on X](https://x.com/burnmydays) · [GitHub](https://github.com/SunrisesIllNeverSee)*
