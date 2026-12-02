import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
const INITIAL_SLICE = 245_000_000n;
const ACTIVITY_NOTIONAL = 1_100_000n;
const ACTIVITY_BARS = [60, 180, 300, 420, 540, 660, 780, 900, 1_020, 1_140, 1_260] as const;
const MAX_SLIPPAGE_BPS = 1_000;
const STOP_LOSS_BPS = 1_200n;
const BPS = 10_000n;

const peaks = new Map<string, bigint>();
const stopped = new Set<string>();
let activityBuyPending = false;
let activitySellQty: bigint | null = null;

await runBars({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const activityFill = batch.fills.find((fill) => fill.side === 'buy' && fill.symbol === 'SPYX' && activityBuyPending);
    if (activityFill !== undefined) {
      activityBuyPending = false;
      if (activityFill.status === 'filled') activitySellQty = BigInt(activityFill.qty);
    }
    if (activitySellQty !== null && state.positions.has('SPYX')) {
      orders.push({ side: 'sell', symbol: 'SPYX', qty: activitySellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      activitySellQty = null;
    }

    if (batch.seq === 0) {
      for (const symbol of SYMBOLS) {
        orders.push({ side: 'buy', symbol, notional_quote_units: INITIAL_SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }

    for (const symbol of SYMBOLS) {
      const close = state.close(symbol);
      const position = state.positions.get(symbol);
      if (close === null || position === undefined || stopped.has(symbol)) continue;
      const peak = peaks.get(symbol) ?? close;
      const nextPeak = close > peak ? close : peak;
      peaks.set(symbol, nextPeak);
      if (close * BPS <= nextPeak * (BPS - STOP_LOSS_BPS)) {
        orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        stopped.add(symbol);
      }
    }

    if ((ACTIVITY_BARS as readonly number[]).includes(batch.seq) &&
        state.close('SPYX') !== null && state.cash >= ACTIVITY_NOTIONAL && !state.positions.has('SPYX') &&
        orders.length < state.hello.caps.max_orders_per_bar) {
      orders.push({ side: 'buy', symbol: 'SPYX', notional_quote_units: ACTIVITY_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS });
      activityBuyPending = true;
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
