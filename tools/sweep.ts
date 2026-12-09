// Research grid (never run by the entry): every combination of the given parameter values, scored
// on the dev window and its four 6-hour slices. Prints one line per combination; pick from a broad
// plateau that is positive on most slices, never from a lone peak on the 24h total.
//
//   node tools/sweep.ts <kit dir> '{"trail":[0.25,0.5],"stop":[0.2,0.4]}' [base params json]

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { windows } from './windows.ts';

const kit = process.argv[2];
const grid: Record<string, number[]> = JSON.parse(process.argv[3] ?? '{}');
const base: Params = { ...DEFAULT_PARAMS, ...(process.argv[4] ? JSON.parse(process.argv[4]) : {}) };
const sim = await import(`${kit}/baselines/pilot/momentum/tools/sim.ts`);
const ds = sim.loadDataset(kit);
const hello = sim.makeHello(sim.phaseSeed('u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e', 'dev', ds.sha256));
const wins = windows(ds);

let combos: Partial<Params>[] = [{}];
for (const [k, vs] of Object.entries(grid)) combos = combos.flatMap((c) => vs.map((v) => ({ ...c, [k]: v })));
for (const c of combos) {
  const p = { ...base, ...c };
  const nets = wins.map((w) => Number(sim.simulate(w.ds, hello, createStrategy(p)).netPnl) / 1e9);
  const slices = nets.slice(1);
  const pos = slices.filter((x) => x > 0).length;
  const med = [...slices].sort((a, b) => a - b)[1]! / 2 + [...slices].sort((a, b) => a - b)[2]! / 2;
  console.log(`${JSON.stringify(c).padEnd(60)} full ${nets[0]!.toFixed(3).padStart(7)}  slices ${slices.map((x) => x.toFixed(2).padStart(6)).join(' ')}  pos ${pos}/4  med ${med.toFixed(3)}  min ${Math.min(...slices).toFixed(3)}`);
}
