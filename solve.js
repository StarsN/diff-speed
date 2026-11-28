// diff-speed: a fast drop-in for makefun-diff 1.0.0.
//
// The reference spends its time inside Myers's search: one heap object per
// path step and a linked list of components per diagonal. This module runs
// the very same search — the same diagonals in the same order, the deletion
// preferred when a deletion and an insertion reach the same point, no
// diagonal pruned at the edges — but on flat integer arrays: the lines are
// interned to small ids once, so every comparison down a snake is a number
// compare, and the furthest point of each diagonal lives in one Int32Array
// per edit depth (stored as the old lines consumed plus one, so 0 means the
// diagonal is out of reach and a fresh array needs no filling). The winning
// path is rebuilt by walking those arrays backwards. Nothing is allocated
// inside the search loop.

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/** The lines of both texts mapped to small integers, so the search compares numbers, not strings. */
function intern(aLines, bLines) {
  const ids = new Map();
  const a = new Int32Array(aLines.length);
  const b = new Int32Array(bLines.length);
  let next = 0;
  for (let i = 0; i < aLines.length; i++) {
    const s = aLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    a[i] = id;
  }
  for (let i = 0; i < bLines.length; i++) {
    const s = bLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    b[i] = id;
  }
  return [a, b];
}

/**
 * Rebuild the winning edit script from the furthest-point arrays.
 * Vs[d] is the Int32Array of depth d (index j holds diagonal k = j - d, value
 * the old lines consumed after its snake plus one, or 0 when the diagonal is
 * out of reach). The search ended at depth dWin on diagonal N - M.
 */
function backtrack(Vs, dWin, N, M) {
  const rev = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let x = N;
  let k = N - M;
  let d = dWin;
  while (d > 0) {
    const prev = Vs[d - 1];
    const j = k + d;
    // The two candidates the forward pass weighed at (d, k): one old line past
    // the furthest point of diagonal k - 1 (a deletion), or the furthest point
    // of diagonal k + 1 (an insertion); -1 when the move would pass an end.
    let down = -1;
    let right = -1;
    if (j !== 0) {
      const s = prev[j - 2];
      if (s !== 0 && s <= N) down = s;
    }
    if (j !== 2 * d) {
      const s = prev[j];
      if (s !== 0 && s - k - 2 < M) right = s - 1;
    }
    if (down < 0 && right < 0) throw new Error('diff-speed: no move reaches this point');
    if (down >= right) {
      // A deletion: the snake after it kept x - down lines.
      push(KEEP, x - down);
      push(DELETE, 1);
      x = prev[j - 2] - 1;
      k = k - 1;
    } else {
      push(KEEP, x - right);
      push(INSERT, 1);
      x = prev[j] - 1;
      k = k + 1;
    }
    d--;
  }
  // The opening snake, from (0, 0) to where depth 0 stopped.
  push(KEEP, x);
  rev.reverse();
  return rev;
}

/**
 * The runs of the edit script of a into b: [{ kind, count }], in order.
 * a and b are the middle region's lines, interned to ids (after the common
 * prefix and suffix are cut). The search is Myers's greedy one: for d = 0, 1, 2, ... and each
 * diagonal k = x - y from -d to d in steps of 2, the furthest point a path of
 * d edits reaches on k; the deletion when both reach one point; a move past
 * either text's end is no candidate; no edge diagonal is pruned. From that
 * point the path keeps every line equal in both as far as it goes, and the
 * first path to reach both ends is the script.
 */
function editRuns(a, b) {
  const N = a.length;
  const M = b.length;
  const kStar = N - M;
  const Vs = [];
  // Depth 0: the opening snake from (0, 0).
  let x = 0;
  while (x < N && x < M && a[x] === b[x]) x++;
  const v0 = new Int32Array(1);
  v0[0] = x + 1;
  Vs.push(v0);
  if (x === N && x === M) return backtrack(Vs, 0, N, M);
  for (let d = 1; ; d++) {
    const cur = new Int32Array(2 * d + 1);
    const prev = Vs[d - 1];
    const lastJ = 2 * d;
    const winJ = kStar + d;
    for (let j = 0; j <= lastJ; j += 2) {
      const k = j - d;
      let down = -1;
      let right = -1;
      if (j !== 0) {
        const s = prev[j - 2];
        if (s !== 0 && s <= N) down = s;
      }
      if (j !== lastJ) {
        const s = prev[j];
        if (s !== 0 && s - k - 2 < M) right = s - 1;
      }
      if (down < 0 && right < 0) continue;
      let nx = down >= right ? down : right;
      let ny = nx - k;
      while (nx < N && ny < M && a[nx] === b[ny]) {
        nx++;
        ny++;
      }
      cur[j] = nx + 1;
      if (j === winJ && nx === N) {
        Vs.push(cur);
        return backtrack(Vs, d, N, M);
      }
    }
    Vs.push(cur);
  }
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new. */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff-speed: the input is { old, new }, two strings');
  }
  const aLines = tokenize(input.old);
  const bLines = tokenize(input.new);
  const n = aLines.length;
  const m = bLines.length;
  // Identical texts are the first line alone.
  if (input.old === input.new) {
    return FORMAT + ' old=' + n + ' new=' + m + ' hunks=0 deleted=0 inserted=0\n';
  }
  // The common prefix, then the common suffix of what is left (compared on ids).
  const [a, b] = intern(aLines, bLines);
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  pushRun(KEEP, prefix);
  const middle = editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix));
  for (const r of middle) pushRun(r.kind, r.count);
  pushRun(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [FORMAT + ' old=' + n + ' new=' + m + ' hunks=' + hunks.length + ' deleted=' + deleted + ' inserted=' + inserted + '\n'];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push('@ ' + (oldStart + 1) + ' ' + (oldEnd - oldStart) + ' ' + (newStart + 1) + ' ' + (newEnd - newStart) + '\n');
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, aLines[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input, computed faster. */
export function run(input) {
  return diffPatch(input);
}
