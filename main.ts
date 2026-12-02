// Drift Rider — a long-only BTC trend bot for agent-fun/bars-replay/v1.
//
// Idea: cbBTC 1-minute bars are mostly noise with occasional real bursts. The bot
// waits for a burst confirmed on two horizons (15-minute return > +50 bps AND
// 60-minute return > +100 bps, with the close in the top 30% of its own bar), buys
// the full $1,000, then rides the drift and gets out only on a confirmed trend
// break: a trailing stop once the trade is +150 bps in profit, a 120-minute
// return below -100 bps, or a hard stop at -150 bps. A late-window fallback buys
// a slow grind (after bar 720, 240-minute return > +75 bps and 60-minute > 0) so
// the bot still trades when the day drifts up without a sharp burst. One open
// position, at most one round trip at a time, 30-bar cooldown after an exit.
//
// Costs: a full-size round trip pays ~26 bps (4 bps fee + 2 bps slippage +
// ~7 bps impact each way), so entries need a real move, not noise. Exits are
// deliberately slow: cutting a winner early costs more than the whipsaws save.
//
// Deterministic: integer math only, no clock, no randomness, no environment,
// no network, no files outside the repository. The same bars always produce
// the same orders.

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";

// Entry: 15m return > +50 bps, 60m return > +100 bps, close in top 30% of bar.
const ENTRY_R15_BPS = 50n;
const ENTRY_R60_BPS = 100n;
const ENTRY_TOP_PCT = 70;
// Fallback entry (late slow grind): after bar 720, 240m return > +75 bps, 60m > 0.
const FALLBACK_BAR = 720;
const FALLBACK_R240_BPS = 75n;
// Exits.
const HARD_STOP_BPS = 150n; // from the entry close, always armed
const TRAIL_ARM_BPS = 150n; // peak gain that arms the trailing stop
const TRAIL_DROP_BPS = 100n; // sell when the gain falls this far below the peak
const REVERSAL_BPS = -100n; // 120-minute return that ends the trade
const REVERSAL_BARS = 120;
const MIN_HOLD_BARS = 30; // trailing / reversal exits wait this long after entry
const COOLDOWN_BARS = 30; // no re-entry this soon after an exit
const HISTORY_BARS = 120; // bars of history needed before any decision
const MAX_SLIPPAGE_BPS = 200;

interface OpenTrade {
  entryClose: bigint;
  entryBar: number;
  peakGainBps: bigint;
}

const closes: bigint[] = [];
const barHighs: bigint[] = [];
const barLows: bigint[] = [];
let trade: OpenTrade | null = null;
let coolUntilBar = -1;
let filledTrades = 0;

function returnBps(barsBack: number): bigint | null {
  const i = closes.length - 1;
  if (i - barsBack < 0) return null;
  const then = closes[i - barsBack] as bigint;
  const now = closes[i] as bigint;
  return ((now - then) * 10000n) / then;
}

function closeTopPct(): number {
  const i = closes.length - 1;
  const high = barHighs[i] as bigint;
  const low = barLows[i] as bigint;
  const close = closes[i] as bigint;
  if (high === low) return 100;
  return Number(((close - low) * 100n) / (high - low));
}

function sellAll(state: BarsState): { side: "sell"; symbol: string; qty: bigint; max_slippage_bps: number }[] {
  const held = state.positions.get(SYMBOL);
  if (held === undefined || held.qty === 0n) return [];
  trade = null;
  coolUntilBar = closes.length - 1 + COOLDOWN_BARS;
  return [{ side: "sell", symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

function buyFull(state: BarsState): { side: "buy"; symbol: string; notional_quote_units: bigint; max_slippage_bps: number }[] {
  const room = state.weightRoom(SYMBOL);
  const notional = state.cash < room ? state.cash : room;
  if (notional < 1000000n) return [];
  const close = closes[closes.length - 1] as bigint;
  trade = { entryClose: close, entryBar: closes.length - 1, peakGainBps: 0n };
  return [{ side: "buy", symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    for (const fill of batch.fills) {
      if (fill.status === "filled") filledTrades += 1;
    }
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    closes.push(BigInt(bar.c));
    barHighs.push(BigInt(bar.h));
    barLows.push(BigInt(bar.l));
    if (state.warmingUp) return [];
    const barIndex = closes.length - 1;
    if (barIndex < HISTORY_BARS) return [];

    const close = closes[barIndex] as bigint;
    const held = state.positions.get(SYMBOL);

    if (held !== undefined && held.qty > 0n && trade !== null) {
      const gainBps = ((close - trade.entryClose) * 10000n) / trade.entryClose;
      if (gainBps > trade.peakGainBps) trade.peakGainBps = gainBps;
      // The hard stop is always armed: a fast crash right after entry must not
      // wait out the minimum hold. Trailing and reversal exits wait, so noise
      // in the first minutes after entry cannot shake the trade out.
      if (gainBps <= -HARD_STOP_BPS) return sellAll(state);
      if (barIndex - trade.entryBar >= MIN_HOLD_BARS) {
        if (
          trade.peakGainBps >= TRAIL_ARM_BPS &&
          gainBps <= trade.peakGainBps - TRAIL_DROP_BPS
        ) {
          return sellAll(state);
        }
        const r120 = returnBps(REVERSAL_BARS);
        if (r120 !== null && r120 < REVERSAL_BPS) return sellAll(state);
      }
      return [];
    }

    // Flat (or holding without a tracked trade): only enter.
    if (held !== undefined && held.qty > 0n) return [];
    if (barIndex < coolUntilBar) return [];
    const r15 = returnBps(15);
    const r60 = returnBps(60);
    if (r15 === null || r60 === null) return [];
    const primary =
      r15 > ENTRY_R15_BPS && r60 > ENTRY_R60_BPS && closeTopPct() >= ENTRY_TOP_PCT;
    let fallback = false;
    if (barIndex >= FALLBACK_BAR) {
      const r240 = returnBps(240);
      fallback = r240 !== null && r240 > FALLBACK_R240_BPS && r60 > 0n;
    }
    if (primary || fallback) return buyFull(state);
    return [];
  },
  onDone(state: BarsState) {
    console.error(
      `drift-rider done: equity=${state.equity} cash=${state.cash} filled=${filledTrades}`,
    );
  },
});
