// The dev window and its four 6-hour slices, for research tools. A slice keeps only the coins created
// inside it, as the house collector does for a live window (a coin enters the universe on its
// CreateEvent), and ends at its own last slot, where the replay flattens what is left.

export interface Window {
  name: string;
  ds: any;
}

export function windows(ds: any): Window[] {
  const first = ds.batches[0].slot as number;
  const span = Math.ceil((ds.endSlot - first + 1) / 4);
  const out: Window[] = [{ name: 'full24h', ds }];
  for (let i = 0; i < 4; i++) {
    const lo = first + i * span;
    const hi = Math.min(lo + span, ds.endSlot + 1);
    const born = new Set<string>();
    const batches: any[] = [];
    for (const b of ds.batches) {
      if (b.slot < lo || b.slot >= hi) continue;
      const events = b.events.filter((e: any) => {
        if (e.event === 'CreateEvent') born.add(e.mint);
        return born.has(e.mint);
      });
      if (events.length > 0) batches.push({ slot: b.slot, events });
    }
    out.push({ name: `slice${i + 1}`, ds: { ...ds, batches, events: batches.flatMap((b) => b.events), endSlot: hi - 1 } });
  }
  return out;
}
