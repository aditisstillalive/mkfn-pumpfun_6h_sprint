// Pump.fun 6H paper sprint entry: a graduation rider with a pre-graduation harvest and a
// round-trip pacer. Run by the grader as `node /bot/main.ts`; the strategy lives in strategy.ts and
// the wire protocol in the vendored SDK shim (vendor/makefun-bot.ts, byte-identical to the kit's).
//
// The final is one unseen 6-hour window with maybe one or two organic graduations, so the settings
// below were chosen from a plateau that held on the dev window's four 6-hour slices (3 of 4 positive,
// the worst near -0.4 SOL), not from the best 24h total. See tools/sweep.ts.

import { runBot, type Fill } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS, type Params } from './strategy.ts';

const PARAMS: Params = {
  ...DEFAULT_PARAMS,
  // GATE: the first crossing of 30 SOL real reserve, 5..250 slots after launch, by 20+ wallets.
  entryRq: 30,
  minAge: 5,
  maxAge: 250,
  minBuyers: 20,
  // PYRAMID: 0.1 SOL first, one cap-sized clip per further 6 SOL of reserve, at most 2 SOL a coin.
  firstSol: 0.1,
  addStepSol: 6,
  maxCostSol: 2,
  // HARVEST: half the tokens at 70 SOL, where the late dumps hit; the rest rides to completion.
  harvestRq: 70,
  harvestShare: 0.5,
  // EXIT: 55% trail from the best reserve, 40% under entry, or 600 slots without a new high.
  trail: 0.55,
  stop: 0.4,
  staleSlots: 600,
};

const strategy = createStrategy(PARAMS);

/** Run summary for stderr (stdout carries replies only). */
const tally = { filled: 0, rejected: 0, failed: 0, closes: 0 };
const count = (fills: readonly Fill[]) => {
  for (const f of fills) {
    if (f.client_id.startsWith('_')) tally.closes++;
    else if (f.status === 'filled') tally.filled++;
    else if (f.status === 'rejected') tally.rejected++;
    else tally.failed++;
  }
};

await runBot({
  onBatch: (state, batch) => {
    count(batch.fills);
    return strategy.onBatch(state, batch);
  },
  onDone: (state, done) => {
    const start = BigInt(state.hello.capital.lamports);
    const net = BigInt(done.account.cash_lamports) - start;
    console.error(`graduation-rider: ${done.reason}, net ${net} lamports, fills ${tally.filled}, rejected ${tally.rejected}, failed ${tally.failed}, replay closes ${tally.closes}`);
  },
});
