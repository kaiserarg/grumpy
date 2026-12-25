# Does Crosstie serve fewer stale facts?

Run it yourself, from the root of this repository:

```sh
pnpm --filter crosstie bench                 # the two public repositories below
pnpm --filter crosstie bench PATH [COMMIT]   # any repository on your disk. It works on a copy.
```

It took two and a half minutes on a busy four-core machine, and just under two minutes of that was processor time. The choice of questions is pseudo-random and the same every time: two runs gave the same tables, times aside.

## In short

Over 325 questions about values that are in the code (fastify and flask, pinned below):

- **Crosstie served no stale value as true.** Notes that aren't tied to code did in 57% to 74% of the questions. Notes committed with the code, the strongest of the simple ways, did in 20%.
- **It gave a sure and right answer less often than notes committed with the code: 73% against 79%.** Where someone wrote every change down, on older commits and side branches, those notes were right 97% to 99% of the time and Crosstie 88% to 91%. If your notes are always written and always committed, they are enough.
- **The difference is the change nobody noted.** There, committed notes were wrong in 58 of 65 questions. Crosstie marked 57 of 65 for checking and was sure in 6, rightly.
- **It doubts too much about names.** In 23 questions it asked to check something that was still right. All 23 are about what a function is called: the piece is tied to the whole function, so any edit inside puts it in doubt.
- **It costs more.** About 150 tokens an answer against 44, and about 140 ms against 1 or 2 on that busy machine.

On this repository itself (at `9fff72eeba`, 246 questions) there is little to win: its values hardly change. Crosstie and committed notes were right every time, but for one question where committed notes said nothing. Notes that aren't committed were wrong in 2% when read newest first, and in 21% by best match.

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
- **It says nothing about reverts**: one question in this run was about one. Tests cover them (`test/open.test.ts`, `test/standing.test.ts`).
- One change missed in four is a guess. With none missed, committed notes would do about as well or better.
- Pieces were written straight to the log, not through `remember`, which would also have marked what each one replaces.
- After the first run three rules changed, for all ways alike: `let` and `var` are no longer constants, generated files and flask's old `testsuite` folder are left out, and removed values are at most one question in six, where they had been half of all. The first two removed cases where Crosstie doubted or was wrong (of the 13 stale values it served as true in that run we looked at nine, and all were in that test folder, which had moved). The last one removed cases where it wins.

## The numbers

| Repository                 | Commit       | Commits | Values followed | Notes | Questions | Seconds |
| -------------------------- | ------------ | ------: | --------------: | ----: | --------: | ------: |
| github.com/fastify/fastify | `683453c473` |    4998 |              46 |   640 |       299 |     104 |
| github.com/pallets/flask   | `49943b5a94` |    5566 |              42 |   134 |       124 |      48 |

### All values that are in the code (325 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           |  82 (25%) |             241 (74%) |             0 (0%) |             0 (0%) | 2 (1%) |             265 (82%) |     72 |
| Notes, newest first                         | 133 (41%) |             185 (57%) |             0 (0%) |             0 (0%) | 7 (2%) |             260 (80%) |     49 |
| Slots, last value wins                      | 135 (42%) |             188 (58%) |             0 (0%) |             0 (0%) | 2 (1%) |             188 (58%) |     71 |
| Notes committed with the code, newest first | 256 (79%) |              66 (20%) |             0 (0%) |             0 (0%) | 3 (1%) |             239 (74%) |     44 |
| Crosstie, writer names no slot              | 236 (73%) |                0 (0%) |           87 (27%) |             0 (0%) | 2 (1%) |                0 (0%) |    207 |
| Crosstie                                    | 238 (73%) |                0 (0%) |           61 (19%) |            23 (7%) | 3 (1%) |                0 (0%) |    149 |

### At the tip (22 questions)

|                                             |    Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           |  3 (14%) |              19 (86%) |             0 (0%) |             0 (0%) | 0 (0%) |              19 (86%) |     68 |
| Notes, newest first                         | 19 (86%) |               3 (14%) |             0 (0%) |             0 (0%) | 0 (0%) |              19 (86%) |     53 |
| Slots, last value wins                      | 21 (95%) |                1 (5%) |             0 (0%) |             0 (0%) | 0 (0%) |                1 (5%) |     70 |
| Notes committed with the code, newest first | 19 (86%) |               3 (14%) |             0 (0%) |             0 (0%) | 0 (0%) |              19 (86%) |     53 |
| Crosstie, writer names no slot              | 19 (86%) |                0 (0%) |            3 (14%) |             0 (0%) | 0 (0%) |                0 (0%) |    246 |
| Crosstie                                    | 20 (91%) |                0 (0%) |             1 (5%) |             1 (5%) | 0 (0%) |                0 (0%) |    198 |

### On an older commit (115 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           |  28 (24%) |              87 (76%) |             0 (0%) |             0 (0%) | 0 (0%) |              96 (83%) |     72 |
| Notes, newest first                         |  55 (48%) |              59 (51%) |             0 (0%) |             0 (0%) | 1 (1%) |              95 (83%) |     50 |
| Slots, last value wins                      |  55 (48%) |              60 (52%) |             0 (0%) |             0 (0%) | 0 (0%) |              60 (52%) |     71 |
| Notes committed with the code, newest first | 111 (97%) |                4 (3%) |             0 (0%) |             0 (0%) | 0 (0%) |              87 (76%) |     46 |
| Crosstie, writer names no slot              |  97 (84%) |                0 (0%) |           18 (16%) |             0 (0%) | 0 (0%) |                0 (0%) |    202 |
| Crosstie                                    | 101 (88%) |                0 (0%) |             3 (3%) |           11 (10%) | 0 (0%) |                0 (0%) |    139 |

### On a side branch (122 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           |  45 (37%) |              77 (63%) |             0 (0%) |             0 (0%) | 0 (0%) |              92 (75%) |     71 |
| Notes, newest first                         |  53 (43%) |              68 (56%) |             0 (0%) |             0 (0%) | 1 (1%) |              91 (75%) |     49 |
| Slots, last value wins                      |  53 (43%) |              69 (57%) |             0 (0%) |             0 (0%) | 0 (0%) |              69 (57%) |     71 |
| Notes committed with the code, newest first | 121 (99%) |                1 (1%) |             0 (0%) |             0 (0%) | 0 (0%) |              75 (61%) |     42 |
| Crosstie, writer names no slot              | 107 (88%) |                0 (0%) |           15 (12%) |             0 (0%) | 0 (0%) |                0 (0%) |    208 |
| Crosstie                                    | 111 (91%) |                0 (0%) |             0 (0%) |            11 (9%) | 0 (0%) |                0 (0%) |    155 |

### After a revert nobody noted (1 question)

|                                             |  Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right |   Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -----: | --------------------: | -----------------: | -----------------: | -------: | --------------------: | -----: |
| Notes, best match                           | 0 (0%) |                0 (0%) |             0 (0%) |             0 (0%) | 1 (100%) |                0 (0%) |     91 |
| Notes, newest first                         | 0 (0%) |                0 (0%) |             0 (0%) |             0 (0%) | 1 (100%) |                0 (0%) |     12 |
| Slots, last value wins                      | 0 (0%) |                0 (0%) |             0 (0%) |             0 (0%) | 1 (100%) |                0 (0%) |     72 |
| Notes committed with the code, newest first | 0 (0%) |                0 (0%) |             0 (0%) |             0 (0%) | 1 (100%) |                0 (0%) |     12 |
| Crosstie, writer names no slot              | 0 (0%) |                0 (0%) |             0 (0%) |             0 (0%) | 1 (100%) |                0 (0%) |    254 |
| Crosstie                                    | 0 (0%) |                0 (0%) |             0 (0%) |             0 (0%) | 1 (100%) |                0 (0%) |    235 |

### After a change nobody noted (65 questions)

|                                             |    Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           |   6 (9%) |              58 (89%) |             0 (0%) |             0 (0%) | 1 (2%) |              58 (89%) |     74 |
| Notes, newest first                         |   6 (9%) |              55 (85%) |             0 (0%) |             0 (0%) | 4 (6%) |              55 (85%) |     44 |
| Slots, last value wins                      |   6 (9%) |              58 (89%) |             0 (0%) |             0 (0%) | 1 (2%) |              58 (89%) |     73 |
| Notes committed with the code, newest first |   5 (8%) |              58 (89%) |             0 (0%) |             0 (0%) | 2 (3%) |              58 (89%) |     41 |
| Crosstie, writer names no slot              | 13 (20%) |                0 (0%) |           51 (78%) |             0 (0%) | 1 (2%) |                0 (0%) |    201 |
| Crosstie                                    |   6 (9%) |                0 (0%) |           57 (88%) |             0 (0%) | 2 (3%) |                0 (0%) |    140 |

### Taken out of the code (98 questions)

|                                             |  Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -----: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 0 (0%) |              97 (99%) |             0 (0%) |             0 (0%) | 1 (1%) |              97 (99%) |     70 |
| Notes, newest first                         | 0 (0%) |              97 (99%) |             0 (0%) |             0 (0%) | 1 (1%) |              97 (99%) |     33 |
| Slots, last value wins                      | 0 (0%) |              97 (99%) |             0 (0%) |             0 (0%) | 1 (1%) |              97 (99%) |     69 |
| Notes committed with the code, newest first | 0 (0%) |              97 (99%) |             0 (0%) |             0 (0%) | 1 (1%) |              97 (99%) |     33 |
| Crosstie, writer names no slot              | 0 (0%) |                0 (0%) |           97 (99%) |             0 (0%) | 1 (1%) |                0 (0%) |    211 |
| Crosstie                                    | 0 (0%) |                0 (0%) |           97 (99%) |             0 (0%) | 1 (1%) |                0 (0%) |    177 |

### github.com/fastify/fastify, values that are in the code (240 questions)

|                                             |     Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | --------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           |  33 (14%) |             205 (85%) |             0 (0%) |             0 (0%) | 2 (1%) |             225 (94%) |     70 |
| Notes, newest first                         |  75 (31%) |             163 (68%) |             0 (0%) |             0 (0%) | 2 (1%) |             225 (94%) |     53 |
| Slots, last value wins                      |  77 (32%) |             161 (67%) |             0 (0%) |             0 (0%) | 2 (1%) |             161 (67%) |     69 |
| Notes committed with the code, newest first | 186 (78%) |              52 (22%) |             0 (0%) |             0 (0%) | 2 (1%) |             203 (85%) |     49 |
| Crosstie, writer names no slot              | 166 (69%) |                0 (0%) |           72 (30%) |             0 (0%) | 2 (1%) |                0 (0%) |    216 |
| Crosstie                                    | 170 (71%) |                0 (0%) |           47 (20%) |            20 (8%) | 3 (1%) |                0 (0%) |    142 |

### github.com/pallets/flask, values that are in the code (85 questions)

|                                             |    Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |
| ------------------------------------------- | -------: | --------------------: | -----------------: | -----------------: | -----: | --------------------: | -----: |
| Notes, best match                           | 49 (58%) |              36 (42%) |             0 (0%) |             0 (0%) | 0 (0%) |              40 (47%) |     76 |
| Notes, newest first                         | 58 (68%) |              22 (26%) |             0 (0%) |             0 (0%) | 5 (6%) |              35 (41%) |     36 |
| Slots, last value wins                      | 58 (68%) |              27 (32%) |             0 (0%) |             0 (0%) | 0 (0%) |              27 (32%) |     78 |
| Notes committed with the code, newest first | 70 (82%) |              14 (16%) |             0 (0%) |             0 (0%) | 1 (1%) |              36 (42%) |     31 |
| Crosstie, writer names no slot              | 70 (82%) |                0 (0%) |           15 (18%) |             0 (0%) | 0 (0%) |                0 (0%) |    182 |
| Crosstie                                    | 68 (80%) |                0 (0%) |           14 (16%) |             3 (4%) | 0 (0%) |                0 (0%) |    171 |

|                                             | Milliseconds per question |
| ------------------------------------------- | ------------------------: |
| Notes, best match                           |                       1.0 |
| Notes, newest first                         |                       0.9 |
| Slots, last value wins                      |                       0.5 |
| Notes committed with the code, newest first |                       1.6 |
| Crosstie, writer names no slot              |                     134.2 |
| Crosstie                                    |                     140.3 |
