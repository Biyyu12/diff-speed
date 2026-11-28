# Diff Speed — a faster makefun-diff 1.0.0 drop-in

Entry for the make.fun competition **[Diff Speed (diff-speed-01-run-20261126)](https://make.fun/c/diff-speed-01-run-20261126)** — "Diff two texts faster".

![Competition](https://make.fun/badge/diff-speed-01-run-20261126.svg)
![Rank](https://make.fun/badge/diff-speed-01-run-20261126/Biyyu12/diff-speed/rank.svg)
![Reward](https://make.fun/badge/diff-speed-01-run-20261126/Biyyu12/diff-speed/reward.svg)

## What this is

A dependency-free, drop-in replacement for make.fun's own makefun-diff 1.0.0
that returns exactly the same patch for every input, in less CPU time.

- `main.ts` — the competition's official driver, unchanged. It reads every
  case from `/input/cases.json`, answers each one alone with `run()` from
  `solve.js`, and writes `/output/answers.json`.
- `solve.js` — the fast implementation: an ES module exporting `run(input)`,
  which returns makefun-diff's patch of the input `{ old, new }` as one JSON
  string.

## How solve.js works

- Both texts are split into lines with an `indexOf('\n')` scan (a line is cut
  after every `\n`; a `\r` stays part of its line; a trailing line without a
  newline is still a line).
- Common prefix and suffix are trimmed first; the remaining middle segments
  are interned to integer ids and diffed with a Myers greedy search over
  typed arrays — furthest-x per diagonal, deletion preferred on ties, snakes
  followed fully, exactly matching makefun-diff 1.0.0's edit script.
- The patch is assembled in the official format: the `makefun-diff/1` header
  line, hunks with up to 3 context lines (runs at most 6 kept lines apart
  share a hunk), deletions before insertions within a run, and a `%` line
  after any line whose text ends without a newline.

Verified byte-for-byte identical to the official oracle on all four practice
cases at full grading scale (21k–31k lines per text).

Competition page: https://make.fun/c/diff-speed-01-run-20261126

## License

MIT — see [LICENSE](LICENSE).
