# Graduation Rider: pump.fun 6H paper sprint bot

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/aditisstillalive/mkfn-pumpfun_6h_sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/aditisstillalive/mkfn-pumpfun_6h_sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template (`agent-fun/replay/v2`,
scenario `pumpfun-forward-6h`, ranked by net PnL). Paper money only: it reads the replay's JSON lines on
stdin and answers with orders on stdout. No network, no keys, no clock, no randomness.

## Idea

Organic pump.fun graduations happen in bursts. A crowd of distinct wallets drives a fresh curve's real
SOL reserve toward the ~85 SOL completion point within minutes of launch, and the replay closes every
holder at the top of the curve when the `CompleteEvent` lands. Coins that crawl to the same reserve
over hours, and bundled launches that print it in their create slot, almost never finish. Every
non-finisher in the dev window ended near 0 SOL.

| Stage | What it does |
| --- | --- |
| Tape | per coin: create slot, market real-SOL reserve after each trade, distinct buyers (from events only, never our own fills) |
| Gate | first crossing of 30 SOL must come 5 to 250 slots after launch with at least 20 distinct buyers |
| Pyramid | 0.1 SOL first clip; one more clip per further 6 SOL of reserve, each within the 1% size cap, up to 2 SOL per coin, none above 75 SOL |
| Exit | trailing stop 55% below the best reserve, stop 40% under the entry reserve, or 600 slots without a new high; completion is left to the replay's own close |
| Pacer | 0.0105 SOL probes on liquid curves keep the 20-coin round-trip bar met, paced on block time |

## Layout

- `main.ts`: the entrypoint (`node /bot/main.ts`)
- `strategy.ts`: the strategy (tape, gate, pyramid, exit, pacer)
- `vendor/makefun-bot.ts`: the kit's SDK shim, byte-identical
- `tools/`: research only, never run by the entry. `backtest.ts` and `sweep.ts` replay the strategy
  on the kit's dev window and on its four 6-hour slices with the kit's local engine port

```sh
node tools/backtest.ts <kit dir>
node tools/sweep.ts <kit dir> '{"trail":[0.4,0.55]}'
```

## License

MIT
