# Pocket ecosystem

A browser game for day 22 of [Advent of AI Slop](https://advent-of-slop.quesma.com). Four people live in a sealed
glass dome on Mars, and the rescue ship lands in 500 sols. A run takes about two minutes, plus pauses.

![The dome during a meteorite leak, with live flows of oxygen and CO2](public/preview.png)

It is built on what happened in Biosphere 2, sealed in 1991. Microbes in the rich soil used up the oxygen. Bare concrete
absorbed the CO2 they gave off, which hid the cause. Here every flow is on screen.

## How to play

- **Six dials:** lamps, potatoes or soybeans, CO2 scrubber, electrolysis, rations, compost. Each one costs something.
- **Five jobs, one at a time:** dust the panels, patch a leak, seal the concrete, release reserve oxygen, clear blight.
- **Events:** dust storms, cold snaps, lamp failures and blight are forecast. Meteorites are not.
- **Every dome differs:** its number sets the soil, the sunlight and the events. `#dome=42` in the address opens dome 42.
- **To start:** read whether the soil is active and set electrolysis to match. Keep CO2 down with the
  scrubber. Cut the lamps before a storm. Add compost only when the crops lack nutrients.
- Space pauses. Dials work while paused. Drag to turn the dome.

## Difficulty, measured

`pnpm simulate` plays domes 1 to 1,000 with rule-based players, who see the same warning levels as a person.

| Player | Wins | Mean sols survived | Mean survivors |
|---|---|---|---|
| Does nothing | 0.0% | 189 | 0.0 |
| Best fixed dials found, all jobs done, concrete sealed | 13.1% | 270 | 0.4 |
| Best fixed dials found, all jobs done, concrete left bare | 13.6% | 269 | 0.4 |
| Careful first-timer: one dial at a time, 3 to 5 seconds late | 43.7% | 412 | 1.5 |
| Expert: reads the flows and prepares for the forecast | 91.9% | 486 | 3.5 |

A win means that at least one person is alive on sol 500. These are programs, not people: no group of human players was
measured. The game was tuned partly on domes 1 to 500, so they are not a fully independent sample.

## The model

The simulation keeps mass balances for O2, CO2 and nitrogen, a closed carbon ledger, and stocks of heat, power, water,
nutrients and food. It steps every 0.1 sol. The tests check that no gas or carbon appears or vanishes.

Its 128 main parameters are 44 taken from sources and 84 of our own choice or estimate, each with a reason. "How it works"
in the game lists them, from [`src/sim/params.ts`](src/sim/params.ts). Damage rates, event lengths and job times are also
our own choices. They are in `crew.ts`, `events.ts` and `index.ts` next to it. The warning levels are in
[`src/sim/levels.ts`](src/sim/levels.ts), shared by the simulation, the gauges and the measured players.

### Limits

- **It is a game, not a forecast.** The tuned values set the difficulty. Do not cite them.
- Some of them carry much weight without a source: soil activity from dome to dome, how well sealing works, heat loss
  through the glass, the chance of fire, and how fast bad air or hunger damages health.
- Storms are milder than the worst real one: up to 65% of sunlight lost, against 97% in 2018. Meteorite hits are far
  more frequent than in reality.
- Sealing the concrete is optional. Bare concrete works as a free scrubber, and with fixed dials the win rate is about the
  same either way. Seal it when the crops run short of CO2; sealed too early, CO2 can poison the crew.
- In Biosphere 2 the crops were never short of CO2. Here they can be, because the dome is small and the scrubber strong.
- Day and night are averaged, humidity is left out, water is a single stock, and the air is fully mixed.
- After two bad leaks so much nitrogen is gone that the safe range for oxygen gets very narrow: enough to breathe is
  close to enough to burn.

## Sources

No external pictures, models or sounds: the 3D scene is generated in code. The font is
[Archivo](https://fontsource.org/fonts/archivo), and the scene uses [three.js](https://threejs.org).

- **Biosphere 2:** [Severinghaus and others 1994](https://doi.org/10.1029/94EO00285) on the lost oxygen,
  [Broecker 1996](https://www.geosociety.org/gsatoday/archive/6/7/pdf/i1052-5173-6-7-sci.pdf) on soil and concrete,
  [Nelson and others 1994](https://ecotechnics.edu/wp-content/uploads/2026/06/6ASR-Bio-2-atmospheric-dynamics-1994.pdf)
  on the air and the leak rate,
  [Weyer and others 2000](https://simoc.space/wp-content/uploads/2018/09/BIOSPHERE2_Energy_metabolism.pdf) and
  [Walford and others 1992](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC50586/) and
  [2002](https://doi.org/10.1093/gerona/57.6.b211) on the crew,
  [Wikipedia](https://en.wikipedia.org/wiki/Biosphere_2) for the dates.
- **Crew:** [NASA life support values, BVAD 2022](https://ntrs.nasa.gov/api/citations/20210024855/downloads/BVAD_2.15.22-final.pdf),
  [NASA-STD-3001](https://standards.nasa.gov/system/files/tmp/NASA-STD-3001%20Vol%202%20Rev%20F.pdf),
  [US EPA on CO2](https://www.epa.gov/sites/production/files/2015-06/documents/co2report.pdf),
  [Rand and others 2003](https://pubmed.ncbi.nlm.nih.gov/12499330/) on protein.
- **Crops and food:** NASA BVAD again,
  [Corey 1990](https://ntrs.nasa.gov/api/citations/19910010713/downloads/19910010713.pdf) on soybeans,
  [Tibbitts and others 1994](https://ntrs.nasa.gov/api/citations/19950005536/downloads/19950005536.pdf) on potatoes,
  USDA on [potatoes](https://fdc.nal.usda.gov/food-details/170026/nutrients) and
  [soybeans](https://fdc.nal.usda.gov/food-details/174270/nutrients).
- **Mars and machines:** [Appelbaum and Flood 1989](https://ntrs.nasa.gov/api/citations/19890018252/downloads/19890018252.pdf)
  on sunlight, [Lorenz and others 2021](https://doi.org/10.1016/j.pss.2021.105337) on dust (abstract only),
  [Kusuma and others 2020](https://pmc.ncbi.nlm.nih.gov/articles/PMC7105460/) on LED lamps,
  [Perry and others 1997](https://ntrs.nasa.gov/api/citations/19970034574/downloads/19970034574.pdf) on the scrubber,
  [NASA 2008](https://ntrs.nasa.gov/api/citations/20080036243/downloads/20080036243.pdf) on electrolysis.

## How it was made

Built by Claude Code with Claude Opus 5.6. An interview fixed the design, then a workflow of nine agents did the work: three
researchers, three builders (simulation, 3D scene, interface), one integrator and two reviewers (science and playtest). The
main session fixed what the reviewers found.

Tokens: 1.58 million for the nine agents, as reported by the workflow. The main session is not counted.

## Commands

```sh
pnpm install
pnpm dev        # http://localhost:5173/
pnpm test
pnpm simulate   # the table above, about 80 seconds
pnpm build
```

More for contributors and their agents: [AGENTS.md](AGENTS.md).
