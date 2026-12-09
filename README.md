# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/jearokx/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/jearokx/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it ranks 198 pre-token protocols from a sealed DefiLlama snapshot (all 40 watchlist protocols plus 158 early finds) by an implied token value learned from the snapshot itself. Each category's mcap/TVL median among protocols whose token already trades is winsorised at the snapshot's 90th percentile and shrunk toward the global median by sample count — (n × category + 3 × global) / (n + 3) — and a category with no launched peers borrows its business-similarity group's median instead of a blind global fallback, so no row on the board is priced off a raw global guess. The result is adjusted for 7-day TVL growth, for how long the protocol has run with no token, and for chain breadth, and every row shows the sample count behind its multiple as a confidence badge (high n≥5, medium 3–4, low <3). Protocols whose token already trades (416 of them) are set aside, never ranked, and wrapped or staked products of traded tokens are excluded from the early board. Every row also carries a conviction tier (Prime / Strong / Watch — rank earns the tier, weak evidence caps it) and a one-sentence thesis generated from its own numbers. Every row carries a concrete farm plan written from that protocol's own numbers — its TVL, 7-day growth, age in days, its actual chains and their gas costs, plus the one risk that actually matters for its kind of product (bridge, liquidation, slashing, vault-strategy or resolution risk) — with capital, gas cost and weekly time, and the static dashboard has a Top 10 overview, is sortable and filterable by category, chain and tier, and gives a per-protocol detail view with the exact model breakdown and the thesis behind its value plus a methodology section.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22.18 or later, standard library only, no network. This writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`. Open `out/dashboard/index.html` in a browser to use the radar; `#watch=1` starts filtered to the watchlist and `#detail=<slug>` opens one protocol directly.

---

<sub>Entered on [make.fun](https://make.fun/?ref=d5a50dzy&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
