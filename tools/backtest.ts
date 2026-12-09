// Research backtest (never run by the entry): replays strategy.ts on the kit's dev window and on its
// four 6-hour slices with the kit's local engine port (baselines/pilot/momentum/tools/sim.ts), so a
// parameter set is judged on windows shaped like the final one, not on the 24h total alone.
//
//   node tools/backtest.ts <kit dir> ['{"trail":0.2}'] [--trips]
//
// A slice keeps the coins created inside it, as the house collector does for a live window.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { windows } from './windows.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips]');
  process.exit(2);
}
const sim = await import(`${kit}/baselines/pilot/momentum/tools/sim.ts`);
const overrides: Partial<Params> = process.argv[3]?.startsWith('{') ? JSON.parse(process.argv[3]) : {};
const params: Params = { ...DEFAULT_PARAMS, ...overrides };

const ds = sim.loadDataset(kit);
const hello = sim.makeHello(sim.phaseSeed('u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e', 'dev', ds.sha256));
const f = (x: bigint) => (Number(x) / 1e9).toFixed(4);
let worst = Infinity;
for (const w of windows(ds)) {
  const r = sim.simulate(w.ds, hello, createStrategy(params));
  const bar = r.trips.filter((t: any) => t.pnl !== undefined).length;
  const top = [...r.perMint.values()].map((v: bigint) => Number(v)).sort((a, b) => b - a);
  const top3 = top.slice(0, 3).reduce((a, b) => a + b, 0) / 1e9;
  if (w.name !== 'full24h') worst = Math.min(worst, Number(r.netPnl) / 1e9);
  console.log(
    `${w.name.padEnd(8)} net ${f(r.netPnl).padStart(9)}  ex-top3 ${(Number(r.netPnl) / 1e9 - top3).toFixed(4).padStart(8)}  fills ${String(r.fills).padStart(4)}  coins ${String(r.mints).padStart(3)}  trips ${String(bar).padStart(3)}  wins ${r.trips.filter((t: any) => t.pnl > 0n).length}  dd ${r.maxDrawdown.toFixed(3)}  rej ${JSON.stringify(r.rejectReasons)}`,
  );
  const tripsFor = process.argv.find((a) => a.startsWith('--trips'));
  if (tripsFor !== undefined && w.name === (tripsFor.split('=')[1] ?? 'full24h')) {
    for (const t of r.trips) console.log('  ', t.mint, t.open, t.close - t.open, f(t.pnl));
  }
}
console.log(`worst 6h slice ${worst.toFixed(4)}`);
