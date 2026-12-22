# nestNFP baseline

Measured 2026-12-04 on main at `e46c7e9`, with `scripts/nest-benchmark/runBenchmark.ts`. Every number below comes from that script; none is estimated. Compare engine changes against this table, using the same commands.

Reproduce from a clean checkout. The ESICUP files download once, from a pinned jagua-rs commit, into a gitignored cache:

```bash
H=scripts/nest-benchmark/runBenchmark.ts
for j in albano jakobs1 jakobs2 shapes0 shapes1; do
  npx tsx $H --jobs $j --strip-mm native --work 0/0,5/20,20/150 --seeds 3
  npx tsx $H --jobs $j --strip-mm 2000   --work 0/0,5/20,20/150 --seeds 3
done
npx tsx $H --jobs fixtures --work 0/0,5/20,20/150 --seeds 3
npx tsx $H --jobs shapes0,fixtures --work 5/20 --seeds 2 --repeat 2   # determinism check
```

## Method

- **Stop mode: fixed work.**
  - `L layouts / A attempts` caps the sequence search at L layouts beyond the first pass and the compaction at A shrink attempts, with the clock frozen (`NestNFPOptions.workLimits` + `clock: () => 0`).
  - The same seed gives the same layout on any machine. The determinism check above came back byte-identical on repeat.
  - `0/0` is the first constructive pass alone.
  - `20/150` is the work the app's large-job budget buys on the real 34-part job.
- **Seeds.** Each row runs seeds 1–3 and shows the mean, with the range in brackets. Seed-to-seed spread is wide on the small ESICUP instances, so 3 seeds give a direction, not a precise mean. Use more for an A/B (the #1475 comparisons used 16).
- **ESICUP mapping.**
  - The sheet's height is the strip height. Its length is generous, so the engine packs along X.
  - Spacing and border are both 0, which is the academic density definition.
  - `native` keeps the file's units: JAKOBS and SHAPES strips are 40 units tall, ALBANO 4900. `2000 mm` scales each instance to a 2000 mm strip, which is shop size. Density does not change with scale, but the engine's fixed millimetre tolerances do (see finding 3).
- **Density** is the net area of placed parts ÷ (used length × strip height). Used length is `nestResultCost(...).usedLength`, which the app also uses. When not every part was placed, density covers only the placed parts, so read it next to the Placed column.
- **`fixtures`** is every sheet-metal DXF in `tests/fixtures`: 17 instances, with `QTY2` files counted twice. It runs on the app's default 1219×2438 sheet with 3 mm spacing and a 5 mm border.
- **CPU** is this process's CPU time. The runs went four at a time on one 8-core machine, so CPU times are somewhat inflated by contention.
- **Published best** is sparrow's expected density after 20 minutes ([arXiv:2509.13329](https://arxiv.org/html/2509.13329v3)), as quoted in [nesting-algorithm-landscape-notes/academic_literature.md](nesting-algorithm-landscape-notes/academic_literature.md).

## Results

### ESICUP, native units

| Job | Parts | Work | Placed | Used length | Density | CPU (s) | Published best |
|---|---|---|---|---|---|---|---|
| albano | 24 | first pass | 24/24 | 12413.0 | 70.13% | 0.2 | 89.47% |
| albano | 24 | 5 / 20 | 24/24 | 10214.3 (10164.8–10254.2) | 85.23% (84.90–85.64) | 1.4 | |
| albano | 24 | 20 / 150 | 24/24 | 10030.6 (10006.1–10056.6) | **86.79%** (86.56–87.00) | 31.1 | |
| jakobs1 | 25 | first pass | 25/25 | 14.0 | 69.99% | 0.3 | 89.09% |
| jakobs1 | 25 | 5 / 20 | 25/25 | 13.4 (12.3–15.0) | 73.56% (65.33–79.87) | 1.6 | |
| jakobs1 | 25 | 20 / 150 | 25/25 | 12.8 (11.6–15.0) | **77.62%** (65.33–84.15) | 22.2 | |
| jakobs2 | 25 | first pass | 25/25 | 33.8 | 57.04% | 0.3 | 84.77% |
| jakobs2 | 25 | 5 / 20 | 25/25 | 26.5 (26.2–26.9) | **72.82%** (71.74–73.73) | 1.7 | |
| jakobs2 | 25 | 20 / 150 | 25/25 | 32.1 (32.0–32.3) | 60.10% (59.68–60.31) | 13.4 | |
| shapes0 | 43 | first pass | 43/43 | 90.0 | 44.33% | 0.2 | 68.60% |
| shapes0 | 43 | 5 / 20 | 43/43 | 70.7 (68.8–72.8) | **56.50%** (54.81–57.96) | 0.8 | |
| shapes0 | 43 | 20 / 150 | 43/43 | 78.7 (62.1–87.0) | 51.99% (45.86–64.26) | 21.9 | |
| shapes1 | 43 | first pass | 43/43 | 90.0 | 44.33% | 0.2 | 75.69% |
| shapes1 | 43 | 5 / 20 | 43/43 | 71.0 (69.5–72.0) | 56.19% (55.43–57.40) | 0.6 | |
| shapes1 | 43 | 20 / 150 | 43/43 | 66.5 (56.2–86.0) | **62.30%** (46.39–71.01) | 19.8 | |

### ESICUP scaled to a 2000 mm strip

| Job | Parts | Work | Placed | Used length (mm) | Density | CPU (s) |
|---|---|---|---|---|---|---|
| albano | 24 | first pass | 24/24 | 4987.2 | 71.25% | 0.2 |
| albano | 24 | 5 / 20 | 24/24 | 4243.3 (4239.3–4250.9) | 83.74% (83.59–83.82) | 1.6 |
| albano | 24 | 20 / 150 | 24/24 | 4095.9 (4041.3–4145.4) | **86.76%** (85.72–87.92) | 29.3 |
| jakobs1 | 25 | first pass | 23/25 | 849.9 | 51.76% | 0.4 |
| jakobs1 | 25 | 5 / 20 | 24/25 | 706.6 (702.1–708.8) | 67.92% (67.71–68.35) | 1.0 |
| jakobs1 | 25 | 20 / 150 | 25/25 | 744.5 (567.1–866.6) | 68.05% (56.53–86.38) | 17.4 |
| jakobs2 | 25 | first pass | 25/25 | 945.3 | 58.32% | 0.4 |
| jakobs2 | 25 | 5 / 20 | 25/25 | 753.4 (743.5–773.3) | 73.20% (71.29–74.15) | 2.2 |
| jakobs2 | 25 | 20 / 150 | 25/25 | 755.6 (686.2–885.6) | 73.98% (62.25–80.35) | 15.8 |
| shapes0 | 43 | first pass | **6/43** | 899.9 | 34.44% | 0.1 |
| shapes0 | 43 | 5 / 20 | **7/43** | 956.5 (784.7–1299.9) | 43.12% (30.00–49.69) | 0.4 |
| shapes0 | 43 | 20 / 150 | **7–9/43** | 1067.7 (703.4–1299.9) | 40.00% (30.00–55.43) | 0.8 |
| shapes1 | 43 | first pass | **5/43** | 699.9 | 41.42% | 0.2 |
| shapes1 | 43 | 5 / 20 | **10/43** | 1508.4 (1489.2–1542.8) | 35.80% (34.99–36.25) | 0.5 |
| shapes1 | 43 | 20 / 150 | **10–11/43** | 841.7 (800.2–874.9) | 63.73% (63.10–64.57) | 8.2 |

### Sheet-metal fixtures (1219×2438, spacing 3, border 5)

| Job | Parts | Work | Placed | Used length (mm) | Density | CPU (s) |
|---|---|---|---|---|---|---|
| fixtures | 17 | first pass | 17/17 | 1338.0 | 49.16% | 1.6 |
| fixtures | 17 | 5 / 20 | 17/17 | 889.1 (872.0–909.4) | 74.01% (72.34–75.44) | 2.6 |
| fixtures | 17 | 20 / 150 | 17/17 | 873.4 (825.7–950.9) | **75.61%** (69.18–79.67) | 14.5 |

## Findings

1. **ALBANO, the one shop-like instance (large parts, every part placed), is within 3 points of the published best.** It reaches 86.8% density at the 20/150 work level, about 30 s of CPU at either scale, against sparrow's 89.47% after 20 minutes. The search and compaction added since the first Phase 0 measurement (2026-11-28, 79.9% at 400 layouts with no compaction) closed most of that gap.
2. **More work was not always better — resolved by #1435 (#1479), see the section below.**
   - JAKOBS2 at native units does worse at 20/150 than at 5/20 on every seed, dropping from 72.8% to 60.1%.
   - SHAPES0 at native units does worse on average (52.0% vs 56.5%), though its best seed is better.
   - At 2000 mm, JAKOBS2's two levels come out about equal.

   Compaction only ever keeps a shorter strip, so the loss must come from the larger sequence search handing compaction a different, worse starting layout. It shows only at native units, where the millimetre tolerances are large relative to the 40-unit strip. Tracked as #1479.
3. **Spacing 0 at shop scale failed to place most SHAPES parts — fixed by #1435, see the section below.** On a 2000 mm strip, SHAPES0 places 6–9 of 43 parts and SHAPES1 places 5–11 of 43. JAKOBS1 drops 1–2 parts at low work levels. At native units, the same instances place everything. A flush contact is the best position at spacing 0, and the NFPs are built on Clipper's 1 µm grid. The exact overlap check gives no slack at spacing 0, so whether a part may touch its neighbour depends on rounding.
4. **Seed-to-seed spread is wide on the small instances.** For example, JAKOBS1 at 20/150 ranges from 65% to 84%. Running several seeds in parallel and keeping the best, as the app already does with 4 workers, is worth more here than a longer single search. Use 16 seeds for any A/B.

## After #1435: contact tolerance (2026-12-04)

`verifyNoRealCollision`, the final true-outline check every `nestNFP` placement passes, used to refuse flush contacts in two ways:
- At spacing 0, two outlines that only touch counted as an overlap. Every NFP candidate touches a neighbour, so on slanted contacts nearly every placement was refused.
- With a real spacing, it allowed only 1e-6 mm of slack against NFPs built on a 1 µm grid.

It now allows a shortfall of `CONTACT_TOLERANCE_MM` (2 µm). At spacing 0 it allows touching, and refuses an overlap only when the overlap, shrunk inward by 1 µm, still has area. Same commands as above, same seeds; mean density, with the range in the full tables:

| Job | Work | Placed before → after | Density before → after |
|---|---|---|---|
| albano (native) | 5 / 20 | 24/24 → 24/24 | 85.23% → **85.06%** |
| albano (native) | 20 / 150 | 24/24 → 24/24 | 86.79% → **87.25%** |
| albano (2000 mm) | 5 / 20 | 24/24 → 24/24 | 83.74% → **85.07%** |
| albano (2000 mm) | 20 / 150 | 24/24 → 24/24 | 86.76% → **87.84%** |
| jakobs1 (native) | 5 / 20 | 25/25 → 25/25 | 73.56% → **81.34%** |
| jakobs1 (native) | 20 / 150 | 25/25 → 25/25 | 77.62% → **78.52%** |
| jakobs1 (2000 mm) | 5 / 20 | 24/25, 24/25, 24/25 → 25/25 | 67.92% → **81.65%** |
| jakobs1 (2000 mm) | 20 / 150 | 25/25 → 25/25 | 68.05% → **80.16%** |
| jakobs2 (native) | 5 / 20 | 25/25 → 25/25 | 72.82% → **73.30%** |
| jakobs2 (native) | 20 / 150 | 25/25 → 25/25 | 60.10% → **70.19%** |
| jakobs2 (2000 mm) | 5 / 20 | 25/25 → 25/25 | 73.20% → **72.32%** |
| jakobs2 (2000 mm) | 20 / 150 | 25/25 → 25/25 | 73.98% → **79.82%** |
| shapes0 (native) | 5 / 20 | 43/43 → 43/43 | 56.50% → **60.75%** |
| shapes0 (native) | 20 / 150 | 43/43 → 43/43 | 51.99% → **63.70%** |
| shapes0 (2000 mm) | 5 / 20 | 7/43, 7/43, 7/43 → 43/43 | 43.12% → **59.78%** |
| shapes0 (2000 mm) | 20 / 150 | 7/43, 9/43, 7/43 → 43/43 | 40.00% → **64.16%** |
| shapes1 (native) | 5 / 20 | 43/43 → 43/43 | 56.19% → **65.04%** |
| shapes1 (native) | 20 / 150 | 43/43 → 43/43 | 62.30% → **71.20%** |
| shapes1 (2000 mm) | 5 / 20 | 10/43, 10/43, 10/43 → 43/43 | 35.80% → **66.91%** |
| shapes1 (2000 mm) | 20 / 150 | 10/43, 11/43, 11/43 → 43/43 | 63.73% → **70.76%** |
| fixtures | 5 / 20 | 17/17 → 17/17 | 74.01% → **77.32%** |
| fixtures | 20 / 150 | 17/17 → 17/17 | 75.61% → **78.35%** |

Every instance now places 100% at both scales. Most of finding 2 (#1479) went with it: SHAPES0 at native units is now better with more work (63.7% at 20/150 against 60.8% at 5/20), and JAKOBS2's drop shrank from 12.7 to 3.1 points.

### Finding 2 re-measured after #1435 (#1479)

Same commands on main at `22acb94`, 8 seeds, native units:

| Job | 5 / 20 | 20 / 150 |
|---|---|---|
| jakobs2 | 73.52% (71.92–74.43), used length 26.3 | **74.27%** (63.62–80.38), used length 26.3 |
| shapes0 | 61.23% (59.82–62.19) | **64.41%** (63.27–65.43) |

More work is no longer worse on either. The cause was #1435. At spacing 0, the strict final check refused touching on slanted contacts, so which positions survived came down to micron rounding. A longer search mostly visited more positions that were then thrown out, and kept whatever happened to pass. JAKOBS2's 3-seed drop above (3.1 points) was seed noise: over 8 seeds its 20/150 mean is higher. Its seed spread is still wide (64–80%), which is why the A/B guidance says 16 seeds.

## Compaction separation patience 40 → 80 (#1439, 2026-12-07)

These comparisons use equal **CPU** rather than equal work (`--cpu 20000`, 20 s of this process's CPU per run): a setting that changes the cost of each compaction attempt can't be judged fairly at a fixed attempt count. Mean density, change against main at `d548d78`:

| Job | Main | Patience 80, run 1 (4 seeds) | Patience 80, run 2 (8 fresh seeds) |
|---|---|---|---|
| albano (2000 mm) | 86.92 | +0.17 | +0.36 |
| albano (native) | 86.83 | +0.24 | +0.21 |
| fixtures | 78.38 | +0.08 | +0.16 |
| jakobs1 (2000 mm) | 82.28 | +3.94 | +4.15 |
| jakobs1 (native) | 82.07 | −2.72 | −1.96 |
| jakobs2 (2000 mm) | 74.22 | +5.82 | +4.78 |
| jakobs2 (native) | 70.96 | −0.14 | +0.03 |
| shapes0 (2000 mm) | 64.24 | +0.38 | +0.20 |
| shapes0 (native) | 63.83 | +0.63 | +0.04 |
| shapes1 (2000 mm) | 69.38 | +0.06 | +0.17 |
| shapes1 (native) | 70.38 | +0.02 | +0.01 |
| **Mean** | | **+0.77** | **+0.74** |

The "Main" column is from the second run.

- **JAKOBS1's native dip is noise.** Its seeds range from 75% to 89%. At other strip heights, at the same 8 seeds, patience 80 scored +0.9 (200-unit strip), −0.4 (400) and +4.2 (2000 mm).
- **Real 31-file job** (72 s wall, 8 seeds, the app's 4-worker best-of): mean 1880.7 mm against 1878.3 on main, within the ±20 mm seed spread. Best of 4 was 1868.3 and 1862.1 against 1862.7 and 1860.5.
- **Tried and dropped:**
  - patience 160: +0.81 mean, but −5.0 on JAKOBS1 native;
  - a finer minimum shrink step (0.1% → 0.02%): −0.84;
  - a smaller sequence-search share (30% → 15%): −0.15. The stall rule ends the sequence search before either share binds.
  - a coordinate-descent floor relative to part size instead of 0.05 units: +0.02 alone, +0.34 with patience 80.

## Compaction kept only its final layout, and lost everything when that failed the true-outline check (#1482, 2026-12-07)

A 20-minute CPU run per instance (seed 1, native units) came out *worse* than 20 s on three of five: ALBANO 79.34% (86.07% at 20 s), JAKOBS1 69.99%, JAKOBS2 64.33%, the same length at 2, 5 and 20 minutes. Cause: `compactSheet` checked only `compactStrip`'s final layout against true outlines. When it failed, the fallback was the last layout already reported to a progress listener (only when one was attached, at most every 1.5 s), otherwise the uncompacted layout. The benchmark attaches no listener, so a failed final check discarded the whole compaction; longer runs shrink further and fail more often. With a listener attached, the same 5-minute runs reached ALBANO 88.70% and JAKOBS2 77.96%.

Fix: `compactStrip` takes an `accept` check, and a separated layout becomes the new best only when it passes (`materialize`, the true-outline check with its µm nudge). The result is always the best verified layout, whatever the budget and whether or not anything listens.

Main at `eb96b00` against the fix, `--cpu 20000 --seeds 4`, mean density:

| Job | Main | Fix | Change |
|---|---|---|---|
| albano (2000 mm) | 87.22 | 87.22 | 0.00 |
| albano (native) | 86.96 | 86.96 | 0.00 |
| fixtures | 78.30 | 78.30 | 0.00 |
| jakobs1 (2000 mm) | 87.96 | 87.55 | −0.41 |
| jakobs1 (native) | 78.72 (69.99–81.65) | 81.62 (81.58–81.65) | +2.90 |
| jakobs2 (2000 mm) | 76.92 (70.45–80.40) | 79.51 (77.19–80.37) | +2.59 |
| jakobs2 (native) | 72.54 (64.33–80.38) | 79.99 (78.83–80.40) | +7.45 |
| shapes0 (2000 mm) | 63.95 | 64.00 | +0.05 |
| shapes0 (native) | 63.35 | 63.35 | 0.00 |
| shapes1 (2000 mm) | 69.35 | 69.39 | +0.04 |
| shapes1 (native) | 70.03 | 70.05 | +0.02 |
| **Mean** | | | **+1.15** |

JAKOBS1 at 2000 mm moved on one seed (its low end 86.40 → 85.74); the others are identical where no final check had failed.

More time now helps instead of hurting (seed 1, native, CPU budget), against sparrow's published 20-minute results:

| Instance | 20 s | 2 min | 5 min | sparrow (20 min) |
|---|---|---|---|---|
| ALBANO | 86.89% | 88.93% | 88.93% | 89.47% |
| JAKOBS1 | 81.58% | 88.91% | 89.00% | 89.09% |
| JAKOBS2 | 78.83% | 80.35% | 80.35% | 84.77% |

Consequences for earlier sections: every density above came from runs that could silently drop a compaction, so the seed spreads (JAKOBS2 64–80%) and the "more work is worse" findings were partly this bug. Tuning decisions taken on them (patience 80) should be re-checked on the fixed benchmark.

## Compaction stops when its gains get small (#1484, 2026-12-07)

Until now every job over 15 instances ran its full 72 s budget, on every parallel search: the sequence search had a stall rule but compaction did not. Compaction now stops once the last 10 s shortened the strip by less than 0.5% of its length (`COMPACTION_STALL`). The rule reads the clock, so `--work` runs (frozen clock) are unaffected; `--cpu`/`--time` runs now end early, as the app does.

Sweep: 10 jobs × seeds 1–2 at a 72 s CPU budget. Sheet jobs are 1219/1250 × 2438/2500 with spacing 3 and border 5, measured in sheets used (last sheet by used length, lower is better). The ESICUP strips are native units, measured in density %. Best of the two seeds, as the app keeps the best of its parallel searches:

| Job | No rule | 5 s / 0.5% | **10 s / 0.5%** | 10 s / 1% | 20 s / 0.5% |
|---|---|---|---|---|---|
| real 31-file job (34) | 0.752 | 0.765 | **0.752** | 0.760 | 0.752 |
| real job ×3 (102) | 2.371 | 2.357 | **2.357** | 2.357 | 2.371 |
| fixtures ×2 (34) | 0.683 | 0.683 | **0.683** | 0.683 | 0.683 |
| fixtures ×9 (153) | 3.400 | 3.351 | **3.401** | 3.452 | 3.401 |
| ESICUP mix (160) | 0.717 | 0.721 | **0.717** | 0.717 | 0.716 |
| ALBANO | 88.38% | 87.57% | **87.65%** | 87.65% | 88.38% |
| JAKOBS1 | 88.55% | 81.65% | **81.65%** | 81.65% | 81.65% |
| JAKOBS2 | 80.38% | 80.06% | **80.38%** | 80.38% | 80.38% |
| SHAPES0 | 65.08% | 64.18% | **64.82%** | 64.31% | 64.89% |
| SHAPES1 | 71.21% | 71.18% | **71.18%** | 71.18% | 71.21% |
| **Mean CPU per search** | 72.1 s | 26.4 s | **35.8 s** | 32.8 s | 49.5 s |

10 s / 0.5% halves the CPU with no loss on the real and fixture jobs. The costs are ALBANO −0.7, SHAPES0 −0.3 and JAKOBS1 −6.9. JAKOBS1's seed 2 reaches 88.5% only after a long stretch without progress, which every window tried gave up (20 s included).

The long-run numbers in the sections above (the 2- and 5-minute ladders against sparrow) were taken without this rule. A long `--cpu` budget now stops early, so repeating them needs the rule switched off.

## Layouts ranked on the last sheet, length ties broken on the extent across (#1488, 2026-12-08)

Three changes, all measured below with `--work 5/20,20/150 --seeds 3`:

- `nestResultCost` and the engine's own ranking now measure the last sheet, not the furthest extent over every sheet. On one sheet nothing changes; on a multi-sheet job the full first sheet used to set the number, so every search tied.
- Within the 1 mm tie band (`HEIGHT_TIE_EPSILON_MM`, `USED_LENGTH_TIE_MM`) the narrower layout wins — in the app's pick across searches, in what the engine reports, and in which compacted layout `compactSheet` keeps.
- Compaction never aims below the longest part's shortest orientation, and accepts a layout only with every part inside the shortened strip.

| Job | Before | After |
|---|---|---|
| ALBANO, SHAPES0, SHAPES1 at 2000 mm, both work levels | — | identical |
| JAKOBS1 2000 mm, 20/150 | 553.6 (550.2–560.2) | 554.0 (550.4–560.8) |
| JAKOBS2 2000 mm, 20/150 | 687.5 (686.0–690.4) | 687.7 (686.0–690.4) |
| fixtures, 20/150 | 836.3 (836.1–836.6) | 836.6 (836.1–837.4) |
| JAKOBS1 native, 20/150 | 86.36% | 83.67% |
| JAKOBS2 / SHAPES0 / SHAPES1 native, 20/150 | 80.73 / 64.89 / 71.80% | 79.24 / 64.41 / 70.97% |

At shop scale the only changes are layouts up to 1 mm longer and narrower, which is the intent. The native-unit drops are the fixed millimetre band again (finding 3): a JAKOBS strip is about 12 units long, so "within 1 mm" spans 8% of it. Compare native JAKOBS and SHAPES rows only with runs from this commit on.

What the app shows, replayed over its 4 parallel searches (30 s CPU each, seeds default/1/2/3, 1250×2500 or 1219×2438, spacing 3, border 5):

| Job | Before | After |
|---|---|---|
| 8-part job set by one 460×409 U part | 414 long × 1245 across, U pocket empty | 414 × 962 |
| real 31-file job ×3 (102 instances, 3 sheets) | last sheet 1114 mm | 832 mm |
| fixtures ×9 (153 instances, 4 sheets) | last sheet 1239 mm | 779 mm |

## A host turns with the parts in its holes (#1498, 2026-12-09)

Compaction used to give a part carrying hole-nested parts only its current rotation, and no µm nudge. Locking rotation is what stops earlier sheets from shrinking: with every rotation locked, main's compaction accepted 0 layouts on the first sheet of the real 102-part job (33 normally) and its last sheet went 787 → 854 mm (seed 1, 20 layouts / 150 attempts). A host now turns with its hole-nested parts as one rigid group, to angles every child allows.

| Job | Before | After |
|---|---|---|
| fixtures, 5/20 (3 seeds) | 848.7 (847.0–851.2), 77.51% | 839.9 (837.8–842.7), 78.32% |
| fixtures, 20/150 | 836.6 (836.1–837.4), 78.63% | 828.0 (827.8–828.3), 79.44% |
| real 31-file ×3, last sheet, 20/150, seeds 1–4 | 787.5 / 805.7 / 798.2 / 716.9 | 764.5 / 742.6 / 746.6 / 742.7 |
| real 31-file ×3, best of 4 searches × 72 s CPU | 818.6 | 811.5 |
| fixtures ×9, last sheet, 20/150 | 608.2 (all seeds) | 608.2 (all seeds) |
| fixtures ×9, best of 4 × 72 s CPU | 731.6 | 732.8 |

ESICUP instances have no holes, so they never reach the changed code.

## Parts move into holes and pockets at the end of the search (#1494, 2026-12-09)

`fillHolesAndPockets` runs once, after the sequence search and before the last sheet's compaction, using exact region placement (`nfp/containerFill.ts`). Three designs were measured against #1498 (equal work = 20 layouts / 150 attempts with the clock frozen; 72 s = 4 searches × 72 s CPU, last sheet in mm):

| Design | Real 102-part, equal work (seeds 1–4) | Real 102-part, 72 s | fixtures ×9, 72 s |
|---|---|---|---|
| #1498 (no fill) | 764.5 / 742.6 / 746.6 / 742.7 | 811.5 / 839.7 / 813.4 / 838.1 | 742.1 / 742.6 / 837.3 / 732.8 |
| Fill inside every search pass (holes + pockets) | 778.6 / 728.9 / 744.6 / 852.1 | 852.1 / 852.1 / 975.3 / 898.1 | 855.4 / 855.1 / 856.2 / 854.7 |
| Exact holes during placement + end pass | 809.8 / 742.6 / 813.9 / 742.7 | 805.5 / 839.7 / 802.9 / 838.1 | 779.2 / 732.7 / 742.4 / 777.5 |
| **End pass only (shipped)** | 764.5 / 742.6 / 746.6 / 742.7 | 811.5 / **809.9** / 813.4 / 838.1 | **721.1** / 742.6 / **779.8** / 732.8 |

All rows include #1498's group turns. The fill-inside-every-pass row loses at 72 s because each pass gets slower and the parts it pulls into holes and pockets no longer depend on the order the search tries. The exact-holes-during-placement row fixes a real gap (a rounded hole on a tight sheet, #1499) but makes two seeds clearly worse at equal work. Fixtures benchmark for the shipped design: 842.5 (837.8–850.5) at 5/20 vs 839.9, 828.0 at 20/150 vs 828.0.

## The last sheet is settled for its offcut (#1496, 2026-12-10)

Once one part fixes the used length (the 27-part acrylic job's U), compaction stops at that length and nothing ranks where the other parts go: the search ranked equal-length layouts by the extent across, which preferred the bars and L-brackets strung out at heights up to ~150 mm beside the U over the same parts stacked low. Offcut is measured with the stepped remnant (#1495, machine-cut) on the last sheet; "stair" is the area no staircase cut from the far corner reaches (`stairArea`), which changes when a part leaves a step the two remnant pieces don't use.

`settleLastSheet` runs after `compactSkylinePeaks` and re-places, keeping a move only if the last sheet is no longer (1 mm band) and its offcut (then stair) improves: a part on the stair alone; it with its shadow (the parts beneath it); then the band — every part the length-setting parts don't cover — re-packed whole, largest first. Each part goes to the candidate leaving the best offcut, or else the lowest one (`findBestFit`'s `preferBy`); neither rule alone won on both jobs below. `compareCost`, compaction's kept layout and `compareNestResultCosts` rank the offcut inside the length band, ahead of the extent across.

Acrylic job (20 s budget, last sheet offcut in m², seeds default/1/2/3):

| Design | Offcut |
|---|---|
| #1494 (base) | 2.805 / 2.805 / 2.805 / 2.805 |
| Single-part settle, engine's own spot | 2.839 (all seeds) |
| + shadow groups | 2.855 (all seeds) |
| + lowest-spot placement | 2.877 (all seeds) |
| Offcut ranked ahead of length (`compareCost`) | 2.855 on the default seed: kept a layout 29 mm longer for a 0.001 m² larger offcut |
| Search steered by offcut (`searchCompare`) | fixtures ×9 at equal work: 2 of 4 seeds worse (2.2937, 2.2244 vs 2.3071) |
| **Shipped** (length band, then offcut; both placement rules; band re-pack) | 2.872 / 2.871 / 2.872 / 2.877 |

A synthetic job of generic shapes (U, rounded bars and strips, L brackets; `tests/unit/nestNFPSettle.test.ts`): #1494 leaves the parts beside the U in a band 125 mm high (offcut 2.826 m²); shipped 65 mm (2.873 m²). Single-part and shadow moves alone reached 91 mm: two bars blocked each other by 1–2 mm of spacing until the brackets beside them moved too, which only the band re-pack does.

Equal work (20 layouts / 150 attempts, seeds 1–4), same placed and sheets everywhere:

| Job | #1494 last sheet (mm) / offcut (m²) | Shipped |
|---|---|---|
| Real 102-part | 764.5 / 742.6 / 746.6 / 742.7 — 2.1631 / 2.1905 / 2.1855 / 2.1903 | 763.2 / 741.8 / 745.7 / 741.4 — 2.1648 / 2.1915 / 2.1867 / 2.1920 |
| fixtures ×9 | 608.2 × 1101.1 all seeds — 2.3071 / 2.3071 / 2.2937 / 2.3071 | identical |

Fixtures benchmark: 839.9 (837.8–842.7) at 5/20 vs 842.5, 827.5 (827.0–828.4) at 20/150 vs 828.0. CPU unchanged. A 680-part job with no budget left: the run ends 3.7 s after the first layout (2.8 s before; each end pass may run 1 s past the deadline).

## When a run ends, and why (#1491, 2026-12-10)

App conditions (real clock, default 72 s budget, one search per seed; seconds from the start):

| Job | Parts | First layout | Last improvement | Run ends |
|---|---|---|---|---|
| Acrylic | 27 | 0.9 | 4.4 | 5.1 |
| Real 34-part | 34 | ~7 | 22–41 | 34–49 |
| Real ×3 | 102 | ~7.6 | 49–58 | 58–68 |
| Fixtures ×3 | 51 | ~2 | 7–42 | 27–52 |
| Fixtures ×9 | 153 | ~3.2 | 49–53 | 60–63 |

Every run already ends on its own inside the budget. The time after the last improvement (≈10 s, up to 20 s) is the compaction stall rule (`COMPACTION_STALL`: 10 s gaining under 0.5%), which can only fire after a full window, once per compaction call and per earlier sheet on multi-sheet jobs. Phase timing on one seed each: fixtures ×3 sequence search 13.2 s, earlier-sheet compaction 15.7 s (last visible gain at 8.7 s — earlier sheets don't count in the last-sheet ranking, but compacting them is what lets parts be pulled forward); real 34-part last-sheet compaction 29 s. The window was chosen in #1484 against late gains; it is left as is.

A provable floor to end the search early was tried and dropped. On sheet count and last-sheet length alone, the acrylic job (its U fixes the length) stopped after its first layout: 2.4 s instead of 5–8 s, but offcut 2.850 m² against 2.871–2.877 — the search's later reshuffles beside the U were lost. Adding a stair bound (stair area no more than the parts' area) made it fire only on exact tilings, and review showed it still wasn't a bound on everything `compareCost` ranks (two layouts at the same length and stair area can leave different remnant pieces), so it could end a search that would still improve. A true floor needs the best reachable remnant, which isn't known; every stage keeps its stall rule.

`nestNFP` now reports why it ended (`onFinish`: `converged` when every stage stopped on its own rule, `time_limit` when a deadline or work limit cut one short). On the jobs above: acrylic, real 34-part and fixtures ×3 converged; real ×3 and fixtures ×9 hit the sequence search's 30% time share while still improving.

### Compaction stall window: 10 s vs 5 s vs 3 s (2026-12-10)

Shop jobs, app conditions (real clock, 72 s budget, 4 parallel searches; "app waits" = slowest search; best of 4 as the app picks it):

| Job | 10 s | 5 s | 3 s |
|---|---|---|---|
| Acrylic (27) | 12.7 s, 414 mm / 2.877 m² | 7.9 s, same | 6.2 s, same |
| Real 34-part | 46 s, 1859 mm | 30 s, 1878 mm | 32 s, 1878 mm |
| Real ×3 (102) | 71 s, 811.4 mm | 61 s, 811.4 mm | 48 s, 810.5 mm |
| Fixtures ×3 (51) | 58 s, 125 mm | 37 s, 249 mm | 29 s, 249 mm |
| Fixtures ×9 (153) | 70 s, 731 mm | 56 s, 608 mm | 47 s, 608 mm |

Single wall-clock samples per seed swing widely (fixtures ×3's 125 mm at 10 s is one seed), so ESICUP at 72 s CPU, 2 seeds (reproducible budget):

| Window | Mean density | albano | jakobs2 | shapes0 | Mean CPU per run |
|---|---|---|---|---|---|
| 10 s | 78.03% | 87.40% | 79.97% | 64.18% | 20.9 s |
| 5 s | 77.60% | 86.10% | 79.13% | 64.18% | 13.6 s |
| 3 s | 76.59% | 85.93% | 75.47% | 62.94% | 9.3 s |

(jakobs1 89.03% and shapes1 69.57% at all three.) 3 s loses clearly; 5 s saves about a third of the time for ≈0.4 points of density. Kept at 10 s — waste comes first.

## Squeeze direction chosen for the larger offcut (#1490, 2026-12-10)

Both engines used to pack along one fixed axis: `nestNFP` along the sheet's longer side, `nestBLF` always along its height (the short side on a landscape sheet). Now both axes are tried and the layout leaving the larger offcut is kept, the width (a full-height offcut) on a tie. Layouts packed along different axes rank by offcut, because their used lengths don't compare (`compareNestResultCosts`).

`nestBLF`, one run per axis (1250 × 2500, spacing 3, border 5; last-sheet offcut in m²):

| Job | Parts | Along the height | Along the width |
|---|---|---|---|
| Fixtures | 17 | 1 sheet, 1.820 | 1 sheet, 1.486 |
| Real 34-part | 34 | 1 sheet, 0.405 | 2 sheets |
| MS 1.2 | 13 | 1 sheet, 1.261 | 1 sheet, **1.804** |
| MS 1.5 | 10 | 3 sheets | **2 sheets** |
| Real ×30 | 1,020 | 27 sheets, 104 s | 27 sheets, 127 s |

The direction decides whole sheets for `nestBLF`, and both runs take the same time, so it tries both up to `MULTI_START_INSTANCE_LIMIT` (300 instances) and packs along the longer side above it, where a second run would double the longest wait of any job.

`nestNFP`, equal work (20/150, clock frozen): the first pass's offcut does not predict which axis ends better — it picked the wrong one on the real 34-part and MS 1.2 jobs — so the choice can't be made after the first pass. The parallel searches split instead: every other one packs along the shorter side (`runNestInWorker`). Old pool (all searches along the longer side, seeds default/1/2/3) against the new one (longer side: default, 2; shorter side: default, 3), best picked as the app picks it:

| Job (1250 × 2500) | 4 searches, old → new | 2 searches, old → new |
|---|---|---|
| Fixtures (17) | 2.109 → 2.109 | 2.106 → 2.104 |
| Fixtures ×3 (51) | 1 sheet, 0.140 → same | 1 sheet, 0.000 → 0.000 (width) |
| Real 34-part | 0.809 → 0.809 | 0.795 → 0.795 |
| MS 1.2 (13) | 2.103 → 2.103 | 2.103 → 2.103 |
| MS 1.5 (10) | 2 sheets, 0.765 → **0.816** | 0.622 → **0.706** |
| MS 2 (2) | 2.653, tie → width | same |
| Acrylic (8) | 2.900 → 2.900 | 2.900 → 2.900 |
| MS 1.5 ×3 (30) | 6 sheets, 0.816 → 0.816 (width) | same |
| MS 1.2 ×4 (52) | 2 sheets, 2.097 → **2.472** | 1.835 → **2.472** |

No job lost a sheet. The one loss is fixtures with two searches, 0.002 m², the second seed's gain given up. A single search (jobs over 300 instances, or a 2–3-thread machine) still packs along the longer side only. The ESICUP benchmark now pins `squeezeAxis` to the longer side, so its density numbers stay comparable with the tables above.

## Free rotation: right angles plus the square-up turn (#1486, 2026-12-11)

`rotationAllowed: 'free'` used to mean 45° steps (8 angles). The Quantities step never set it — its checkbox gave 0/90/180/270 or 0° only — so no real job had ever tried an off-axis angle.

**Angle grids pack worse.** `nestNFP` on the 9 real jobs with every part given an angle grid, real clock and the default 72 s budget, two seeds (used length on the last sheet, mm, mean of the seeds):

| Job (1250 × 2500) | 90° | 45° | 30° | 15° |
|---|---|---|---|---|
| Fixtures (17) | 812 | 818 | 812 | 820 |
| Real 34-part | 1,900 | 1,905 | 1,939 | 2,130 |
| MS 1.2 (13) | 1,994 | 1,994 | 2,341 | 2,341 |
| MS 1.2 ×4 (52) | 1,027 | 1,245 | 1,754 | 2,150 |
| MS 1.5 (10) | 2,313 | 2,287 | 2,313 | 2,313 |
| Fixtures ×3, MS 2, acrylic, MS 1.5 ×3 | — | same | same | same |

No grid beat right angles except one seed of MS 1.5 at 45°. MS 1.2 converges in 12 s at 30°, so this is not the budget: the placement step minimises the used length, and a long part tilts to reach less far up the sheet — MIDDLE COVER (1,988 × 52 mm) goes in at 60°, 1,748 mm tall instead of 1,988, stranding the triangles beside it. Finer grids also cost more: an off-axis angle gets no quarter-turn NFP reuse, so 15° steps need 576 Minkowski sums per part pair, not 4 (`NfpCache`). Preferring right angles on score ties didn't change these results — the tilt wins on length itself.

**The square-up turn.** `'free'` now tries the four right angles plus the four right angles of the part's minimum-area bounding rectangle (rotating calipers on the convex hull, `tightestFitAngle`), and only when that rectangle is at least 1% smaller than the square-on one. Of the 80 parts in the real jobs, one qualifies (an acrylic part, 42.8°, 2.3%); its job nests the same either way. Every other real part gets exactly the right angles, so as-drawn jobs are unchanged.

What it is for is a part drawn at a tilt. The same 9 jobs with each part's drawing turned by a fixed angle between 7° and 82°, `nestNFP`, 72 s budget, two seeds:

| Job, drawn tilted | Right angles only | Free | Same job drawn square, right angles |
|---|---|---|---|
| Fixtures (17) | 1,163 mm | 816 mm | 812 mm |
| Fixtures ×3 (51) | 2 sheets, 968 mm | 2 sheets, 180 mm | 2 sheets, 111 mm |
| Real 34-part | 2 sheets | **1 sheet**, 1,943 mm | 1 sheet, 1,900 mm |
| MS 1.2 (13) | 2,407 mm | 1,994 mm | 1,994 mm |
| MS 1.5 (10) | 4 sheets | **2 sheets** | 2 sheets |
| MS 2 (2) | 591 mm | 535 mm | 535 mm |
| Acrylic (8) | 513 mm | 414 mm | 414 mm |
| MS 1.5 ×3 (30) | 11 sheets | **6 sheets** | 6 sheets |
| MS 1.2 ×4 (52) | 3 sheets | **2 sheets**, 1,034 mm | 2 sheets, 1,027 mm |

Free rotation recovers the square drawing's layout to within a few percent of length; what's left is the time the four unused drawn-frame angles take (8 angles, twice the NFPs). `nestBLF` shows the same on the tilted jobs (MS 1.5 ×3: 13 → 6 sheets; MS 1.2 ×4: 7 → 2; MS 1.2: 2 → 1) and identical layouts on the square ones.

## Rounded holes when nothing fits beside the host (#1499, 2026-12-14)

The shelf packer that fills a host's holes during a pass (`packInstancesIntoHost`) tries each row only at the hole's bounding-box corner, so a hole with rounded corners takes nothing. A 300 × 200 plate with a 230 × 130 hole (corners r 12) and six 60 × 25 tabs, on a 310 × 210 sheet: the pass that places the plate first can't place the tabs, the pass that leaves the plate out places all six, and the search keeps 6 of 7.

**Exact placement inline, for an empty hole only** — `fillRegion` in `packLargestIntoHostHoles` when the shelf packer left a hole empty (#1494 had tried it for every hole). Equal work 20/150, seeds 1–4: fixtures, fixtures ×3, MS 1.2, MS 1.5, MS 2, acrylic and MS 1.5 ×3 identical to main; MS 1.2 ×4 the same length and offcut, one seed 5 mm wider across. The real 34-part job changed on 7 of 12 seeds, 5 longer and 3 shorter, used length 1,870.0 → 1,874.8 mm on average (offcut −1%). Not shipped.

**Exact placement in the rescue (shipped)** — `rescueIntoHoles`, which runs at the end of each pass on the parts placed nowhere, now places what the shelf packer leaves by `fillRegion`, in the holes of hosts it didn't use. It can only add parts, and with every part placed it never runs, so the uncapped jobs above are unchanged by construction. Capped jobs, equal work, seeds 1–3, main vs this:

| Job | Stock | Placed | Last sheet, offcut, CPU |
|---|---|---|---|
| Real 34-part | 1 × 1250 × 1250 | 28/34 both | identical |
| Fixtures ×3 | 1 × 1250 × 1250 | 35/54 both | identical |
| MS 1.5 ×3 | 3 × 1250 × 2500 | 18/30 both | identical |
| MS 1.2 ×4 | 2 × 1250 × 2500 | 52/52 both | identical |
| Acrylic ×3 | 1 × 1250 × 1250 | 24/24 both | identical |

On these jobs the parts left over don't fit any hole, so nothing changes; the plate-and-tabs case places 7 of 7, and two plates with twelve tabs 14 of 14 (`tests/unit/nestNFPHoleHosts.test.ts`).

**Worst case for cost** — the exact stage runs on every pass that leaves parts unplaced, and only its inner-fit regions are cached across passes. Synthetic jobs with the same rounded-hole plate and 60 × 25 tabs, one sheet, equal work, seeds 1–2, main vs this (both versions place and nest the same parts):

| Job | Placed | CPU, main → this |
|---|---|---|
| 4 plates + 300 tabs, 640 × 640 | 132/304 | 188.9 → 186.2 s, 200.4 → 201.6 s |
| 10 plates + 400 tabs, 1250 × 625 | 211/410 | 113.1 → 120.1 s, 86.6 → 91.0 s |
| 10 plates + 300 tabs, 1250 × 1250 (all fit) | 310/310 | 286.1 → 284.5 s, 421.1 → 419.4 s |

At most ~6% more CPU, on a job that overflows by half with ten holed hosts; none on the real jobs. Commands: `npm run bench:job -- --dir <folder> --sheet 1250x1250 --sheets 1 --seeds 1,2,3`.

## First layout on 1,000+ part jobs (#1485, 2026-12-15)

On fixtures ×72 (1,224 instances, 1219 × 2438, spacing 3, border 5) the first pass took 74–82 s of CPU, three quarters of it in `differencePolygons2`. Each instance tried every sheet already open, oldest first, and rebuilt that sheet's whole feasible region each time, though a sheet only gains parts: once a part has no room on a sheet in any rotation, no later instance of it has either. `runOneNfpPass` now remembers that per sheet and part (`findBestFit`'s `onNoRoom`), only when every rotation's feasible region is empty. A failed true-outline check or a region with no accepted corner (#1508) is not remembered, so every pass places exactly as before.

**Same layouts.** Frozen clock, first pass and end passes only: fixtures ×18, ×72 and ESICUP mix ×2, ×8 give byte-identical results to main. `tests/unit/nfpNoRoomSameResult.test.ts` runs a whole multi-sheet nest with and without the skip and requires the same result.

**First layout and the app's 72 s budget** (CPU, seeds 1–2, main → this; both sides measured with this branch's `runBenchmark.ts`, so density counts earlier sheets whole on both):

| Job | First layout (s) | Sheets | Last sheet used length (mm) | Density | Total CPU (s) |
|---|---|---|---|---|---|
| fixtures ×72 (1,224) | 70.9 → 18.1 | 28 → 28 | 1,326.4 → 882.2 | 70.53% → 71.00% | 108.8 (75–143) → 72.7 |
| ESICUP mix ×8 (1,280) | 19.9 → 12.4 | 6 → 6 | 2,234.6 → 2,234.6 | 70.30% → 70.30% | 73.1 → 73.0 |

On main the fixtures job's first pass used the whole budget, so no search ran and the end passes overran it; now the search gets the rest. The ESICUP mix (all five instances scaled to a 600 mm strip) reaches the same layouts either way.

**Routing cutoff.** First layout against `nestBLF`'s whole run, single runs sharing the machine (so slower than the table above), frozen clock:

| Job | `nestNFP` first layout | `nestBLF` |
|---|---|---|
| fixtures ×72 (1,224) | 20 s, 28 sheets | 80 s, 35 sheets |
| fixtures ×100 (1,700) | 30 s, 39 sheets | 146 s, 48 sheets |
| fixtures ×140 (2,380) | 56 s, 54 sheets | 333 s, 67 sheets |
| fixtures ×180 (3,060) | 110 s, 69 sheets | 521 s, 86 sheets |
| ESICUP mix ×8 (1,280) | 18 s, 7 sheets | 18 s, 8 sheets |
| ESICUP mix ×16 (2,560) | 37 s, 13 sheets | 61 s, 15 sheets |
| ESICUP mix ×24 (3,840) | 109 s, 19 sheets | 156 s, 22 sheets |

`nestNFP` is never slower (level on mix ×8) and always uses fewer sheets, so `NFP_AUTO_ROUTE_MAX_INSTANCES` goes from 700 to 3,000, the edge of these measurements. At 3,060 and 3,840 instances its first layout (about 110 s) arrives after the 72 s budget; it is still sooner than `nestBLF`.

**Suite at 20 s CPU**, seeds 1–3: every ESICUP instance at 2000 mm and the fixtures within 0.03 points of main (these single-sheet jobs rarely reach the change).

Commands: `npx tsx scripts/nest-benchmark/runBenchmark.ts --jobs fixtures:72,mix:8 --cpu 72000 --seeds 2`; `… --cpu 20000 --seeds 3` for the suite.

## Region corners as a last resort (#1508, 2026-12-16)

`findBestFit` takes its candidates from the corners of each rotation's feasible region and keeps the ones `insideRegion` (a rightward ray cast) calls inside. That test calls a region's own corners inside or outside more or less at random: a corner on a top edge never counts, and a lower-left corner fails once the bottom edge rises a few µm. A clean gap could then offer no candidate, and the part went to another sheet or a new one (on fixtures ×72's first pass, 1,412 of 2,963 calls ended that way). `tests/unit/nfpRegionCorners.test.ts` builds the smallest case: a plate whose top edge rises 0.01 mm across a 100 mm sheet leaves a clean 40 mm gap; main returns no position for a 40 × 30 block, this places it touching the plate.

Three fixes were measured at equal work (frozen clock, 20 layouts / 150 compaction attempts, seeds 1–3 unless noted):

- **A** — accept every region corner without the inside test.
- **B** — A, plus snap points within 1 µm of a region edge.
- **C** (shipped) — keep the inside test; only when it leaves no position on the sheet at all, try every rotation's region corners lowest first, each through `verifyNoRealCollision`.

**A and B rejected.** The extra corners score well locally and pack worse: the real 31-part job ×3 ended with a longer last sheet on every seed (mean 750 → 797–800 mm), the job ×1 was 1.6% longer, and the last-sheet settling test failed (a slat stood in the U part's shadow). B matched A on every job where both finished.

**C**, main → C:

| Job | Main | C |
|---|---|---|
| Real 31-part ×1; MS 1.2 ×1, ×4; MS 1.5 ×1, ×3; MS 2; acrylic ×1, ×3; fixtures ×1; ESICUP albano, jakobs1, jakobs2, shapes0, shapes1 (2000 mm); the suite's LAHC 420 × 420 case | — | identical layouts on every seed |
| Real 31-part ×3 (102 instances), seeds 1–6: last sheet / offcut | 759.8 mm / 2.1691 m² | 755.0 mm / 2.1750 m² |
| Fixtures ×3 (54), seeds 1–6: offcut | 2.7374 m² | 2.7177 m² |
| Fixtures ×72 (1,224), 3 layouts / 20 attempts, seeds 1–2: sheets, density, first layout | 27, 74.01%, 21.3 s | 26–27, 74.51%, 18.4 s |
| ESICUP mix ×8 (1,280), same: sheets, density, first layout | 6, 71.40%, 16.5 s | 6, 71.84%, 9.7 s |

On the two jobs that differ at the suite's size the fallback is rare (31 placements in a whole real 31-part ×3 run of thousands), but it sends the search down another path; seeds 1–3 and 4–6 disagree on which side is ahead, so both are within seed noise. On the large multi-sheet jobs, where main turned gaps away most, layouts get denser and the first layout comes sooner, since fewer sheets are opened. CPU is unchanged: on a quiet machine MS 1.5 ×3 (6 sheets, so many placements find no room on earlier sheets) took 45.3 and 48.1 s on main, 45.5 and 47.3 s with C.

Commands: `npx tsx scripts/nest-benchmark/measureJob.ts --dir <folder> --sheet 1250x2500 --mult 3 --work 20/150 --seeds 1,2,3`; `npx tsx scripts/nest-benchmark/runBenchmark.ts --jobs albano,jakobs1,jakobs2,shapes0,shapes1 --work 20/150 --seeds 3`; `… --jobs fixtures:72,mix:8 --work 3/20 --seeds 2`.

## On a slower computer (#1520, 2026-12-17)

Every earlier timing came from the development machine, a 2017 workstation with 4 cores and 8 threads at 3.6 GHz. Nesting runs entirely in the customer's browser, so these are the same real jobs driven through the built app in Chromium (`scripts/nest-benchmark/measureBrowser.ts`), as on a computer 2.5× and 4× slower.

**Chrome's CPU throttling can't stand in for a slower computer here.** It slows the page's main thread and refuses Web Workers ("only supported for pages"). Measured on a fixed loop: page 905 → 3,738 ms at 4×, a worker 807 → 822 ms. Nesting runs only in workers, so a DevTools-throttled run measures this machine's nesting speed. The tool uses a stand-in instead:
- the page is throttled for real;
- each nesting worker's clock runs K× fast, so the time-budgeted search does the work a K× slower CPU fits into its budget, and worker-side waits are read in that clock;
- `navigator.hardwareConcurrency` is set to 4, so the app starts the 2 parallel searches a 2-core, 4-thread laptop gets.

The stand-in assumes a slower computer is slower evenly. Memory bandwidth, thermal throttling and other programs on a real laptop aren't modelled.

**Setup.**
- Sheet: 1219 × 2438, spacing 3, border 5, 100 sheets available. The app starts at 1 sheet, which leaves a multi-sheet job partly placed.
- Quantities as the app imports them: 1 each. So the 31-file job is 31 instances here, not 34 as in earlier sections, which read quantities from the file names.
- Runs: one per cell. On this machine three runs of the 31-file job gave a first layout of 4.9, 7.3 and 8.6 s.
- What's measured:
  - **Read:** importing the DXFs.
  - **First layout:** from pressing Nest until a layout appears.
  - **Run ends:** the end of the run.
  - **Longest task:** the page's longest single main-thread task while nesting.
  - **Memory:** the renderer process's peak working set (page, workers and their WASM).

| Job (instances) | This machine, 4 searches: first layout / run ends | 2.5×, 2 searches | 4×, 2 searches | Sheets (all three) | Read at 4× | Longest main-thread task: here / 4× | Memory: here / 4× |
|---|---|---|---|---|---|---|---|
| MS 2 (2) | 0.2 / 0.3 s | 0.6 / 0.8 s | 0.4 / 0.6 s | 1 | 0.7 s | 0 / 76 ms | 135 / 132 MB |
| Acrylic (8) | 0.8 / 1.4 s | 1.6 / 2.7 s | 3.9 / 7.8 s | 1 | 0.7 s | 0 / 104 ms | 192 / 166 MB |
| MS 1.5 (10) | 1.3 / 5.3 s | 2.8 / 5.4 s | 5.1 / 6.1 s | 2 | 2.6 s | 55 / 181 ms | 389 / 256 MB |
| MS 1.2 (13) | 1.8 / 5.7 s | 3.9 / 6.2 s | 6.5 / 10.0 s | 1 | 1.1 s | 66 / 253 ms | 382 / 228 MB |
| 31-file (31) | 8.6 / 49.5 s | 13.3 / 53.9 s | **24.2** / 73.0 s | 1 | 3.7 s | 257 / 537 ms | 928 / 498 MB |
| 31-file ×3 (93) | 9.9 / 72.7 s | 19.2 / 74.3 s | **26.8** / 75.3 s | 3 | 3.1 s | 175 / 717 ms | 957 / 520 MB |
| 31-file ×33 (1,023), 1 search | 38.9 / 75.6 s | 65.6 / 117.8 s | **121.7** / 133.1 s | 28 | 3.9 s | 185 / 697 ms | 345 / 313 MB |
| 31-file ×96 (2,976), 1 search | 119.1 / 131.2 s | — | **440.6** / 482.1 s | 82 | 2.4 s | 183 / 663 ms | 334 / 325 MB |

**First layout is the wait that grows.** Until `nestNFP`'s first pass ends, the viewport shows an empty sheet: the pre-nest preview switches off while nesting, and nothing is reported before pass #1 ends. On a 4× slower laptop that means:
- 24 s for an ordinary 31-file job;
- 2 minutes at 1,000 parts;
- 7 minutes near the routing cutoff.

The cost is geometry, not start-up. On one core the 31-file job's first pass takes about 5 s warm, and loading the WASM takes 0.05 s. Its 31 parts have 39,691 vertices and 487 holes, and the no-fit polygons between them are built once per pass. Neither knob below shortens this wait, so it goes to **#1526**: show the layout as pass #1 places it.

**Fixed by #1526 (2026-12-17).** `nestNFP` now reports its first pass as it grows (`onFirstPassProgress`, every 1.5 s of engine time, from the first search only). The page draws a partial layout at most every 2.5 s, and Stop keeps the newest one. Measured the same way, at 4× slower with 4 logical cores:

| Job | First layout before | First layout now | Lag p95 | Longest task |
|---|---|---|---|---|
| 31-file (31) | 24.2 s | 2.4 s | 26 ms | 616 ms |
| 31-file ×33 (1,023) | 121.7 s | 3.0 s | 8 ms | 422 ms |
| 31-file ×96 (2,976) | 440.6 s | 2.0 s | 7 ms | 448 ms |

Drawing every partial layout the engine sent was too much: at 1,023 parts the lag p95 rose to 234 ms, with 40 long tasks over 200 ms. The stand-in overstates this, because its sped-up worker clock sends reports 4× as often in real time as a slow computer would. So the page now limits how often it draws them, by real time. With that limit the lag p95 is 8 ms, against 5 ms before #1526. The reports leave the search unchanged. At equal work (`clock: () => 0`, `workLimits`), final layouts are byte-identical to main on the fixtures (×1, ×3), the 31-file job, MS 1.2 and acrylic. Copying the layout costs no measurable time: the ×33 first pass took 22.1 and 23.0 s on one core without reports, and 23.2 and 23.1 s with 14 reports each.

Jobs above `NFP_AUTO_ROUTE_MAX_INSTANCES` still go to `nestBLF`, which reports nothing until it ends. Forced on 2,976 parts it took 1,004 s (table below), so a job just above the cutoff waits about that long. That is **#1528**.

**Routing cutoff (`NFP_AUTO_ROUTE_MAX_INSTANCES` = 3,000): unchanged.** On these real parts, above about 100 instances `nestBLF`'s whole run takes longer than `nestNFP`'s first layout, and by 4–7× on 1,000+ part jobs, so routing a large job to it only lengthens the wait. One core, this machine:

| Job | `nestNFP` first layout | `nestBLF` whole run |
|---|---|---|
| 31-file (31) | 5.1 s, 1 sheet | 1.3 s, 1 sheet |
| 31-file ×3 (93) | 6.7 s, 3 sheets | 6.0 s, 3 sheets |
| 31-file ×33 (1,023) | 30.6 s, 28 sheets | 121.7 s, 32 sheets |
| 31-file ×96 (2,976) | 149.6 s, 82 sheets | 1,004.2 s, 91 sheets |

A slower computer scales both engines alike, so the comparison holds at any speed. Single runs vary: the 2,976-part first layout took 149.6 s here in Node and 119.1 s in the browser. A first 4× run that overlapped other work on this machine took 787 s; rerun on a quiet machine it took 440.6 s (the table), 3.7× the browser's own time here. Below about 100 instances `nestBLF` is sooner, but it ends the run there. `nestNFP` keeps improving, and the earlier wait is what #1526 addresses.

**72 s budget: unchanged.** It doesn't bound the first pass, so lowering it wouldn't shorten the empty-sheet wait. Every job above ends within about 75 s on every machine, except the 1,000+ jobs, whose first pass alone runs past the budget at 2.5× and 4×. On the slower machines the search does less work in the same time: acrylic converges on this machine (run ends 1.1 s with 4 searches, 0.9 s with 2) and stops at its time limit at 4× (3.7 s, 2 searches) — the tool's `stopReason`, from three runs after the table's. Sheet counts were the same at every speed on every job. Offcut quality at each speed wasn't compared; equal-work benchmarks (`--work`) remain the way to judge engine changes.

**Page responsiveness.** Between layouts the page stays responsive: 95th-percentile event-loop lag (the tool's `lagP95Ms`) is 5–142 ms at 4×. When a better layout arrives, its render runs as one long task (table), 6 and 8 of them over 200 ms on the 31-file and ×3 jobs at 4×. Filed as **#1527** (low).

**Memory.** Peak renderer memory follows the number of parallel searches (table):
- 928 and 957 MB with 4 searches on this 8-thread machine (31-file jobs);
- about 0.5 GB with 2 searches;
- about 0.3 GB on 1,000+ part jobs, which run one search.

An 8-thread laptop with 8 GB of RAM starts 4 searches, so about 1 GB for the tab; workable, but the largest single cost a user sees in Task Manager.

Commands: `npx tsx scripts/nest-benchmark/measureBrowser.ts --dir <folder> [--qty N] --slowdown 4 --cores 4` (add `--url` to reuse a running build). The one-core engine comparison was a throwaway script calling `nestNFP` (`timeBudgetMs: 1`, first `onImprovement`) and `nestBLF` on the same parts.

## Layout landing on a slower computer (#1527, 2026-12-18)

Each better layout that arrived while nesting ran as one long task on the page, 0.5–0.7 s at 4× slower (table above). Profiled with a Chrome trace at `--slowdown 4 --cores 4` on the 31-file ×3 job (`measureBrowser.ts --trace`, unminified build), the work in those tasks was:

| Where | ms per landing, 4× |
|---|---|
| Yield and remnant metrics for the shown sheet (`calculateSheetMetrics`, Viewport2D) | 44–481 |
| of which shared-seam search (`findSheetCommonCuts`) | 18–394 |
| of which part areas and perimeters (`calculatePartMetrics`) | 18–29 |
| Path strings for every placement (`placementToPathD` in `PlacedPart`) | 98–186 |
| Writing those strings into the page (`setAttribute` of `d`) | 18–75 |
| Garbage collection | 15–60 |

The cause is the viewport, not `runNestInWorker`'s cost comparison, which didn't show in the profile:
- **The seam search paired every edge of every touching pair of parts.** These parts have thousands of vertices, so one pair of neighbours cost millions of checks. It now pairs only the edges that reach into the overlap of the two parts' boxes, grown by the tolerance. A shared stretch lies on an edge of each part and within the tolerance of the other, so no seam is lost. On 249 sheets (real layouts at spacing 0 and 3, and every part beside copies of itself at five angles, 760 seams) the results are identical to pairing every edge, field for field, and the search took 0.5 s instead of 14.8 s. The DXF and SVG exports use the same search, so they're faster too.
- **Every arriving layout rebuilt every part's path from its vertices**, because each placement is a new object. The path is now built once per part in its own coordinates and placed with an SVG transform (rotate about the outline's centroid, then translate, the same matrix as `rotateAbout`). Each copy of a part keeps its page element from layout to layout, so a new layout changes one short attribute per placement.
- Part areas and perimeters are cached per part.
- **The first layout of a run forced a layout of the whole page.** It is the layout that opens the next steps' gates, so the side panel re-renders, and its Help section (`CollapsiblePanel`, cad-ui) read its own height after every re-render: 50–60 ms at 4×, inside the task that received the layout. It now watches its height with a `ResizeObserver`, which the browser calls after it lays out the page anyway. Opening and closing animate to the same heights as before.

**Rendering unchanged.** With Fast Nest on the 31-file ×3 job, every header figure (efficiency, used length, stock yield, cut length, remnant, common cuts, placed counts) matches main on all three sheets. Screenshots of the sheets differ in 0.02–0.12% of pixels by anti-aliasing (at most 24 of 255 on a colour channel): the path's numbers are now in the part's own coordinates.

**Result.** Main and this change alternated, back to back, at `--slowdown 4 --cores 4`. Four other agents were nesting and testing on this 8-thread machine at the same time, so single runs vary widely: main's longest task on ×3 ranged from 194 to 1,021 ms over 16 runs. `measureBrowser.ts` now tells the tasks in which a layout arrived (a worker's message was handled) from the rest. Medians, ranges in brackets:

| 31-file ×3 (93), 5 runs each | main | now |
|---|---|---|
| Longest task with a layout arriving | 638 ms (369–1,021) | 104 ms (0–137) |
| Tasks over 200 ms with a layout arriving | 7 (4–8) | 0 (in every run) |
| Longest task of any kind | 638 ms | 234 ms (180–251) |
| Lag p95 / worst lag | 14 / 748 ms | 16 / 252 ms |

The 31-file job and ×33 were measured before the Help-section fix, which only touches the first layout of a run:

| Job | Runs each | Longest task: main / now | Tasks over 200 ms: main / now |
|---|---|---|---|
| 31-file (31) | 3 | 554 / 163 ms | 5 / 0 |
| 31-file ×33 (1,023) | 2 | 499 / 133 ms | 19.5 / 0 |

Without that fix, 2 of 4 ×3 runs still had a first layout's task over 200 ms (217 and 263 ms); every later layout stayed under. With it, no layout's task passed 137 ms in the five runs. In a trace of a quieter run before the fix, later layouts took 77–104 ms and the first 167 ms: 60 ms of it the Help section's forced layout, 60 ms the metrics, 38 ms of those the remnant, which turns every outline to find its box.

**What still passes 200 ms is pressing Nest.** In 4 of the 5 ×3 runs, the one task over 200 ms is the click (0.1–0.5 s after it, 234–251 ms). In the trace, sending the parts to both workers (`postMessage` copies every outline and hole once per worker) took 120–145 ms of a 196–228 ms task. It happens once per run, before any layout. Shortening it means sending the geometry once, in transferable buffers, which changes the worker protocol; not done here.

**Fixed by #1534 (2026-12-22).** A fresh trace on main (unminified build, ×3 job, 4×) confirmed it: of a 227 ms click task, `postMessage` took 148 ms. Structured clone copies an array of point objects one object at a time, and the 31 parts have 39,691 points, copied once per worker. Building the message cost nothing measurable (`collapseRigidGroups` 1 ms). `runNestInWorker` now packs the parts once (`packParts`, `src/features/nest/worker/protocol.ts`): every outline and hole goes into one `Float64Array` of x, y pairs, with a `Uint32Array` of where each polygon starts, and the worker unpacks it (`unpackParts`). A typed array clones as one block copy, so each worker still gets its own copy without a transfer list; transferring would need a copy per worker all the same. Packing takes about 1 ms at full speed. In the trace of the branch the click task took 78 ms, with no `postMessage` in its profile.

Main and this change alternated, back to back, 5 runs each, `measureBrowser.ts --dir <31-file folder> --qty 3 --slowdown 4 --cores 4 --url <served build>` on minified builds. Other agents were nesting on this machine at the same time (runs ended at 160–210 s against 75 s quiet), so every figure is high; main's click task was 234–251 ms on the quieter machine above. The new `startTaskMs` is the click's task (0 means under 50 ms, the shortest long task):

| 31-file ×3 (93), 5 runs each | main | now |
|---|---|---|
| Click task (`startTaskMs`) | 334 ms (307–469) | 96 ms (under 50–176) |
| Tasks over 200 ms | 1 in every run (the click) | 0 in every run |
| Longest task of any kind | 334 ms | 124 ms (98–176) |

**Same layouts.** The worker gets back exactly the parts structured clone gave it: the same numbers (a `Float64Array` holds any JS number, `-0` included), the same keys in the same order, `holes` absent, `undefined` or empty as sent, and a polygon two parts share is still one shared array. `tests/unit/nestRequestPacking.test.ts` checks this on fixture parts and edge cases (`toStrictEqual` and key order, polygons with no points included). It also checks that `nestBLF` and `nestNFP` (frozen clock, `workLimits`, the default seed and seed 3) give byte-identical JSON either way, and, with a stand-in `Worker`, that `runNestInWorker` packs once per run and sends all four searches the same payload. On the 31-file job ×3, joined as the app joins it (`buildFullParts` after the import worker's clone), `nestBLF`, `nestBLFAlong('width')` and `nestNFP` (the default seed along each axis, seed 2 along the height, seed 3 along the width) gave byte-identical results sent both ways: 6 of 6. Points travel as x and y only, and each polygon gets its own point objects: `parseDXF` and `parseProjectFile` build points as plain `{ x, y }`, and the unpacked parts deep-equal the structured-cloned ones on the 31-file job, MS 1.2, MS 1.5, MS 2, acrylic and the fixtures.

Commands: `npx tsx scripts/nest-benchmark/measureBrowser.ts --dir <folder> --qty 3 --slowdown 4 --cores 4 --url <served build> [--trace <file>]`. `longestLandingTaskMs` and `landingTasksOver200` count the tasks in which a layout arrived; `longTasksOver200At` lists every task over 200 ms by its start after the click.

## Large jobs on the fast engine (#1528, 2026-12-18)

Above `NFP_AUTO_ROUTE_MAX_INSTANCES` (3,000) every job goes to `nestBLF`. Forced on the 31-file job ×96 (2,976 parts) it took 1,004 s on one core and reported nothing until it ended, so the sheet stayed empty for about 17 minutes here and over an hour on a 4× slower laptop.

**Cause: every part tried every full sheet again.** `nestBLF` fills sheets first-fit: each part tries every open sheet, oldest first, before it opens a new one. On the job ×10 (310 parts, 10 sheets), 1,433 of 1,733 sheet attempts failed and took 84% of the time, and 1,269 of those failures repeated an attempt the same part had already failed on a sheet that hadn't changed since. The work grows with parts × sheets, so with the square of the job. Hole sub-nesting is not the cost: the hole passes took about 5% of a profile at 1,023 parts.

Two fixes, neither changes a layout:
- **A part skips a sheet it already found no room on while the sheet held as many parts** (`runWithInstances`). A failed attempt depends only on the sheet and the part and changes nothing, so the skip gives the same answer. `tests/unit/nestBLFFirstPassProgress.test.ts` nests a multi-sheet job with the skip and with every copy under its own id (the skip off) and requires the same layout.
- **Big outlines look up nearby edges instead of testing every pair** (`polygonsCollide`). After the first fix, one part (a 2,135-vertex spool holder) took about 80% of what was left at 1,023 parts: each outline-against-outline check box-tested all 4.5 million edge pairs. Past 4,096 pairs, each edge of one outline now looks up the other's edges in the horizontal bands its box reaches and runs the same tests on them, so the answer is the same. `tests/unit/polygonsCollideBanded.test.ts` checks it against the all-pairs test on 1,200 near-touching outline pairs. `nestNFP` calls the same check, so its results are unchanged too.

**Same layouts.** `nestBLF` main → this branch gives byte-identical results on 20 jobs: the 31-file job ×1, ×3, ×10, ×33, ×96 (and ×3, ×33 on a landscape sheet, which packs along the width), MS 1.2, MS 1.5, MS 2 and acrylic ×1 and ×3, and the fixtures ×1, ×18, ×72. Jobs of 300 parts or fewer run the multi-start path (three orderings, both axes), the rest one ordering. `nestNFP` at equal work (20 layouts / 150 attempts, frozen clock, seeds 1–2) gives the same fingerprints on ESICUP albano, jakobs1, jakobs2, shapes0, shapes1 (2000 mm), the fixtures and the fixtures ×18, with the same CPU (within noise; the check is not its hot spot).

**`nestBLF`, main → this branch**, CPU on one core. Every run here shared the machine with four other agents' test runs, so every time is slower than on a quiet machine, and the main and branch runs of a job were not always made at the same moment: main took 1,309 s at 2,976 parts here, against 1,004 s quiet (#1520). Read the ratios as rough. Against the quiet figure, 2,976 parts went from 1,004 s (quiet, #1520) to 42 s (under load here), over 20× sooner.

| Job | Sheets | Main (s) | Branch (s) | Ratio |
|---|---|---|---|---|
| 31-file ×10 (310) | 10 | 17.6 | 4.6 | 3.8× |
| 31-file ×33 (1,023) | 32 | 156.3 | 17.3 | 9.0× |
| 31-file ×33, landscape sheet | 32 | 152.2 | 16.3 | 9.3× |
| fixtures ×72 (1,080) | 35 | 66.8 | 6.1 | 11× |
| 31-file ×96 (2,976) | 91 | 1,308.6 | 42.0 | about 31× (over 20× against the quiet 1,004 s) |

**Both engines at 3,000, 6,000 and 10,000 parts** (31-file job, 1219 × 2438, spacing 3, border 5; CPU on one core, the same shared machine). `nestNFP`'s first layout is its whole first pass (`timeBudgetMs: 1`); its run ends after the end passes.

| Job | `nestBLF` whole run | `nestNFP` first layout | `nestNFP` run ends |
|---|---|---|---|
| ×97 (3,007) | 43.5 s, 92 sheets | 160.7 s, 82 sheets | 177.5 s |
| ×194 (6,014) | 82.3 s, 184 sheets | 575.2 s, 164 sheets | 632.5 s |
| ×323 (10,013) | 138.7 s, 306 sheets | 1,323.3 s, 273 sheets | 1,428.9 s |

`nestBLF` now grows linearly with the job (3.2× the time for 3.3× the parts); `nestNFP`'s first pass grows faster (3.6× the time for 2× the parts, 8.2× for 3.3×). `nestNFP` uses 11% fewer sheets at every size.

**Parts show within seconds.** `nestBLF` gained the same `onFirstPassProgress` as `nestNFP` (`NestBLFOptions`): its main pass reports the layout so far every 1.5 s of engine time, before compaction and the hole passes, so nothing in a snapshot sits in a hole. It never reports a pass with every part placed: compaction and the hole passes still move parts, and that layout would read as finished. `runNestInWorker` keeps finished and unfinished layouts apart (`layoutPicker.ts`): an unfinished one is shown only until any search finishes, so a run always ends on the best finished layout seen. The worker posts it as `unfinished`, and the app shows "Placing parts… N of M placed so far" and keeps the parts on Stop, exactly as for `nestNFP` (#1526). Below `MULTI_START_INSTANCE_LIMIT` only the first ordering along the first axis reports. The reports only read the pass: same result with or without a listener (unit test). In the browser on the 4× stand-in (`measureBrowser.ts --slowdown 4 --cores 4`, the same shared machine), routed to `nestBLF`:

| Job | First parts shown | Run ends | Sheets | Lag p95 | Longest task |
|---|---|---|---|---|---|
| ×97 (3,007) | 2.3 s | 232.9 s | 92 | 22 ms | 606 ms |
| ×194 (6,014) | 2.5 s | 453.6 s | 184 | 20 ms | 322 ms |
| ×323 (10,013) | 2.5 s | 774.7 s | 306 | 38 ms | 461 ms |

On main the first parts and the end of the run were the same moment: about 67 minutes at 3,000 parts on the 4× stand-in (1,004 s × 4), growing with the square of the job.

**Routing cutoff: unchanged at 3,000.** `nestBLF` is now 3.7× faster than `nestNFP`'s first pass at 3,007 parts, and both show parts within seconds, so the wait for a first layout no longer decides the route. What's left is sheets against time. Up to 3,000 parts `nestNFP` saves about a tenth of the sheets (82 against 92) and its whole run on 2,976 parts ended in 482 s in the browser on the 4× stand-in (the #1520 table above), about 8 minutes. Past it, its first pass grows faster than the job: 6,014 parts would take about 40 minutes on that laptop (575 s × 4) against about 6 for `nestBLF` (82 s × 4), and 10,013 parts about 90 minutes (1,323 s × 4) against about 9. So jobs above 3,000 stay on `nestBLF`.

Commands: one-core runs were throwaway scripts calling `nestBLF` and `nestNFP` (`timeBudgetMs: 1`) on the same parts, as above; `npx tsx scripts/nest-benchmark/runBenchmark.ts --jobs albano,jakobs1,jakobs2,shapes0,shapes1,fixtures,fixtures:18 --work 20/150 --seeds 2` (fingerprints compared); `npx tsx scripts/nest-benchmark/measureBrowser.ts --dir <folder> --qty N --sheets 400 --slowdown 4 --cores 4`.

## One order for picking the best layout (#1535, 2026-12-22)

`compareNestResultCosts` ranked two layouts packed along the same axis with bands: used lengths within 1 mm tied and the offcut decided, offcuts within 100 mm² tied and the stair area decided. A band is not transitive (0, 0.8 and 1.6 mm each tie with the next only), so three layouts could each rank above the next, and the app's picker (`layoutPicker.ts`), which keeps whichever layout beats the one it holds, could end on a different layout depending on the order the parallel searches reported in.

Over 200,000 seeded triples of costs packed along one axis (`tests/unit/costSamples.ts`'s generators; irreflexivity, asymmetry, transitivity and transitivity of ties):

| Comparator | Uniform over a few bands | A step apart around the bands |
|---|---|---|
| Bands (main) | 3,018 transitivity violations | 2,917 transitivity, 3 tie-transitivity violations |
| Buckets (this change) | 0 | 0 |

**Buckets, not bands.** Any pairwise order in which the offcut can decide between nearly equal lengths must split the lengths into classes that tie with each other and with nothing else: a strict weak order needs ties to be transitive. So the length, offcut and stair bands became buckets the width of the old band, then the extent across and the exact length. The buckets are centred on whole millimetres (and whole multiples of 100 mm²): a part flush with the border sets a whole-millimetre length, and float noise around one must not cross an edge. With floor buckets, two of the hand-built unit layouts (49.5 against 50 mm) split across an edge; a layout 0.4 mm longer with a larger offcut still wins, 0.6 mm longer now loses on length.

**Across axes nothing changed**, because no single order can do both: within an axis length comes first, across axes the offcut does (A shorter than B with a smaller offcut, and C along the other axis with an offcut between theirs, makes a cycle under any rule that keeps both). The comparator is a strict weak order over layouts packed along one axis; `nestBLF` and the picker compare one best layout per axis across.

**The engine's progress reports are ranked the same way.** `nestNFP` passes on a layout only when it beats its last report; it ranked those by its own 1 mm band, which the buckets can disagree with: in the replays below, 3 of 414 consecutive reports from one search were better by the band and worse by the buckets. It now ranks reports by `compareNestResultCosts`, so the picker never holds a search's report above that search's later one. The search itself, and so every returned layout, is unchanged.

**Real jobs: the same layout picked.** Every finished layout of 4-search pools as the app runs them (longer side: default seed, 2; shorter side: default, 3), plus two more pools (seeds 4–7, 8–11) on the small jobs, at equal work (20/150, clock frozen), 1250 × 2500, spacing 3, border 5, replayed through the picker in 500 random arrival orders each:

| Job | Pools | Main: layouts picked | This change: layouts picked | Same layout |
|---|---|---|---|---|
| Real 34-part | 3 | 1 each | 1 each | yes |
| Fixtures (17) | 3 | 1 each | 1 each | yes |
| Fixtures ×3 (51) | 1 | 1 | 1 | yes |
| MS 1.2 (27) | 3 | 1 each | 1 each | yes |
| MS 1.2 ×4 (108) | 1 | 1 | 1 | yes |
| MS 1.5 (10) | 3 | 1 each | 1 each | yes |
| MS 1.5 ×3 (30) | 1 | 1 | 1 | yes |
| MS 2 (2) | 3 | 1 each | 1 each | yes |
| Acrylic (27) | 3 | 1 each | 1 each | yes |
| Acrylic ×3 (81) | 1 | 1 | 1 | yes |

The cycle needs three layouts of one axis inside a band of each other, rare in real runs: none of these replays hit it. `nestBLF`'s axis pick is unchanged on every job. With progress reports attached, each search's returned layout is byte-identical to main on fixtures, MS 1.2, MS 1.5, MS 2 and acrylic (4 searches each), with the same number of reports.

**Equal-work benchmarks: identical.** `runBenchmark.ts` and `measureJob.ts` attach no progress listener, so this change can't reach them; the numbers confirm it.

| Job (work 20/150; mean of seeds 1–2, real jobs per seed) | Main | This change |
|---|---|---|
| ALBANO (2000 mm) | 4,021.9 mm, 88.35% | same |
| JAKOBS1 | 550.3 mm, 89.03% | same |
| JAKOBS2 | 688.2 mm, 80.12% | same |
| SHAPES0 | 3,025.7 mm, 65.93% | same |
| SHAPES1 | 2,800.8 mm, 71.21% | same |
| Fixtures (1219 × 2438) | 827.7 mm, 79.48% | same |
| Real 34-part (seeds 1, 2) | 1,863.8 / 1,847.5 mm, 0.789 / 0.809 m² | same |
| MS 1.2 (27) | 1,993.6 mm, 1.989 m² | same |
| MS 1.5 (10) | 2 sheets, 0.622 m² | same |
| MS 2 (2) | 534.5 mm, 2.653 m² | same |
| Acrylic (27) | 414.0 mm, 2.871 / 2.872 m² | same |

Commands: `npx tsx scripts/nest-benchmark/runBenchmark.ts --jobs albano,jakobs1,jakobs2,shapes0,shapes1,fixtures --work 20/150 --seeds 2`; `npm run bench:job -- --dir <folder> --work 20/150 --seeds 1,2` (add `--qty "QTY?\s*=?\s*(\d+)"` for files named `QT 2`); the pool replays and triples were throwaway scripts over `nestNFP` with `onImprovement`, as above.
