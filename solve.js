// solve.js — fast implementation of the makefun-diff 1.0.0 spec.
//
// Round-3 design (see README "Round 3" for the measurements behind it).
// Per call (no state is kept between calls):
//   - split both texts into lines with an indexOf scan (native search
//     for "\n"); a line keeps its trailing "\n", except possibly the
//     last one, and "" has no lines — exactly the spec's line model;
//   - trim the common prefix/suffix by direct string comparison on
//     the raw line arrays, BEFORE anything else: in realistic cases
//     the differing middle is far smaller than the full texts;
//   - intern ONLY the middle segments to integer ids (one shared Map
//     for both sides) and run Myers's greedy search on Int32Arrays of
//     ids: at the real grading scale (21k–31k lines, edit distance
//     ~3.5–4k, ~7M search cells per case) the search is ~97% of the
//     CPU and every cell ends in a line comparison, so integer
//     compares beat string equality there — the opposite of the
//     small-case regime round 2 measured, where interning was dropped;
//   - the backtrack trace is one Int32Array per search row
//     (row d holds diagonals -d..d in 2d+1 entries), allocated as the
//     search reaches that depth. Round 2's single flat triangular
//     buffer (row d at offset d*d in a (D+1)^2 array, grown by
//     doubling) cost far more than the stores themselves: a ~67 MB
//     footprint with growth copies and cold pages. Per-row arrays
//     measured ~25% faster on the forward search;
//   - backtrack with the spec's tie-break: on an equal furthest-x,
//     the DELETION candidate wins.
//
// The diff core here is independent of reference.js. Patch formatting
// (formatPatch below) is inlined into this file so solve.js stays a
// single self-contained, dependency-free module, as the entry layout
// requires; it is byte-for-byte the formatter shared with reference.js
// via format.js during development.

function formatPatch(oldLines, newLines, ops) {
  const n = oldLines.length;
  const m = newLines.length;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < ops.length; i++) {
    if (ops[i] === 1) deleted++;
    else if (ops[i] === 2) inserted++;
  }

  // Positions (old/new lines consumed) before each op index.
  const oldBefore = new Array(ops.length + 1);
  const newBefore = new Array(ops.length + 1);
  oldBefore[0] = 0;
  newBefore[0] = 0;
  for (let i = 0; i < ops.length; i++) {
    oldBefore[i + 1] = oldBefore[i] + (ops[i] === 2 ? 0 : 1);
    newBefore[i + 1] = newBefore[i] + (ops[i] === 1 ? 0 : 1);
  }

  // Build hunks: groups of changes with up to 3 kept lines of context,
  // merging two change runs when they are at most 6 kept lines apart.
  const hunks = []; // [startOpIdx, endOpIdxExclusive)
  let i = 0;
  while (i < ops.length) {
    // Skip keeps until the next change.
    if (ops[i] === 0) { i++; continue; }
    const firstChange = i;
    let lastChange = i;
    // Extend over changes whose gap of keeps is <= 6.
    let j = i + 1;
    while (j < ops.length) {
      if (ops[j] !== 0) {
        if (j - lastChange - 1 > 6) break;
        lastChange = j;
      }
      j++;
    }
    // Context: up to 3 keeps before firstChange, up to 3 after lastChange.
    let start = firstChange;
    let ctx = 0;
    while (start > 0 && ops[start - 1] === 0 && ctx < 3) { start--; ctx++; }
    let end = lastChange + 1;
    ctx = 0;
    while (end < ops.length && ops[end] === 0 && ctx < 3) { end++; ctx++; }
    hunks.push([start, end]);
    i = end;
  }

  const parts = [];
  parts.push(`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`);
  for (const [start, end] of hunks) {
    const os = oldBefore[start] + 1;
    const ol = oldBefore[end] - oldBefore[start];
    const ns = newBefore[start] + 1;
    const nl = newBefore[end] - newBefore[start];
    parts.push(`@ ${os} ${ol} ${ns} ${nl}\n`);
    let oi = oldBefore[start];
    let ni = newBefore[start];
    // Within a run of changes (no kept line between), the patch lists
    // all deletions before all insertions, whatever order the edit
    // script produced them in. Buffer each run and flush del-then-ins.
    let pendingDel = [];
    let pendingIns = [];
    const emitLine = (prefix, line) => {
      if (line.endsWith('\n')) parts.push(prefix + line);
      else parts.push(prefix + line + '\n%\n');
    };
    const flushRun = () => {
      for (const line of pendingDel) emitLine('-', line);
      for (const line of pendingIns) emitLine('+', line);
      pendingDel = [];
      pendingIns = [];
    };
    for (let k = start; k < end; k++) {
      const op = ops[k];
      if (op === 0) {
        flushRun();
        emitLine('=', oldLines[oi++]);
        ni++;
      } else if (op === 1) {
        pendingDel.push(oldLines[oi++]);
      } else {
        pendingIns.push(newLines[ni++]);
      }
    }
    flushRun();
  }
  return parts.join('');
}

function splitLines(text) {
  const lines = [];
  let start = 0;
  let idx;
  while ((idx = text.indexOf('\n', start)) !== -1) {
    lines.push(text.slice(start, idx + 1));
    start = idx + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

// Myers over id arrays A[0..n) vs B[0..m). Returns an ops array
// (0 keep, 1 delete, 2 insert) for the segment. The edit script is
// exactly the one the plain greedy furthest-x search with the
// deletion tie-break produces; only the representation changed.
function myersIds(A, n, B, m) {
  if (n === 0) return new Array(m).fill(2);
  if (m === 0) return new Array(n).fill(1);

  const max = n + m;
  const offset = max;
  const width = 2 * max + 1;
  let v = new Int32Array(width);
  let vPrev = new Int32Array(width);
  // Trace: rows[d] = V after d steps, diagonals -d..d at [k + d].
  const rows = [];
  let foundD = -1;

  for (let d = 0; d <= max; d++) {
    const row = new Int32Array(2 * d + 1);
    rows.push(row);
    // Swap buffers: vPrev now holds the row after d-1 steps.
    const tmp = vPrev; vPrev = v; v = tmp;
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d) {
        x = vPrev[k + 1 + offset];
      } else if (k === d) {
        x = vPrev[k - 1 + offset] + 1;
      } else {
        const xDel = vPrev[k - 1 + offset] + 1;
        const xIns = vPrev[k + 1 + offset];
        x = xDel >= xIns ? xDel : xIns; // tie -> deletion
      }
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) { x++; y++; }
      v[k + offset] = x;
      row[k + d] = x;
      if (x >= n && y >= m) { foundD = d; break; }
    }
    if (foundD >= 0) break;
  }

  const ops = [];
  let x = n;
  let y = m;
  for (let d = foundD; d >= 1; d--) {
    const k = x - y;
    const rowPrev = rows[d - 1];
    let prevK;
    if (k === -d) prevK = k + 1;
    else if (k === d) prevK = k - 1;
    else {
      const xDel = rowPrev[k - 1 + (d - 1)] + 1;
      const xIns = rowPrev[k + 1 + (d - 1)];
      prevK = xDel >= xIns ? k - 1 : k + 1; // tie -> deletion
    }
    const xPrev = rowPrev[prevK + (d - 1)];
    const yPrev = xPrev - prevK;
    const xAfterMove = prevK === k - 1 ? xPrev + 1 : xPrev;
    const yAfterMove = xAfterMove - k;
    while (x > xAfterMove && y > yAfterMove) { ops.push(0); x--; y--; }
    if (prevK === k - 1) { ops.push(1); x--; }
    else { ops.push(2); y--; }
  }
  while (x > 0 && y > 0) { ops.push(0); x--; y--; }
  ops.reverse();
  return ops;
}

export function run(input) {
  const oldLines = splitLines(input.old);
  const newLines = splitLines(input.new);
  const nAll = oldLines.length;
  const mAll = newLines.length;

  // Common prefix, then common suffix of what remains — on the raw
  // string lines, before any other work.
  let pre = 0;
  while (pre < nAll && pre < mAll && oldLines[pre] === newLines[pre]) pre++;
  let suf = 0;
  while (
    suf < nAll - pre && suf < mAll - pre &&
    oldLines[nAll - 1 - suf] === newLines[mAll - 1 - suf]
  ) suf++;

  const n = nAll - pre - suf;
  const m = mAll - pre - suf;

  // Intern the middle segments to ids with one shared Map, so equal
  // lines get equal ids on both sides.
  const map = new Map();
  const A = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = oldLines[pre + i];
    let id = map.get(s);
    if (id === undefined) { id = map.size; map.set(s, id); }
    A[i] = id;
  }
  const B = new Int32Array(m);
  for (let i = 0; i < m; i++) {
    const s = newLines[pre + i];
    let id = map.get(s);
    if (id === undefined) { id = map.size; map.set(s, id); }
    B[i] = id;
  }

  const midOps = myersIds(A, n, B, m);

  let ops;
  if (pre === 0 && suf === 0) {
    ops = midOps;
  } else {
    ops = new Array(pre + midOps.length + suf);
    ops.fill(0, 0, pre);
    for (let i = 0; i < midOps.length; i++) ops[pre + i] = midOps[i];
    ops.fill(0, pre + midOps.length);
  }
  return formatPatch(oldLines, newLines, ops);
}

export default { run };
