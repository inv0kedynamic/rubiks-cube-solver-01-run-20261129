# Rubik's Cube Solver

A solver for make.fun's **rubiks-cube-solver-01** bounty ("Build the best
Rubik's Cube solver", $175). The program is `main.ts` (Node 22, standard
library only): it reads every instance under `/input` (`<id>/cube.txt`, a
54-letter Kociemba facelet string) and writes `<id>/solution.txt` under
`/output`, in the half-turn metric.

## Why it beats the house baseline

The instances are 16–18 move scrambles, so an optimal solution never
exceeds 18 moves — but the house baseline (two-phase 1.0.0, cubejs-style)
stops at its *first* solution of up to 22 moves. This entry keeps searching:

1. **Floor.** A Kociemba two-phase search (phase-1 coordinates
   twist/flip/slice with joint pruning tables; phase-2 coordinates
   corner permutation, UD-edge permutation and slice permutation with
   joint pruning tables) finds a first solution of at most ~22 moves, so
   every instance is always answered.
2. **Deepening.** Under a fixed node budget, the solver enumerates
   phase-1 entries into the phase-2 subgroup length by length (from the
   phase-1 lower bound up to bound + 6). At each subgroup state it solves
   phase 2 with a depth-limited IDA* over the subgroup pruning tables —
   first at the state's own lower-bound depths, then up to the depth that
   would beat the incumbent — and keeps the shortest total found. Typical
   results are 19–21 moves, and shorter whenever the decomposition allows
   (the practice set's i001 solves in 16).

All pruning tables are exact BFS distances over their coordinate spaces,
rebuilt deterministically from the move definitions on every run (about a
second); no table ships in the repository and nothing is read from the
network, the environment, or the clock.

## Determinism

The grader runs the program twice and requires byte-identical output.
Every search budget here is a **node count**, never a wall-clock reading,
and the budget is shared across the set by counts alone (each instance
gets an equal share of what remains), so the two runs explore exactly the
same trees and write exactly the same files. Total work is sized to fit
the 60-second wall with a wide margin (≈35 s locally for a set of ten,
table generation included).

## Measured results

On the kit's practice set (pars 14–16), scored with the kit's own scorer:

| entry | score (of 1,000,000) | passed |
| --- | ---: | --- |
| this solver | **666,433** | 1 |
| house baseline two-phase 1.0.0 | 564,967 | 1 |

Solution lengths on the practice set: 16, 20, 19, 21, 19, 20, 20, 19, 20,
20 (mean 19.4). On two further self-drawn sets built with the generator's
own scramble rule, the solver answered all 20 cubes with scores of
737,238 and 743,754.

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Licence

MIT — see `LICENSE`. The cubie conventions and facelet order are Herbert
Kociemba's, as the competition kit's `generator/subject/cube.mjs` defines
them; the solver code here is an independent implementation.
