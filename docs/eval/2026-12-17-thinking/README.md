# Thinking on or off, 2026-12-17

**Result.** On DeepSeek Flash, thinking was on: every call sent
`reasoning_effort: low`. Turning it off (`thinking: { type: disabled }`)
makes each call about 12% faster (1.11 s against 1.26 s). Every task still
passes (18/18). Whole tasks finish in about the same time, because without
thinking the model takes a few more steps in some runs. Updraft now runs
with thinking off. `UPDRAFT_THINKING=low` turns it back on.

The run reports also show where the time goes: about three quarters is the
model. To get faster, Updraft needs fewer model calls and smaller requests.
Skipping the reasoning alone won't do it.

Setup: the speed gate of 2026-12-16 (`evals/gate/run.mjs`): 6 real browser
tasks, 3 runs each, `deepseek-v4-flash`, `autoGo`, no Ready hold, the default
`auto` pictures. `THINKING=off|low` picks the arm, and `REPORT_DIR` writes one
run report per task (`@updraft/report`). Data is in `data/`, and the off
arm's 18 reports are in `data/reports/`.

| Arm | Passed | Total | Mean | Median | Model calls | s per call | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Thinking off | 18/18 | 153 s | 8.5 s | 8.6 s | 98 | **1.11** | $0.0194 |
| Thinking low | 18/18 | 143 s | 7.9 s | 6.4 s | 83 | 1.26 | $0.0192 |
| Thinking low, again, with the still-tree check | 18/18 | 176 s | 9.8 s | 9.9 s | 105 | 1.26 | $0.0212 |

The two runs of thinking low differ by 33 s, more than the gap between the
arms. That spread comes from the model choosing different paths, not from
the settings.

## Where the time went (summed over the 18 reports of each arm)

| Arm | Model | Seeing the screen | Steps | Reading again before a step | Holds | Expects |
| --- | --- | --- | --- | --- | --- | --- |
| Thinking off | 109 s (72%) | 21 s (14%) | 16 s (10%) | | 3 s (2%) | 1 s (1%) |
| Thinking low | 104 s (74%) | 14 s (10%) | 16 s (11%) | | 2 s (2%) | 3 s (2%) |
| Thinking low, still-tree check | 132 s (75%) | 18 s (10%) | 17 s (10%) | 2 s (1%) | 3 s (2%) | 3 s (2%) |

The still-tree check reuses the moment's tree when no new video frame came
in. In a browser it saves little (2 s of reads were left), because a browser
tree read is fast. On a desktop it matters more, where each read goes
through cua-driver with a screenshot. The desktop reports will show by how
much.

## What to try next

1. Fewer calls per task: the model looked at the screen right after steps
   whose result the next moment already showed. The prompt now says not to.
2. Smaller requests: the prefix is cached (about 85% of input tokens hit the
   cache), so the remaining cost is the moment text and pictures of each step.
3. Read the desktop reports from a real Mac. That is where the screen read
   and the driver's input could take longer than they do here.
