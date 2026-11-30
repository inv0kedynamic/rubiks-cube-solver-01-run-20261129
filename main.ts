// Rubik's Cube solver for rubiks-cube-solver-01 (make.fun, program/v1).
//
// The instances are 16-18 move scrambles, so an optimal solution never
// exceeds 18 moves, while a plain two-phase search (the house baseline's
// method) stops at its first solution of up to 22. This solver therefore:
//   1. runs a Kociemba two-phase search for a first solution (<= 22 moves),
//      the guaranteed floor: every instance is always answered;
//   2. then deepens the two-phase decomposition under a node budget: for
//      each phase-1 length, it enumerates the scrambles' entries into the
//      phase-2 subgroup and solves phase 2 optimally (IDA* over the
//      subgroup's pruning tables), keeping the shortest total found.
// All budgets are node counts, never the clock, so the two graded executions
// produce byte-identical output. Every table is rebuilt deterministically
// from the move definitions below on each run; nothing is read but the
// instance files.
//
// The cubie model and facelet order are Kociemba's, as the kit's
// generator/subject/cube.mjs defines them (faces U, R, F, D, L, B; corners
// URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
// The six clockwise quarter turns (cubejs BASIC tables).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Move index: face * 3 + (power - 1), power 1 = clockwise, 2 = half, 3 = counter-clockwise.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    const b = BASIC[f];
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = cur.cp[b.cp[i]]; co[i] = (cur.co[b.cp[i]] + b.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = cur.ep[b.ep[i]]; eo[i] = (cur.eo[b.ep[i]] + b.eo[i]) % 2; }
    cur = { cp, co, ep, eo };
    MOVES.push(cur);
  }
}
// invEp[m][slot]: the slot a cubie now at `slot` moves to under move m (positions follow invEp).
const invEpT = new Int8Array(18 * 12);
for (let m = 0; m < 18; m++) for (let to = 0; to < 12; to++) invEpT[m * 12 + MOVES[m].ep[to]] = to;
const FACE_AXIS = [0, 1, 2, 0, 1, 2]; // U,D -> 0; R,L -> 1; F,B -> 2
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U*, D*, R2, L2, F2, B2
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push('URFDLB'[f] + ['', '2', "'"][p]);

// Facelet geometry (Kociemba's numbering, as in the kit's cube.mjs).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (s.length !== 54) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i].map((x) => s[x]);
    let ori = 0;
    while (ori < 3 && fl[ori] !== 'U' && fl[ori] !== 'D') ori++;
    if (ori === 3) return null;
    const name = fl[ori] + fl[(ori + 1) % 3] + fl[(ori + 2) % 3];
    const j = CORNER_COLOR.indexOf(name);
    if (j < 0) return null;
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let found = -1, ori = 0;
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLOR[j][0] === a && EDGE_COLOR[j][1] === b) { found = j; ori = 0; break; }
      if (EDGE_COLOR[j][0] === b && EDGE_COLOR[j][1] === a) { found = j; ori = 1; break; }
    }
    if (found < 0) return null;
    ep[i] = found; eo[i] = ori;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push([]); for (let k = 0; k <= 4; k++) BINOM[n].push(n < k ? 0 : Math.round(FACT[n] / (FACT[k] * FACT[n - k]))); }

function permRank(p, n) {
  let r = 0;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; r += c * FACT[n - 1 - i]; }
  return r;
}
// Lehmer rank of the n values p[off..off+n) (a permutation of base..base+n-1).
function permRankRange(p, off, n, base) {
  let r = 0;
  for (let i = 0; i < n; i++) { let c = 0; const v = p[off + i] - base; for (let j = i + 1; j < n; j++) if (p[off + j] - base < v) c++; r += c * FACT[n - 1 - i]; }
  return r;
}
function permUnrank(r, n, out) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let idx = (r / f) | 0; r -= idx * f;
    for (let v = 0; v < n; v++) { if (used[v]) continue; if (idx === 0) { out[i] = v; used[v] = true; break; } idx--; }
  }
  return out;
}
function twistCoord(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function twistDecode(t, co) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
}
function flipCoord(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function flipDecode(f, eo) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
}
// Kociemba's slice rank: the slice edges' home positions {8,9,10,11} rank 0.
// With q_t the t-th smallest of {11 - p : p a slice-edge position}, the rank is
// the colex sum C(q_1,1) + C(q_2,2) + C(q_3,3) + C(q_4,4).
function sliceCoord(ep) {
  let rank = 0, cnt = 0;
  for (let j = 11; j >= 0; j--) if (ep[j] >= 8) { cnt++; rank += BINOM[11 - j][cnt]; }
  return rank;
}
function sliceRankOfPositions(S) {
  let rank = 0, cnt = 0;
  const desc = [...S].sort((a, b) => b - a);
  for (const p of desc) { cnt++; rank += BINOM[11 - p][cnt]; }
  return rank;
}
function sliceDecode(rank) {
  const Q = [0, 0, 0, 0];
  for (let t = 4; t >= 1; t--) {
    let s = t - 1;
    while (BINOM[s + 1][t] <= rank) s++;
    Q[t - 1] = s; rank -= BINOM[s][t];
  }
  return Q.map((q) => 11 - q).sort((a, b) => a - b);
}

// Move tables over coordinates: table[coord * 18 + move] = new coord.
function buildTwistMove() {
  const tab = new Int32Array(2187 * 18), co = new Array(8), nc = new Array(8);
  for (let c = 0; c < 2187; c++) {
    twistDecode(c, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) nc[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      tab[c * 18 + m] = twistCoord(nc);
    }
  }
  return tab;
}
function buildFlipMove() {
  const tab = new Int32Array(2048 * 18), eo = new Array(12), ne = new Array(12);
  for (let c = 0; c < 2048; c++) {
    flipDecode(c, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) ne[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      tab[c * 18 + m] = flipCoord(ne);
    }
  }
  return tab;
}
function buildSliceMove() {
  const tab = new Int32Array(495 * 18);
  for (let c = 0; c < 495; c++) {
    const S = sliceDecode(c);
    for (let m = 0; m < 18; m++) {
      const ns = S.map((p) => invEpT[m * 12 + p]);
      tab[c * 18 + m] = sliceRankOfPositions(ns);
    }
  }
  return tab;
}
function buildCpMove() {
  const tab = new Int32Array(40320 * 18), cp = new Array(8), nc = new Array(8);
  for (let c = 0; c < 40320; c++) {
    permUnrank(c, 8, cp);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) nc[i] = cp[mv.cp[i]];
      tab[c * 18 + m] = permRank(nc, 8);
    }
  }
  return tab;
}
// Phase-2-only tables: UD-edge permutation (40320) and slice permutation (24),
// built from G1 representatives; entries for non-phase-2 moves are never used.
function buildUdEdgeMove() {
  const tab = new Int32Array(40320 * 18), ep8 = new Array(8), ep = new Array(12), ne = new Array(12);
  for (let c = 0; c < 40320; c++) {
    permUnrank(c, 8, ep8);
    for (let i = 0; i < 8; i++) ep[i] = ep8[i];
    ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
    for (const m of PHASE2_MOVES) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      tab[c * 18 + m] = permRank(ne, 8);
    }
  }
  return tab;
}
function buildSlicePermMove() {
  const tab = new Int32Array(24 * 18), sp = new Array(4), ep = new Array(12), ne = new Array(12), nsp = new Array(4);
  for (let c = 0; c < 24; c++) {
    permUnrank(c, 4, sp);
    for (let i = 0; i < 8; i++) ep[i] = i;
    for (let i = 0; i < 4; i++) ep[8 + i] = 8 + sp[i];
    for (const m of PHASE2_MOVES) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      for (let i = 0; i < 4; i++) nsp[i] = ne[8 + i] - 8;
      tab[c * 18 + m] = permRank(nsp, 4);
    }
  }
  return tab;
}

// ---------------------------------------------------------------- BFS distance tables
function bfsDist(size, start, next) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[start] = 0; queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    next(cur, (nx) => { if (dist[nx] < 0) { dist[nx] = d; queue[tail++] = nx; } });
  }
  return dist;
}

const twistMoveT = buildTwistMove();
const flipMoveT = buildFlipMove();
const sliceMoveT = buildSliceMove();
const cpMoveT = buildCpMove();
const udEdgeMoveT = buildUdEdgeMove();
const slicePermMoveT = buildSlicePermMove();

// Phase-1 pruning: distance to (coord = 0 and slice = 0) jointly.
const distTS = bfsDist(2187 * 495, 0, (c, cb) => {
  const t = (c / 495) | 0, s = c % 495, tb = t * 18, sb = s * 18;
  for (let m = 0; m < 18; m++) cb(twistMoveT[tb + m] * 495 + sliceMoveT[sb + m]);
});
const distFS = bfsDist(2048 * 495, 0, (c, cb) => {
  const f = (c / 495) | 0, s = c % 495, fb = f * 18, sb = s * 18;
  for (let m = 0; m < 18; m++) cb(flipMoveT[fb + m] * 495 + sliceMoveT[sb + m]);
});
// Phase-2 pruning: distance to (coord = 0 and slicePerm = 0) jointly, phase-2 moves only.
const distCPSP = bfsDist(40320 * 24, 0, (c, cb) => {
  const p = (c / 24) | 0, s = c % 24, pb = p * 18, sb = s * 18;
  for (const m of PHASE2_MOVES) cb(cpMoveT[pb + m] * 24 + slicePermMoveT[sb + m]);
});
const distEPSP = bfsDist(40320 * 24, 0, (c, cb) => {
  const p = (c / 24) | 0, s = c % 24, pb = p * 18, sb = s * 18;
  for (const m of PHASE2_MOVES) cb(udEdgeMoveT[pb + m] * 24 + slicePermMoveT[sb + m]);
});

// ---------------------------------------------------------------- search
// One shared node counter/cap per solve call: deterministic by construction.
let searchNodes = 0;
let searchCap = 0;

// Phase 2 (coords only): depth-limited DFS for a sequence of phase-2 moves
// solving (cp, udep, sp) within `depth` moves; succeeds the moment the coords
// are home, so a success means a solution of at most `depth` moves, recorded
// in p2Path[0..p2FoundLen).
const p2Path = new Int8Array(32);
let p2FoundLen = -1;
function dfs2(cp, udep, sp, depth, prevFace, g) {
  const h = Math.max(distCPSP[cp * 24 + sp], distEPSP[udep * 24 + sp]);
  if (h === 0) { p2FoundLen = g; return true; }
  if (h > depth || depth === 0) return false;
  if (++searchNodes > searchCap) return false;
  for (const m of PHASE2_MOVES) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && FACE_AXIS[face] === FACE_AXIS[prevFace] && face < prevFace) continue;
    p2Path[g] = m;
    if (dfs2(cpMoveT[cp * 18 + m], udEdgeMoveT[udep * 18 + m], slicePermMoveT[sp * 18 + m], depth - 1, face, g + 1)) return true;
    if (searchNodes > searchCap) return false;
  }
  return false;
}

// Phase 2 for one G1 state within maxDepth moves: first the leaf's own
// lower-bound depths (a success there is the leaf's optimum and ratchets
// the global best down hardest), then one depth-limited search at maxDepth
// (the global search, not this one, does the rest of the ratcheting, so
// per-leaf optimality beyond that is traded for more leaves per budget).
function ida2(cp, udep, sp, maxDepth, prevFace) {
  const h2 = Math.max(distCPSP[cp * 24 + sp], distEPSP[udep * 24 + sp]);
  for (let d = h2; d <= Math.min(h2 + 1, maxDepth); d++) {
    p2FoundLen = -1;
    if (dfs2(cp, udep, sp, d, prevFace, 0)) return Array.from(p2Path.subarray(0, p2FoundLen));
    if (searchNodes > searchCap) return null;
  }
  if (maxDepth <= h2 + 1) return null;
  p2FoundLen = -1;
  if (!dfs2(cp, udep, sp, maxDepth, prevFace, 0)) return null;
  return Array.from(p2Path.subarray(0, p2FoundLen));
}

// --- first-solution two-phase (the floor) ---
// Phase 1 enumeration at a fixed phase-1 length, tracking the cubie state;
// at each G1 leaf, phase 2 gets the remaining `total - len1` moves.
function dfs1(cube, tw, fl, sl, len1, total, prevFace, path) {
  if (len1 === 0) {
    if (tw !== 0 || fl !== 0 || sl !== 0) return null;
    const udep = permRank(cube.ep, 8);
    const sp = permRank([cube.ep[8] - 8, cube.ep[9] - 8, cube.ep[10] - 8, cube.ep[11] - 8], 4);
    const cp = permRank(cube.cp, 8);
    p2FoundLen = -1;
    if (!dfs2(cp, udep, sp, total - path.length, prevFace, 0)) return null;
    return [...path, ...Array.from(p2Path.subarray(0, p2FoundLen))];
  }
  const h = Math.max(distTS[tw * 495 + sl], distFS[fl * 495 + sl]);
  if (h > len1) return null;
  if (++searchNodes > searchCap) return null;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && FACE_AXIS[face] === FACE_AXIS[prevFace] && face < prevFace) continue;
    const mv = MOVES[m];
    const saveCp = cube.cp, saveCo = cube.co, saveEp = cube.ep, saveEo = cube.eo;
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = saveCp[mv.cp[i]]; co[i] = (saveCo[mv.cp[i]] + mv.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = saveEp[mv.ep[i]]; eo[i] = (saveEo[mv.ep[i]] + mv.eo[i]) % 2; }
    cube.cp = cp; cube.co = co; cube.ep = ep; cube.eo = eo;
    path.push(m);
    const r = dfs1(cube, twistMoveT[tw * 18 + m], flipMoveT[fl * 18 + m], sliceMoveT[sl * 18 + m], len1 - 1, total, face, path);
    if (r !== null) return r;
    path.pop();
    cube.cp = saveCp; cube.co = saveCo; cube.ep = saveEp; cube.eo = saveEo;
    if (searchNodes > searchCap) return null;
  }
  return null;
}

function solveTwoPhase(cube) {
  searchNodes = 0;
  searchCap = 4000000;
  const tw = twistCoord(cube.co), fl = flipCoord(cube.eo), sl = sliceCoord(cube.ep);
  const h1 = Math.max(distTS[tw * 495 + sl], distFS[fl * 495 + sl]);
  // One pass per phase-1 length at a fixed total limit (the Kociemba/cubejs
  // enumeration): the first complete solution found wins. A second, deeper
  // limit is a safety net that in practice never runs.
  for (const limit of [22, 25]) {
    for (let len1 = h1; len1 <= limit; len1++) {
      const work = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
      const r = dfs1(work, tw, fl, sl, len1, limit, -1, []);
      if (r !== null) return r;
      if (searchNodes > searchCap) return null;
    }
  }
  return null;
}

// --- deepening: shortest two-phase decomposition under a node budget ---
// Cubie state per phase-1 depth (corners then edges in one 20-slot buffer),
// so the enumeration allocates nothing.
const MAX_DEPTH = 26;
const cubieStack = [];
for (let d = 0; d <= MAX_DEPTH; d++) cubieStack.push(new Int8Array(20));
const p1Path = new Int8Array(MAX_DEPTH);
let impBest = null; // best total move list so far (array of move indices)
let impBestLen = 99; // its length (99 while nothing has been found)
let impLen1 = 0; // phase-1 length currently being enumerated

function enumP1(g, tw, fl, sl, prevFace) {
  if (searchNodes > searchCap) return;
  if (g === impLen1) {
    if (tw !== 0 || fl !== 0 || sl !== 0) return;
    const st = cubieStack[g];
    const cpC = permRankRange(st, 0, 8, 0);
    const udep = permRankRange(st, 8, 8, 0);
    const sp = permRankRange(st, 16, 4, 8);
    const h2 = Math.max(distCPSP[cpC * 24 + sp], distEPSP[udep * 24 + sp]);
    if (impLen1 + h2 >= impBestLen) return; // cannot improve
    const p2 = ida2(cpC, udep, sp, impBestLen - impLen1 - 1, prevFace);
    if (p2 !== null) {
      impBest = [...Array.from(p1Path.subarray(0, g)), ...p2];
      impBestLen = impBest.length;
    }
    return;
  }
  const h = Math.max(distTS[tw * 495 + sl], distFS[fl * 495 + sl]);
  if (h > impLen1 - g) return;
  if (++searchNodes > searchCap) return;
  const cur = cubieStack[g], nxt = cubieStack[g + 1];
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && FACE_AXIS[face] === FACE_AXIS[prevFace] && face < prevFace) continue;
    const mv = MOVES[m];
    for (let i = 0; i < 8; i++) nxt[i] = cur[mv.cp[i]];
    for (let i = 0; i < 12; i++) nxt[8 + i] = cur[8 + mv.ep[i]];
    p1Path[g] = m;
    enumP1(g + 1, twistMoveT[tw * 18 + m], flipMoveT[fl * 18 + m], sliceMoveT[sl * 18 + m], face);
    if (searchNodes > searchCap) return;
    if (impLen1 >= impBestLen) return; // best dropped to this phase-1 length
  }
}

function improve(cube, floor, budget) {
  searchNodes = 0;
  searchCap = budget;
  impBest = floor;
  impBestLen = floor !== null ? floor.length : 99;
  const tw = twistCoord(cube.co), fl = flipCoord(cube.eo), sl = sliceCoord(cube.ep);
  const h1 = Math.max(distTS[tw * 495 + sl], distFS[fl * 495 + sl]);
  const root = cubieStack[0];
  for (let i = 0; i < 8; i++) root[i] = cube.cp[i];
  for (let i = 0; i < 12; i++) root[8 + i] = cube.ep[i];
  // Phase-1 lengths beyond h1 + 6 explode combinatorially for almost no
  // gain; the node budget is the other guard.
  for (impLen1 = h1; impLen1 < impBestLen && impLen1 <= h1 + 6; impLen1++) {
    enumP1(0, tw, fl, sl, -1);
    if (searchNodes > searchCap) break;
  }
  return { best: impBest, nodes: searchNodes };
}

// ---------------------------------------------------------------- driver
// Total deepening budget shared across the set, in search nodes (never the
// clock, so the two graded executions are byte-identical). 12M nodes keeps a
// full practice run near 19 s on this machine — about a third of the 60 s
// wall budget, leaving room for a harder scored set and a slower sandbox —
// while keeping nearly all of the deepening gain (practice 658,015 vs
// 666,433 at 24M nodes / ~35 s, baseline 564,967).
const IMPROVE_TOTAL_NODES = 12000000;
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
let improveRemaining = IMPROVE_TOTAL_NODES;
for (let idx = 0; idx < ids.length; idx++) {
  const id = ids[idx];
  let solution = [];
  try {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube !== null) {
      const tp = solveTwoPhase(cube);
      let best = tp;
      if (best === null || best.length > 0) {
        const budget = Math.floor(improveRemaining / (ids.length - idx));
        const r = improve(cube, best, budget);
        improveRemaining -= r.nodes;
        if (r.best !== null && (best === null || r.best.length < best.length)) best = r.best;
      }
      solution = best ?? [];
    }
  } catch {
    solution = [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), solution.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
