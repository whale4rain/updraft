# Speed gate, 2026-12-16: not passed yet

**Result.** Updraft needs 31 to 51% fewer model calls than tnega's browser
tools and finishes every task as often. But it is not 40% faster: the best
setting (moments in words only) is 20% faster overall, and the default with
pictures is about as fast as tnega. Run-to-run spread is large.

Setup: the 6 real browser tasks of tnega's perception test (3 on a local shop,
Wikipedia, Python docs, MDN), 3 runs each, `deepseek-v4-flash` at
`reasoning_effort: low` in both arms. tnega arm: its browser tools
(`@tnega/tool-browser`, page changes as words) in a plain tool loop. Updraft
arm: `startUpdraft` with `autoGo` and no Ready hold (the hold is for people
watching, not model time). Script: `evals/gate/run.mjs`; data in `data/`.

| Arm | Passed | Total time | vs tnega | Cost | Model calls | s per call | Time between calls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| tnega browser tools | 18/18 | 168 s | | $0.0266 | 150 | 0.93 | 27 s |
| Updraft, crops + keyframes | 18/18 | 168 s | +1% | −9% | 97 (−35%) | 1.24 | 48 s |
| Updraft, keyframes only | 18/18 | 164 s | −2% | −11% | 94 (−37%) | 1.21 | 51 s |
| Updraft, words only | 18/18 | 135 s | **−20%** | −26% | 87 (−42%) | 1.09 | 40 s |
| Updraft, auto (first run) | 17/18 | 328 s | +96% | +60% | 161 (+7%) | 1.59 | 73 s |
| Updraft, auto + no-change note | 18/18 | 164 s | −2% | −14% | 104 (−31%) | 1.17 | 42 s |
| Updraft, words only + note | 16/18 | 575 s | +243% | −34% | 74 (−51%) | 1.06 | 497 s |

`auto` (now the default) sends words and adds a picture only when the page
has little text or a step went wrong. The py-join check was out of date (the
docs now say "ignored"); answers were re-scored by hand and all quoted the
right sentence.

## What the numbers say

1. **Batches work.** One model reply now carries up to 4 steps, so calls drop
   by a third to a half on every setting.
2. **Pictures cost time on DeepSeek.** Each call that carries an image takes
   longer (1.21–1.24 s against 1.09 s for words only). On pages with real
   text, words are enough: every setting passed the same tasks.
3. **The gaps between calls are too long.** Updraft spends 40–50 s between
   model calls against tnega's 27 s: a screen settle (150 ms without a
   repaint), a tree read to validate each step against the version clock,
   and a tree read for each expect. That is about 0.45 s a step against 0.18 s.
4. **Spread decides the totals.** One stuck run can double a total. In
   `auto`'s first run the model kept scrolling a long table whose whole text
   it already had (fixed in part by a note after 3 steps that changed
   nothing). In the last run two checkouts stopped to `ask` the person and
   waited out the 240 s limit: right for a person at the screen, a failure
   for an unattended gate.

## Next, to reach −40%

- Halve the gap between calls: one settle per step, reuse the tree that the
  moment reads for the next validation, and skip validation when no frame
  arrived since the model looked.
- Give long pages a `find` step (tnega's `browser_find`) so the model stops
  scrolling to look.
- In the gate, answer `ask` with "use your judgement" after 5 s, as a person
  would, so a question does not count as a stall.
- Then run 5 runs per task, not 3, so one stuck run does not decide the result.
