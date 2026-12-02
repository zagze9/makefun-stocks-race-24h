import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
const INITIAL_SLICE = 245_000_000n;
const ACTIVITY_NOTIONAL = 1_250_000n;
const ACTIVITY_EVERY = 120;
const ACTIVITY_FIRST = 60;
const MAX_SLIPPAGE_BPS = 1_000;
const STOP_LOSS_BPS = 1_200n;
const BPS = 10_000n;

const peaks = new Map<string, bigint>();
const stopped = new Set<string>();
let pendingActivitySell: { qty: bigint; cycle: number } | null = null;

await runBars({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];

    for (const fill of batch.fills) {
      if (fill.client_id.startsWith('activity-buy-')) {
        const cycle = Number(fill.client_id.slice('activity-buy-'.length));
        if (fill.status === 'filled') pendingActivitySell = { qty: BigInt(fill.qty), cycle };
      }
    }
    if (pendingActivitySell !== null && state.positions.has('SPYX')) {
      orders.push({
        side: 'sell', symbol: 'SPYX', qty: pendingActivitySell.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `activity-sell-${pendingActivitySell.cycle}`,
      });
      pendingActivitySell = null;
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

    const cycle = batch.seq - ACTIVITY_FIRST;
    if (cycle >= 0 && cycle % ACTIVITY_EVERY === 0 && state.close('SPYX') !== null &&
        state.cash >= ACTIVITY_NOTIONAL && state.positions.has('SPYX') &&
        !orders.some((order) => order.side === 'sell' && order.symbol === 'SPYX') &&
        orders.length < state.hello.caps.max_orders_per_bar) {
      orders.push({
        side: 'buy', symbol: 'SPYX', notional_quote_units: ACTIVITY_NOTIONAL,
        max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `activity-buy-${batch.seq}`,
      });
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
