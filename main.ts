import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const CORE_SYMBOLS = ['NVDAX', 'QQQX', 'TSLAX'] as const;
const ACTIVITY_SYMBOL = 'SPYX';
const LOOKBACK = 120;
const REBALANCE_EVERY = 60;
const CORE_WEIGHT_BPS = 4_500;
const MAX_SLIPPAGE_BPS = 250;
const MICRO_NOTIONAL = 1_000_000n;
const ACTIVITY_EVERY = 120;
const ACTIVITY_END = 1_320;

type SymbolName = (typeof CORE_SYMBOLS)[number];
const history = new Map<string, (bigint | null)[]>();
let coreSymbol: SymbolName | null = null;
let buyCoreNext: SymbolName | null = null;
let activityBuyPending = false;
let activitySellQty: bigint | null = null;

function strongest(state: BarsState, seq: number): SymbolName | null {
  let best: { symbol: SymbolName; now: bigint; then: bigint } | null = null;
  for (const symbol of CORE_SYMBOLS) {
    const values = history.get(symbol);
    const now = values?.[seq];
    const then = values?.[seq - LOOKBACK];
    if (now === null || now === undefined || then === null || then === undefined || then <= 0n) continue;
    if (best === null || now * best.then > best.now * then) best = { symbol, now, then };
  }
  if (best === null || best.now <= best.then) return null;
  return best.symbol;
}

function buyCore(state: BarsState, symbol: SymbolName): OrderInput[] {
  const price = state.close(symbol);
  if (price === null || state.positions.has(symbol)) return [];
  const byWeight = (BigInt(CORE_WEIGHT_BPS) * state.equity) / BPS;
  const amount = state.cash < byWeight ? state.cash : byWeight;
  if (amount < BigInt(state.hello.fees.min_notional_quote_units)) return [];
  coreSymbol = symbol;
  return [{ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const values = history.get(symbol) ?? [];
      values.push(state.close(symbol));
      history.set(symbol, values);
    }

    const orders: OrderInput[] = [];
    if (activitySellQty !== null && state.positions.has(ACTIVITY_SYMBOL)) {
      orders.push({ side: 'sell', symbol: ACTIVITY_SYMBOL, qty: activitySellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      activitySellQty = null;
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled' && fill.side === 'buy' && fill.symbol === ACTIVITY_SYMBOL && activityBuyPending) {
        activitySellQty = BigInt(fill.qty);
        activityBuyPending = false;
      }
    }

    if (buyCoreNext !== null) {
      const pending = buyCoreNext;
      buyCoreNext = null;
      orders.push(...buyCore(state, pending));
    }

    const heldCore = CORE_SYMBOLS.find((symbol) => state.positions.has(symbol)) ?? null;
    if (heldCore !== null) coreSymbol = heldCore;
    if (batch.seq >= LOOKBACK && batch.seq % REBALANCE_EVERY === 0) {
      const target = strongest(state, batch.seq);
      if (heldCore !== null && target !== heldCore) {
        const held = state.positions.get(heldCore)!;
        orders.push({ side: 'sell', symbol: heldCore, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        coreSymbol = null;
        buyCoreNext = target;
      } else if (heldCore === null && target !== null) {
        orders.push(...buyCore(state, target));
      }
    }

    if (!activityBuyPending && activitySellQty === null && !state.positions.has(ACTIVITY_SYMBOL) &&
        batch.seq >= 2 && batch.seq < ACTIVITY_END && batch.seq % ACTIVITY_EVERY === 2 &&
        state.close(ACTIVITY_SYMBOL) !== null &&
        state.cash >= MICRO_NOTIONAL && orders.length < state.hello.caps.max_orders_per_bar) {
      orders.push({ side: 'buy', symbol: ACTIVITY_SYMBOL, notional_quote_units: MICRO_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS });
      activityBuyPending = true;
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
