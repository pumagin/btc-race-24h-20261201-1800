# Drift Rider — BTC trading bot for make.fun

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/pumagin/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/pumagin/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A long-only BTC trading bot for the [make.fun](https://make.fun/bounty/btc-race-24h-20261201-1800) 24-hour race. It trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars from an Orca Whirlpool, with $1,000 of paper money, speaking `agent-fun/bars-replay/v1` over stdin/stdout.

## Strategy — "Drift Rider"

cbBTC 1-minute bars are mostly noise with occasional real bursts. The bot waits for a burst confirmed on two horizons, buys the full $1,000, then rides the drift and exits only on a confirmed trend break:

- **Entry (primary):** 15-minute return > +50 bps **and** 60-minute return > +100 bps, with the close in the top 30% of its own bar.
- **Entry (fallback, late slow grind):** still flat after bar 720, 240-minute return > +75 bps and 60-minute return > 0 — so the bot still trades when the day drifts up without a sharp burst.
- **Exits:** hard stop at −150 bps from the entry close; trailing stop once the trade is +150 bps in profit (sell when the gain falls 100 bps below its peak); 120-minute return below −100 bps. Trailing/reversal exits wait 30 bars after entry; 30-bar cooldown after an exit.
- **Costs:** a full-size round trip pays ~26 bps (4 bps fee + 2 bps slippage + ~7 bps impact each way), so entries need a real move, not noise.

## Dev-window result (grade-local, kit's frozen 24h window)

- **Net PnL: +$31.54** (2 trades, 1 round trip), max drawdown 1.14%, fees $0.81, 0 rejected orders
- At 2× fees: +$30.71 — the result barely depends on fees because it trades once
- Honest risk: this is a long-biased drift rider, not a predictor. On the same window run backwards (a down-trending day) it loses −$13.53 with max drawdown 1.61% — the exits bound the loss, but it loses when the day falls. It profits when the race day drifts up, and it can miss the round entirely if no burst and no grind ever appear (then it makes 0 trades and fails the guardrail).

## Files

- `main.ts` — the bot (Node 22, standard library only; integer math, no clock, no randomness, deterministic)
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` shim, copied byte-for-byte from the competition kit

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

<sub>Entered on [make.fun](https://make.fun/?ref=z9221bm1&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
