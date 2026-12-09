// Graduation rider for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What it bets on: pump.fun coins that graduate organically do it in a burst. Within a few hundred
// slots of launch a crowd of distinct wallets drives the curve's real SOL reserve from 0 toward the
// ~85 SOL completion point, and the replay closes every holder at the top of the curve when the
// CompleteEvent lands. Coins that crawl to the same reserve over hours, and bundled launches that
// print it in their create slot, almost never finish. So the bot
//   1. TAPE     records per coin its create slot, the market's real SOL reserve after each trade and
//               the distinct wallets that bought, from batch events only (our own fills move the
//               marks, never a signal);
//   2. GATE     marks the age at which the reserve first reaches entryRq; a coin qualifies only if
//               that age is inside [minAge, maxAge] slots and minBuyers distinct wallets bought by then;
//   3. PYRAMID  buys a first clip on qualifying, then adds a clip each time the reserve climbs
//               another addStepSol above the last buy, up to maxCostSol and never above ceilingRq:
//               a stalled coin stays a small position, a runner toward completion gets size;
//   4. EXIT     sells the whole position on a trailing stop from the best reserve since entry, a stop
//               under the entry reserve, or staleness (no new high for staleSlots); completion is
//               left to the replay's own close at the final reserves;
//   5. PACER    tops up the minimum bar (a 0.01 SOL round trip on each of 20 coins) with 0.0105 SOL
//               probes on liquid curves when the rider trades too few coins, paced on block time.
// A pure function of the batches: no clock, no randomness, iteration over insertion-ordered maps.

import { LAMPORTS_PER_SOL, type Batch, type BotState, type OrderInput, type TradeEventRecord } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;
const sol = (x: number): bigint => BigInt(Math.round(x * 1e9));

export interface Params {
  /** Real SOL reserve (SOL) whose first crossing is the entry trigger. */
  entryRq: number;
  /** The crossing must come at least minAge and at most maxAge slots after the CreateEvent. */
  minAge: number;
  maxAge: number;
  /** Distinct buying wallets since launch, at the crossing. */
  minBuyers: number;
  /** First clip and each add (SOL), each still capped at 1% of the real reserve. */
  firstSol: number;
  addSol: number;
  /** Reserve climb (SOL) above the last buy that earns the next add. */
  addStepSol: number;
  /** Most SOL put into one coin, and no adds once the reserve is above ceilingRq (SOL). */
  maxCostSol: number;
  ceilingRq: number;
  /** Trailing stop: sell when the reserve falls this share below its best since entry. */
  trail: number;
  /** Hard stop: sell when the reserve falls this share below the entry reserve. */
  stop: number;
  /** Sell when the curve has made no new high for this many slots. */
  staleSlots: number;
  /**
   * Harvest: once the market reserve reaches harvestRq (SOL), sell harvestShare of the position's
   * tokens, once, and stop adding; the rest rides to completion or the exits. The last stretch
   * before completion is where the big holders dump (dev window: runs to ~80 SOL that ended at 0),
   * and the completion odds there no longer pay for the little upside left.
   */
  harvestRq: number;
  harvestShare: number;
  /** Buy slippage (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Minimum bar: coins wanted, and the block-time pace (seconds per coin) the pacer keeps. */
  barCoins: number;
  barPaceSec: number;
}

export const DEFAULT_PARAMS: Params = {
  entryRq: 30,
  minAge: 5,
  maxAge: 250,
  minBuyers: 20,
  firstSol: 0.1,
  addSol: 1,
  addStepSol: 6,
  maxCostSol: 2,
  ceilingRq: 75,
  trail: 0.55,
  stop: 0.4,
  staleSlots: 600,
  harvestRq: 70,
  harvestShare: 0.5,
  buySlipBps: 2000,
  barCoins: 24,
  barPaceSec: 600,
};

interface CoinTape {
  created: number | null;
  rq: bigint;
  buyers: Set<string>;
  /** Age (slots since create) at the first trade with rq >= entryRq; -1 until then. */
  crossAge: number;
  /** Distinct buyers at that crossing. */
  crossBuyers: number;
  complete: boolean;
}

interface Ride {
  entryRq: bigint;
  peakRq: bigint;
  peakSlot: number;
  lastBuyRq: bigint;
  /** lastBuyRq before the add in flight, restored if that add is rejected or fails; null when none. */
  rungBefore: bigint | null;
  cost: bigint;
  probe: boolean;
  /** The reserve has reached harvestRq since entry: adds stop for good. */
  pastHarvest: boolean;
  /** A harvest sell is in flight / has filled. */
  harvestPending: boolean;
  harvested: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const tapes = new Map<string, CoinTape>();
  const rides = new Map<string, Ride>();
  /** Coins already ridden: never entered again. */
  const done = new Set<string>();
  /** Coins already probed by the pacer: never probed again, but still free to qualify at the GATE. */
  const probed = new Set<string>();
  /** Coins whose position closed after a buy of at least 0.01 SOL: the minimum bar's count. */
  const barCoins = new Set<string>();
  const entryLamports = sol(p.entryRq);
  let firstTime = -1;
  let now = 0;

  const tape = (mint: string, created: number | null): CoinTape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created, rq: 0n, buyers: new Set(), crossAge: -1, crossBuyers: 0, complete: false };
      tapes.set(mint, t);
    }
    return t;
  };

  const ingest = (e: TradeEventRecord) => {
    const t = tape(e.mint, null);
    t.rq = BigInt(e.real_quote_reserves);
    if (e.is_buy && t.crossAge < 0) t.buyers.add(e.user);
    if (t.crossAge < 0 && t.rq >= entryLamports) {
      t.crossAge = t.created === null ? Number.MAX_SAFE_INTEGER : e.slot - t.created;
      t.crossBuyers = t.buyers.size;
      t.buyers.clear();
    }
  };

  // A single trade that jumps past ceilingRq never opens a ride: the pyramid could not add there.
  const qualifies = (t: CoinTape): boolean =>
    !t.complete &&
    t.crossAge >= p.minAge &&
    t.crossAge <= p.maxAge &&
    t.crossBuyers >= p.minBuyers &&
    t.rq >= entryLamports &&
    t.rq <= sol(p.ceilingRq);

  const onBatch = (state: BotState, batch: Batch): OrderInput[] => {
    const crossed: string[] = [];
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime < 0) firstTime = e.block_time;
        now = e.block_time;
      }
      if (e.event === 'CreateEvent') tape(e.mint, e.slot);
      else if (e.event === 'TradeEvent') {
        const before = tape(e.mint, null).crossAge;
        ingest(e);
        if (before < 0 && tapes.get(e.mint)!.crossAge >= 0) crossed.push(e.mint);
      } else tape(e.mint, null).complete = true;
    }
    for (const f of batch.fills) {
      const r = rides.get(f.mint);
      if (r === undefined) continue;
      if (f.side === 'buy' && r.rungBefore !== null) {
        // An add that never landed gives its rung back; a filled one keeps the new rung.
        if (f.status !== 'filled') r.lastBuyRq = r.rungBefore;
        r.rungBefore = null;
      }
      if (f.side === 'sell' && r.harvestPending) {
        if (f.status === 'filled') r.harvested = true;
        r.harvestPending = false;
      }
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') r.cost += BigInt(f.quote_lamports);
    }
    // A ride ends once it holds no tokens and nothing is in flight: sold, completed, written off, or
    // its first buy never filled. Only a full close is a round trip for the minimum bar (a partial
    // harvest sell is not), so the bar counts the coin here.
    const inFlight = new Set<string>();
    for (const o of state.pending.values()) inFlight.add(o.order.mint);
    for (const mint of [...rides.keys()]) {
      if (!state.positions.has(mint) && !inFlight.has(mint)) {
        const r = rides.get(mint)!;
        if (r.cost >= SOL / 100n) barCoins.add(mint);
        rides.delete(mint);
        (r.probe ? probed : done).add(mint);
      }
    }

    const caps = state.hello.caps;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = caps.max_open_positions - state.committedPositionCount();
    const orders: OrderInput[] = [];
    const room = () => orders.length < caps.max_orders_per_batch;

    // EXIT and PYRAMID on open rides.
    for (const [mint, r] of rides) {
      if (!room()) break;
      const t = tapes.get(mint);
      if (t === undefined || t.complete) continue;
      // The peak follows the tape even while an order is in flight; only the decisions wait for it.
      if (t.rq > r.peakRq) {
        r.peakRq = t.rq;
        r.peakSlot = batch.slot;
      }
      const held = state.positions.get(mint);
      if (inFlight.has(mint) || held === undefined) continue;
      const trailHit = Number(t.rq) < Number(r.peakRq) * (1 - p.trail);
      const stopHit = Number(t.rq) < Number(r.entryRq) * (1 - p.stop);
      const stale = batch.slot - r.peakSlot > p.staleSlots;
      if (r.probe || trailHit || stopHit || stale) {
        orders.push({ side: 'sell', mint, token_amount: held.token_amount, max_slippage_bps: 10_000 });
        free -= tx;
        continue;
      }
      if (t.rq >= sol(p.harvestRq)) r.pastHarvest = true;
      if (r.pastHarvest && !r.harvested && !r.harvestPending && p.harvestShare > 0) {
        // Marked harvested only once the sell fills; a rejected or failed harvest is sent again.
        const part = p.harvestShare >= 1 ? held.token_amount : (held.token_amount * BigInt(Math.round(p.harvestShare * 10_000))) / 10_000n;
        if (part > 0n) {
          orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
          r.harvestPending = true;
          free -= tx;
          continue;
        }
        r.harvested = true;
      }
      // No adds once the reserve has reached harvestRq, whether or not the harvest has filled.
      if (r.pastHarvest || r.cost >= sol(p.maxCostSol) || t.rq > sol(p.ceilingRq) || t.rq < r.lastBuyRq + sol(p.addStepSol)) continue;
      let amount = sol(p.addSol);
      const cap = state.maxBuyLamports(mint);
      if (amount > cap) amount = cap;
      if (amount > sol(p.maxCostSol) - r.cost) amount = sol(p.maxCostSol) - r.cost;
      if (amount < SOL / 100n || free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
      free -= amount + tx;
      r.rungBefore = r.lastBuyRq;
      r.lastBuyRq = t.rq;
    }

    // GATE: a first buy on coins that crossed entryRq on this batch and qualify.
    for (const mint of crossed) {
      if (!room() || slots <= 0) break;
      if (rides.has(mint) || done.has(mint) || inFlight.has(mint)) continue;
      const t = tapes.get(mint)!;
      if (!qualifies(t)) continue;
      let amount = sol(p.firstSol);
      const cap = state.maxBuyLamports(mint);
      if (amount > cap) amount = cap;
      if (amount < SOL / 100n || free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
      rides.set(mint, { entryRq: t.rq, peakRq: t.rq, peakSlot: batch.slot, lastBuyRq: t.rq, rungBefore: null, cost: 0n, probe: false, pastHarvest: false, harvestPending: false, harvested: false });
      free -= amount + tx;
      slots -= 1;
    }

    // PACER: probes when the bar's coin count lags its block-time pace. One slot stays free for the rider.
    const elapsed = firstTime < 0 ? 0 : now - firstTime;
    const want = Math.min(p.barCoins, Math.floor(elapsed / p.barPaceSec));
    let probing = 0;
    for (const r of rides.values()) if (r.probe) probing++;
    if (barCoins.size + probing < want && slots > 1 && room()) {
      const amount = (SOL * 105n) / 10_000n;
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent' || !e.is_buy) continue;
        if (rides.has(e.mint) || done.has(e.mint) || probed.has(e.mint) || inFlight.has(e.mint)) continue;
        const t = tapes.get(e.mint)!;
        // Only coins seen created 5+ slots ago, on curves whose cap is at least twice the probe. (A 5x
        // floor was tried in review: once probes stopped blacklisting coins from the GATE it was
        // neutral to slightly worse on dev and every 6h slice, so 2x stays.)
        if (t.complete || t.created === null || e.slot - t.created < 5) continue;
        if (state.maxBuyLamports(e.mint) < amount * 2n || free < amount + 2n * tx) continue;
        orders.push({ side: 'buy', mint: e.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
        rides.set(e.mint, { entryRq: t.rq, peakRq: t.rq, peakSlot: batch.slot, lastBuyRq: t.rq, rungBefore: null, cost: 0n, probe: true, pastHarvest: false, harvestPending: false, harvested: false });
        break;
      }
    }
    return orders;
  };

  return { onBatch };
}
