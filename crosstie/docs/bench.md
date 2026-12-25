# Does Crosstie serve fewer stale facts?

Run it yourself, from the root of this repository:

```sh
pnpm --filter crosstie bench                 # the four public repositories below
pnpm --filter crosstie bench --seed WORD     # other questions about them
pnpm --filter crosstie bench PATH [COMMIT]   # any repository on your disk. It works on a copy.
```

It took three and a half minutes on a busy four-core machine. The choice of questions is pseudo-random and the same every time for the same seed. The numbers below are from `--seed fresh-82b`.

## In short

Over 863 questions about values that are in the code (fastify, flask, hono and click, pinned below):

- **Crosstie served no stale value as true.** Notes that aren't tied to code did in 45% to 56% of the questions, and notes committed with the code, the strongest of the simple ways, in 15%.
- **It gave a sure and right answer as often as notes committed with the code: 83% each.** Where someone wrote every change down, on older commits and side branches, those notes are still ahead: 96% and 98% against 94% and 96%. If your notes are always written and always committed, they are enough.
- **The difference is the change nobody noted.** There, committed notes were wrong in 109 of 141 questions. Crosstie marked 108 for checking and was sure in 30, rightly.
- **Of 192 values that were taken out of the code it served one as true.** hono moved a benchmark to another folder. Git calls that a rename, the constant in it is the same, and so the piece holds, but its sentence still names the old path. The replay doesn't read folders called `benchmarks`, so for it the value was gone. We count it as wrong. Crosstie did the same before the changes described below. Since this run, an answer about code that moved also says where it is now.
- **It costs more.** 150 tokens an answer against 38, and about 40 ms against 1 or 2 on that busy machine.

## What changed since the first version, and what it did

| The first version's 325 questions (fastify and flask) | Before | After | Committed notes |
| ----------------------------------------------------- | -----: | ----: | --------------: |
| Right                                                 |    238 |   245 |             256 |
| Wrong, as if true                                     |      0 |     0 |              66 |
| Doubted, was right                                    |     23 |    16 |               0 |
| Tokens                                                |    149 |   127 |              44 |

- A claim that only says what a function is called, where it is or what it takes is tied to its signature, not to its body. The 16 doubts that are left are such claims about functions whose parameters changed. We left it at that: a new signature can be another function under an old name.
- An answer doesn't repeat what the claim says already.
- The claims about functions here have a form that Crosstie's grammar for such claims knows ("The function known as X in P is called Y"). A writer who puts it another way gets the doubts back.
- Strings that got other quotes count as the same in JavaScript and Python. We added this after looking at doubts in click, in a run with another seed. That run (`--seed fresh-82`, before this rule) had 853 questions: 81% right against 83% for committed notes, none wrong, 34 doubted that were right, 173 tokens.

The rules were made on fastify and flask with the first questions. hono and click were chosen before any result on them was seen.

## How long it takes

`node crosstie/bench/speed.ts PATH` measures `recall` on a clone, with up to 300 pieces from its history. Milliseconds on the clock, and in brackets of processor time, git's included. The machine had four cores and three to four times as much to do, so the clock says more about the others:

|                                              | fastify, before | fastify, now | flask, before |  flask, now |
| -------------------------------------------- | --------------: | -----------: | ------------: | ----------: |
| First recall after a clone, nothing kept yet |     7264 (4954) |  3177 (2282) |   6707 (4600) | 4574 (3095) |
| First recall in a new process                |     5107 (4066) |    580 (338) |   3025 (2307) |   442 (364) |
| The same, after a new commit                 |     3857 (2881) |   1192 (678) |   3040 (2404) |  1091 (781) |
| Again                                        |       364 (231) |    266 (119) |     227 (143) |    205 (63) |
| On another commit, the median of five        |     3015 (2243) |    404 (224) |   2579 (1852) |   376 (188) |

We aimed at 100 ms for the first recall and 300 ms for another commit. The first is missed by far, the second narrowly on this machine. We haven't measured on a quiet one.

## What it does

1. It walks the whole history and takes values from the code by rule: constants at the top level, versions, ports, dependencies and engines, and functions that got another name but kept their text. Tests, examples, docs and generated files are left out. Up to 40 values of each kind that changed at least once are followed.
2. A writer without a model notes each new value on the commit where it appears: "MAX in lib/route.js is 100". It misses one change in four and never notes a revert or a removal. It isn't told about older notes.
3. Then every way of keeping notes gets the same question, "What is MAX in lib/route.js?", at the tip, on six older commits, on up to six commits of side branches and on up to six reverts. All notes of the whole history are there by then, as when you check out an old release today.

| Way                           | What it is                                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Notes, best match             | All notes in one file outside the repository, five found by BM25. Equal ones in the order they were written |
| Notes, newest first           | The same, and among those that match about as well, the newest first                                        |
| Slots, last value wins        | One value per subject, the last one written. The rule that MemStrata uses, not its code                     |
| Notes committed with the code | The notes file is in the repository, so it is branched, merged and reverted with it. Newest first           |
| Crosstie, no slot             | Pieces tied to the code. The writer doesn't name what the value is of                                       |
| Crosstie                      | The same, with a slot                                                                                       |

An answer counts by the first note about the subject. For Crosstie that is one that holds, if there is one. "A wrong one beside it" counts answers that also have a wrong value in them, as if true. "Doubted" is an answer marked `check` or `shaken`: the reader is told to look.

## What it doesn't show

- **The questions suit the design.** A value like this stands in the code it is tied to, so when it changes, the tie changes. No stale value served as true is what should come out, and the run shows only that the machinery does it on real histories. A claim that depends on code it isn't tied to goes stale without a sign, and this doesn't measure that.
- No model takes part. It doesn't show that agents write good pieces, tie them well, or work better with them.
- Whoever has the code can read these values there. They stand in for things that can't be read off so easily, because their truth can be checked by rule.
- **It says next to nothing about reverts**: five questions in this run were about one. Tests cover them (`test/open.test.ts`, `test/standing.test.ts`, `test/reality.test.ts`).
- One change missed in four is a guess. With none missed, committed notes would do better.
- Pieces were written straight to the log, not through `remember`, which would also have marked what each one replaces.
- After the very first run three rules of the replay changed, for all ways alike: `let` and `var` are no longer constants, generated files and flask's old `testsuite` folder are left out, and removed values are at most one question in six, where they had been half of all. The first two removed cases where Crosstie doubted or was wrong (of the 13 stale values it served as true in that run we looked at nine, and all were in that test folder, which had moved). The last one removed cases where it wins.

## The numbers

| Repository                 | Commit       | Commits | Values followed | Notes | Questions | Seconds |
| -------------------------- | ------------ | ------: | --------------: | ----: | --------: | ------: |
| github.com/fastify/fastify | `683453c473` |    4998 |              46 |   666 |       345 |      74 |
| github.com/pallets/flask   | `49943b5a94` |    5566 |              42 |   152 |       119 |      36 |
| github.com/honojs/hono     | `4e045df87f` |    3089 |              91 |   534 |       380 |      66 |
| github.com/pallets/click   | `433aba86a6` |    3441 |              66 |   174 |       211 |      28 |

### All values that are in the code (863 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right |  Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | ------: | --------------------: | -----: |
| Notes, best match                           | 382 (44%) |             481 (56%) |             0 (0%) |             0 (0%) |  0 (0%) |             572 (66%) |     74 |
| Notes, newest first                         | 450 (52%) |             392 (45%) |             0 (0%) |             0 (0%) | 21 (2%) |             551 (64%) |     45 |
| Slots, last value wins                      | 454 (53%) |             409 (47%) |             0 (0%) |             0 (0%) |  0 (0%) |             409 (47%) |     73 |
| Notes committed with the code, newest first | 718 (83%) |             127 (15%) |             0 (0%) |             0 (0%) | 18 (2%) |             467 (54%) |     38 |
| Crosstie, writer names no slot              | 713 (83%) |                0 (0%) |          139 (16%) |             5 (1%) |  6 (1%) |                0 (0%) |    192 |
| Crosstie                                    | 715 (83%) |                0 (0%) |          118 (14%) |            23 (3%) |  7 (1%) |                0 (0%) |    150 |

### At the tip (57 questions)

|                                             |    Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 15 (26%) |              42 (74%) |             0 (0%) |             0 (0%) | 0 (0%) |              43 (75%) |     69 |
| Notes, newest first                         | 53 (93%) |                4 (7%) |             0 (0%) |             0 (0%) | 0 (0%) |              43 (75%) |     47 |
| Slots, last value wins                      | 56 (98%) |                1 (2%) |             0 (0%) |             0 (0%) | 0 (0%) |                1 (2%) |     69 |
| Notes committed with the code, newest first | 53 (93%) |                4 (7%) |             0 (0%) |             0 (0%) | 0 (0%) |              43 (75%) |     47 |
| Crosstie, writer names no slot              | 54 (95%) |                0 (0%) |             3 (5%) |             0 (0%) | 0 (0%) |                0 (0%) |    230 |
| Crosstie                                    | 55 (96%) |                0 (0%) |             1 (2%) |             1 (2%) | 0 (0%) |                0 (0%) |    179 |

### On an older commit (315 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 150 (48%) |             165 (52%) |             0 (0%) |             0 (0%) | 0 (0%) |             207 (66%) |     74 |
| Notes, newest first                         | 172 (55%) |             135 (43%) |             0 (0%) |             0 (0%) | 8 (3%) |             199 (63%) |     46 |
| Slots, last value wins                      | 173 (55%) |             142 (45%) |             0 (0%) |             0 (0%) | 0 (0%) |             142 (45%) |     73 |
| Notes committed with the code, newest first | 301 (96%) |               10 (3%) |             0 (0%) |             0 (0%) | 4 (1%) |             162 (51%) |     38 |
| Crosstie, writer names no slot              | 299 (95%) |                0 (0%) |            13 (4%) |             3 (1%) | 0 (0%) |                0 (0%) |    187 |
| Crosstie                                    | 297 (94%) |                0 (0%) |             7 (2%) |            11 (3%) | 0 (0%) |                0 (0%) |    149 |

### On a side branch (345 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 196 (57%) |             149 (43%) |             0 (0%) |             0 (0%) | 0 (0%) |             197 (57%) |     74 |
| Notes, newest first                         | 199 (58%) |             140 (41%) |             0 (0%) |             0 (0%) | 6 (2%) |             191 (55%) |     41 |
| Slots, last value wins                      | 199 (58%) |             146 (42%) |             0 (0%) |             0 (0%) | 0 (0%) |             146 (42%) |     74 |
| Notes committed with the code, newest first | 339 (98%) |                4 (1%) |             0 (0%) |             0 (0%) | 2 (1%) |             146 (42%) |     33 |
| Crosstie, writer names no slot              | 328 (95%) |                0 (0%) |            15 (4%) |             2 (1%) | 0 (0%) |                0 (0%) |    182 |
| Crosstie                                    | 331 (96%) |                0 (0%) |             2 (1%) |            11 (3%) | 1 (0%) |                0 (0%) |    146 |

### After a revert nobody noted (5 questions)

|                                             |   Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right |  Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | ------: | --------------------: | -----------------: | -----------------: | ------: | --------------------: | -----: |
| Notes, best match                           | 2 (40%) |               3 (60%) |             0 (0%) |             0 (0%) |  0 (0%) |               3 (60%) |     92 |
| Notes, newest first                         | 2 (40%) |               3 (60%) |             0 (0%) |             0 (0%) |  0 (0%) |               3 (60%) |     56 |
| Slots, last value wins                      | 2 (40%) |               3 (60%) |             0 (0%) |             0 (0%) |  0 (0%) |               3 (60%) |     87 |
| Notes committed with the code, newest first | 2 (40%) |                0 (0%) |             0 (0%) |             0 (0%) | 3 (60%) |                0 (0%) |     29 |
| Crosstie, writer names no slot              | 2 (40%) |                0 (0%) |             0 (0%) |             0 (0%) | 3 (60%) |                0 (0%) |    257 |
| Crosstie                                    | 2 (40%) |                0 (0%) |             0 (0%) |             0 (0%) | 3 (60%) |                0 (0%) |    193 |

### After a change nobody noted (141 questions)

|                                             |    Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 19 (13%) |             122 (87%) |             0 (0%) |             0 (0%) | 0 (0%) |             122 (87%) |     72 |
| Notes, newest first                         | 24 (17%) |             110 (78%) |             0 (0%) |             0 (0%) | 7 (5%) |             115 (82%) |     51 |
| Slots, last value wins                      | 24 (17%) |             117 (83%) |             0 (0%) |             0 (0%) | 0 (0%) |             117 (83%) |     73 |
| Notes committed with the code, newest first | 23 (16%) |             109 (77%) |             0 (0%) |             0 (0%) | 9 (6%) |             116 (82%) |     44 |
| Crosstie, writer names no slot              | 30 (21%) |                0 (0%) |          108 (77%) |             0 (0%) | 3 (2%) |                0 (0%) |    210 |
| Crosstie                                    | 30 (21%) |                0 (0%) |          108 (77%) |             0 (0%) | 3 (2%) |                0 (0%) |    151 |

### Taken out of the code (192 questions)

|                                             |  Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -----: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 0 (0%) |            192 (100%) |             0 (0%) |             0 (0%) | 0 (0%) |            192 (100%) |     73 |
| Notes, newest first                         | 0 (0%) |             191 (99%) |             0 (0%) |             0 (0%) | 1 (1%) |             191 (99%) |     29 |
| Slots, last value wins                      | 0 (0%) |            192 (100%) |             0 (0%) |             0 (0%) | 0 (0%) |            192 (100%) |     72 |
| Notes committed with the code, newest first | 0 (0%) |             190 (99%) |             0 (0%) |             0 (0%) | 2 (1%) |             190 (99%) |     28 |
| Crosstie, writer names no slot              | 0 (0%) |                1 (1%) |          189 (98%) |             0 (0%) | 2 (1%) |                1 (1%) |    166 |
| Crosstie                                    | 0 (0%) |                1 (1%) |          190 (99%) |             0 (0%) | 1 (1%) |                1 (1%) |    147 |

### github.com/fastify/fastify, values that are in the code (287 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           |  43 (15%) |             244 (85%) |             0 (0%) |             0 (0%) | 0 (0%) |             272 (95%) |     72 |
| Notes, newest first                         |  93 (32%) |             194 (68%) |             0 (0%) |             0 (0%) | 0 (0%) |             272 (95%) |     58 |
| Slots, last value wins                      |  95 (33%) |             192 (67%) |             0 (0%) |             0 (0%) | 0 (0%) |             192 (67%) |     72 |
| Notes committed with the code, newest first | 215 (75%) |              68 (24%) |             0 (0%) |             0 (0%) | 4 (1%) |             240 (84%) |     50 |
| Crosstie, writer names no slot              | 200 (70%) |                0 (0%) |           83 (29%) |             0 (0%) | 4 (1%) |                0 (0%) |    194 |
| Crosstie                                    | 203 (71%) |                0 (0%) |           62 (22%) |            18 (6%) | 4 (1%) |                0 (0%) |    102 |

### github.com/pallets/flask, values that are in the code (84 questions)

|                                             |    Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 49 (58%) |              35 (42%) |             0 (0%) |             0 (0%) | 0 (0%) |              37 (44%) |     80 |
| Notes, newest first                         | 66 (79%) |              12 (14%) |             0 (0%) |             0 (0%) | 6 (7%) |              31 (37%) |     36 |
| Slots, last value wins                      | 66 (79%) |              18 (21%) |             0 (0%) |             0 (0%) | 0 (0%) |              18 (21%) |     81 |
| Notes committed with the code, newest first | 74 (88%) |                7 (8%) |             0 (0%) |             0 (0%) | 3 (4%) |              35 (42%) |     32 |
| Crosstie, writer names no slot              | 79 (94%) |                0 (0%) |             5 (6%) |             0 (0%) | 0 (0%) |                0 (0%) |    143 |
| Crosstie                                    | 78 (93%) |                0 (0%) |             6 (7%) |             0 (0%) | 0 (0%) |                0 (0%) |    116 |

### github.com/honojs/hono, values that are in the code (313 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right |  Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | ------: | --------------------: | -----: |
| Notes, best match                           | 148 (47%) |             165 (53%) |             0 (0%) |             0 (0%) |  0 (0%) |             224 (72%) |     76 |
| Notes, newest first                         | 136 (43%) |             166 (53%) |             0 (0%) |             0 (0%) | 11 (4%) |             213 (68%) |     43 |
| Slots, last value wins                      | 138 (44%) |             175 (56%) |             0 (0%) |             0 (0%) |  0 (0%) |             175 (56%) |     74 |
| Notes committed with the code, newest first | 262 (84%) |              40 (13%) |             0 (0%) |             0 (0%) | 11 (4%) |             155 (50%) |     33 |
| Crosstie, writer names no slot              | 267 (85%) |                0 (0%) |           44 (14%) |             0 (0%) |  2 (1%) |                0 (0%) |    231 |
| Crosstie                                    | 271 (87%) |                0 (0%) |           39 (12%) |             0 (0%) |  3 (1%) |                0 (0%) |    218 |

### github.com/pallets/click, values that are in the code (179 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 142 (79%) |              37 (21%) |             0 (0%) |             0 (0%) | 0 (0%) |              39 (22%) |     70 |
| Notes, newest first                         | 155 (87%) |              20 (11%) |             0 (0%) |             0 (0%) | 4 (2%) |              35 (20%) |     31 |
| Slots, last value wins                      | 155 (87%) |              24 (13%) |             0 (0%) |             0 (0%) | 0 (0%) |              24 (13%) |     70 |
| Notes committed with the code, newest first | 167 (93%) |               12 (7%) |             0 (0%) |             0 (0%) | 0 (0%) |              37 (21%) |     28 |
| Crosstie, writer names no slot              | 167 (93%) |                0 (0%) |             7 (4%) |             5 (3%) | 0 (0%) |                0 (0%) |    141 |
| Crosstie                                    | 163 (91%) |                0 (0%) |            11 (6%) |             5 (3%) | 0 (0%) |                0 (0%) |    126 |

|                                             | Milliseconds per question |
| ------------------------------------------- | ------------------------: |
| Notes, best match                           |                       1.3 |
| Notes, newest first                         |                       1.2 |
| Slots, last value wins                      |                       0.5 |
| Notes committed with the code, newest first |                       1.5 |
| Crosstie, writer names no slot              |                      43.4 |
| Crosstie                                    |                      39.5 |
