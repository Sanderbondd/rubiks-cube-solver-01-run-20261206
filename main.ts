// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026".
// One program answers a set of 10 scrambled 3x3x3 cubes: it reads each instance's
// 54-letter facelet string from /input/<id>/cube.txt and writes a solving move string
// to /output/<id>/solution.txt.
//
// Method: Kociemba's two-phase algorithm, written from scratch in plain JavaScript
// (no dependencies, no network, no randomness, no clock reads — two runs write
// identical bytes). The cube is tracked by coordinates — corner twist (3^7), edge
// flip (2^11), E-slice edge positions (C(12,4)), corner permutation (8!), U/D-edge
// permutation (8!), slice-edge permutation (4!) — with a move table per coordinate
// and breadth-first pruning tables (flip+slice, twist+slice, corner permutation,
// edge+middle permutation), all built at startup. Phase 1 enumerates prefixes into
// the subgroup H (all corners and edges oriented, E-slice edges in the E slice) by
// increasing prefix length; each prefix gets its shortest phase-2 completion, and
// a prefix is only tried when it can still beat the best total found so far.
// The search is budgeted by nodes counted, never by wall time, so the work per
// cube is fixed and deterministic. Every solution is replayed on the cube before
// it is written; a solution that does not leave the cube solved is never shipped.
//
// Run: node main.ts  (reads /input, writes /output; or set MAKEFUN_INPUT_DIR /
// MAKEFUN_OUTPUT_DIR; MAKEFUN_DEBUG=1 logs each solution's length to stderr).
// Requires Node 22.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// Opposite faces: U<->D, R<->L, F<->B.
const OPP = [3, 4, 5, 0, 1, 2];
// Phase-2 moves (U, U2, U', D, D2, D', R2, F2, L2, B2) as move numbers
// (move number = face * 3 + power, power 0 = quarter turn, 1 = half, 2 = counter).
const P2MOVE = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const P2FACE = [0, 0, 0, 3, 3, 3, 1, 2, 4, 5];

// The six face turns as cubie permutations and orientation changes, in the order
// U, R, F, D, L, B. A turn moves the cubie at slot m.cp[to] to slot `to` and adds
// m.co[to] to its orientation (corners mod 3, edges mod 2). Corners are ordered
// URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB,
// FR, FL, BL, BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet slots of each corner (three faces) and each edge (two faces), in the
// order above; facelet numbers are 0-based into the 54-letter string (faces
// U, R, F, D, L, B, nine facelets each, row by row as seen from outside).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A fresh solved cubie state.
function solvedState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function copyState(s) {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}

// Applies one basic face turn (face 0..5, clockwise as seen looking at it) to
// the state, in place.
function applyBasic(s, face) {
  const m = BASIC[face];
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = s.cp[from];
    co[to] = (s.co[from] + m.co[to]) % 3;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = s.ep[from];
    eo[to] = (s.eo[from] + m.eo[to]) % 2;
  }
  s.cp = cp; s.co = co; s.ep = ep; s.eo = eo;
}

// Applies move number m (face * 3 + power) to the state, in place.
function applyMoveNum(s, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(s, face);
}

function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// The cube a 54-letter facelet string names (Kociemba's order, faces U, R, F,
// D, L, B), or null when it names no cube a 3x3x3 can be in.
function parseFacelets(str) {
  if (typeof str !== 'string' || !/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const s = solvedState();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && str[CORNER_FACELET[i][ori]] !== 'U' && str[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = str[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = str[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === str[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    s.cp[i] = j;
    s.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = str[EDGE_FACELET[i][0]];
    const b = str[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    s.ep[i] = j;
    s.eo[i] = o;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------

// Factorial number system: the index of a permutation (an array holding each of
// 0..n-1 once) among all permutations, in lexicographic order.
function factIndex(perm) {
  const n = perm.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    idx = idx * (n - i) + smaller;
  }
  return idx;
}

function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const perm = new Array(n);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = factorial(n - 1 - i);
    const q = (rest / f) | 0;
    rest -= q * f;
    perm[i] = avail.splice(q, 1)[0];
  }
  return perm;
}

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function factorial(n) { return FACT[n]; }

// Binomial coefficient C(n, k), 0 when n < k or k < 0.
function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner twist: base-3 number of the first seven corners' orientations.
function coordTwist(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

// Edge flip: base-2 number of the first eleven edges' orientations.
function coordFlip(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

// E-slice coordinate: the combination index of the four slice edges' slots
// (edges FR, FL, BL, BR, indices 8..11) among the twelve edge slots, in the
// combinatorial number system: with the slice slots s0 < s1 < s2 < s3, the raw
// index is C(s3, 4) + C(s2, 3) + C(s1, 2) + C(s0, 1). The coordinate is 494
// minus that index, so the solved cube — slice edges home at slots 8..11 —
// has slice 0, like every other coordinate. A bijection onto 0..494.
function coordSlice(ep) {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) slots.push(i);
  return 494 - (choose(slots[3], 4) + choose(slots[2], 3) + choose(slots[1], 2) + choose(slots[0], 1));
}

// The slice-edge slots a combination index names, least first.
function slotsFromSlice(slice) {
  const slots = [0, 0, 0, 0];
  let rest = 494 - slice;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (choose(n + 1, k) <= rest) n++;
    slots[k - 1] = n;
    rest -= choose(n, k);
  }
  return slots;
}

// Corner permutation (0..40319) and the two phase-2 edge permutations:
// the eight U/D edges among their slots (0..40319) and the four slice edges
// among the slice slots (0..23).
function coordCperm(cp) { return factIndex(cp); }
function coordEperm(ep) { return factIndex(ep.slice(0, 8)); }
function coordMperm(ep) { return factIndex(ep.slice(8, 12).map((v) => v - 8)); }

// ---------------------------------------------------------------------------
// Move tables (built once at startup by simulating moves on representatives)
// ---------------------------------------------------------------------------

let twistMove; // [2187][18] corner-twist coordinate after each of the 18 moves
let flipMove; // [2048][18]
let sliceMove; // [495][18]
let cpermMove; // [40320][10] corner permutation after each phase-2 move
let epermMove; // [40320][10]
let mpermMove; // [24][10]

function buildMoveTables() {
  twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const s = solvedState();
    let rest = t;
    for (let i = 6; i >= 0; i--) {
      s.co[i] = rest % 3;
      rest = (rest / 3) | 0;
    }
    let sum = 0;
    for (let i = 0; i < 7; i++) sum += s.co[i];
    s.co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const c = copyState(s);
      applyMoveNum(c, m);
      twistMove[t * 18 + m] = coordTwist(c.co);
    }
  }
  flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const s = solvedState();
    let rest = f;
    for (let i = 10; i >= 0; i--) {
      s.eo[i] = rest % 2;
      rest = (rest / 2) | 0;
    }
    let sum = 0;
    for (let i = 0; i < 11; i++) sum += s.eo[i];
    s.eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const c = copyState(s);
      applyMoveNum(c, m);
      flipMove[f * 18 + m] = coordFlip(c.eo);
    }
  }
  sliceMove = new Uint16Array(495 * 18);
  for (let sl = 0; sl < 495; sl++) {
    const s = solvedState();
    const slots = slotsFromSlice(sl);
    // Place the four slice edges (8..11) at the chosen slots, in order.
    const used = new Set(slots);
    let nextSlice = 8;
    let nextUd = 0;
    for (let i = 0; i < 12; i++) {
      if (used.has(i)) s.ep[i] = nextSlice++;
      else s.ep[i] = nextUd++;
    }
    for (let m = 0; m < 18; m++) {
      const c = copyState(s);
      applyMoveNum(c, m);
      sliceMove[sl * 18 + m] = coordSlice(c.ep);
    }
  }
  cpermMove = new Uint16Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    const s = solvedState();
    s.cp = permFromIndex(c, 8);
    for (let pm = 0; pm < 10; pm++) {
      const st = copyState(s);
      applyMoveNum(st, P2MOVE[pm]);
      cpermMove[c * 10 + pm] = coordCperm(st.cp);
    }
  }
  epermMove = new Uint16Array(40320 * 10);
  for (let e = 0; e < 40320; e++) {
    const s = solvedState();
    s.ep = permFromIndex(e, 8).concat([8, 9, 10, 11]);
    for (let pm = 0; pm < 10; pm++) {
      const st = copyState(s);
      applyMoveNum(st, P2MOVE[pm]);
      epermMove[e * 10 + pm] = coordEperm(st.ep);
    }
  }
  mpermMove = new Uint8Array(24 * 10);
  for (let mp = 0; mp < 24; mp++) {
    const s = solvedState();
    s.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(permFromIndex(mp, 4).map((v) => v + 8));
    for (let pm = 0; pm < 10; pm++) {
      const st = copyState(s);
      applyMoveNum(st, P2MOVE[pm]);
      mpermMove[mp * 10 + pm] = coordMperm(st.ep);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: exact lower bounds by breadth-first search from solved
// ---------------------------------------------------------------------------

let sliceFlipPrun; // [2048][495] depth to orient all edges and put slice edges in place
let sliceTwistPrun; // [2187][495]
let cpermPrun; // [40320] depth to permute corners with phase-2 moves
let mePermPrun; // [40320][24] depth for U/D edges plus slice edges together

// BFS over a pair of coordinates: state = a * nB + b, moved by moveA / moveB.
function bfsPair(nA, nB, moveA, moveB, numMoves) {
  const size = nA * nB;
  const depth = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  depth[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const st = queue[head++];
    const d = depth[st];
    const a = (st / nB) | 0;
    const b = st % nB;
    for (let m = 0; m < numMoves; m++) {
      const ns = moveA[a * numMoves + m] * nB + moveB[b * numMoves + m];
      if (depth[ns] === 255) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

function bfsSingle(size, move, numMoves) {
  const depth = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  depth[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const st = queue[head++];
    const d = depth[st];
    for (let m = 0; m < numMoves; m++) {
      const ns = move[st * numMoves + m];
      if (depth[ns] === 255) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

function buildPruningTables() {
  sliceFlipPrun = bfsPair(2048, 495, flipMove, sliceMove, 18);
  sliceTwistPrun = bfsPair(2187, 495, twistMove, sliceMove, 18);
  cpermPrun = bfsSingle(40320, cpermMove, 10);
  mePermPrun = bfsPair(40320, 24, epermMove, mpermMove, 10);
}

// ---------------------------------------------------------------------------
// Search: Kociemba two-phase with node-count budgets (never the clock)
// ---------------------------------------------------------------------------
//
// Phase 1 enumerates prefixes into the subgroup H (all corners and edges
// oriented, E-slice edges in the E slice) by increasing prefix length; each
// prefix gets its shortest phase-2 completion, and a prefix is only tried
// when it can still beat the best total found so far. A node is one
// recursive search step. The budget keeps the work per cube fixed, so two
// executions write the same bytes; it is sized so ten cubes fit well inside
// the 60 s wall even on a slower machine.

// Node budget for one cube, across both phases.
const NODE_BUDGET_PER_CUBE = 20000000;
// A single phase-2 call may not swallow the budget on one bad prefix.
const NODE_CAP_PER_PHASE2 = 2000000;
// Fallback budget when the first pass finds nothing at all.
const NODE_BUDGET_FALLBACK = 50000000;

let nodes = 0;
let nodes1 = 0; // phase-1 nodes (debug)
let nodes2 = 0; // phase-2 nodes (debug)
let prefixCalls = 0; // processPrefix calls (debug)
let nodeLimit = NODE_BUDGET_PER_CUBE;
let phase2StartNodes = 0;
// Set when a phase-2 call is cut short by its per-call cap, so the caller
// abandons that prefix instead of retrying it at a deeper (costlier) level.
let phase2Aborted = false;
let initState = null;
let best = null; // best solution found: array of move numbers
let bestLen = 99;

// Phase-1 prefix under construction (move numbers), phase-2 moves likewise.
const cur1 = new Int16Array(13);
const cur2 = new Int16Array(19);

// Phase-2 lower bound for a subgroup state.
function phase2Bound(cp, ep, mp) {
  const a = cpermPrun[cp];
  const b = mePermPrun[ep * 24 + mp];
  return a > b ? a : b;
}

// Called for every phase-1 prefix of the current depth that lands in H.
function processPrefix(d1) {
  prefixCalls++;
  const st = copyState(initState);
  for (let i = 0; i < d1; i++) applyMoveNum(st, cur1[i]);
  const cp = coordCperm(st.cp);
  const ep = coordEperm(st.ep);
  const mp = coordMperm(st.ep);
  const lb = phase2Bound(cp, ep, mp);
  if (d1 + lb >= bestLen) return;
  const sol = phase2(cp, ep, mp, bestLen - d1 - 1);
  if (sol !== null) {
    best = new Array(d1 + sol.length);
    for (let i = 0; i < d1; i++) best[i] = cur1[i];
    for (let i = 0; i < sol.length; i++) best[d1 + i] = sol[i];
    bestLen = best.length;
    if (DEBUG) console.error(`  prefix d1=${d1} d2=${sol.length} best=${bestLen} nodes=${nodes}`);
  }
}

// Depth-first enumeration of phase-1 prefixes of exactly maxDepth moves that
// end in H. face1 / face2 are the faces of the previous two moves (-1: none);
// a move on the same face as the previous one is skipped, and a move on the
// face opposite the previous one is skipped when the face before that was the
// same face (the two sequences commute, so one ordering is enough).
function dfs1(depth, maxDepth, tw, fl, sl, face1, face2) {
  nodes++;
  nodes1++;
  if (nodes > nodeLimit) return;
  const a = sliceFlipPrun[fl * 495 + sl];
  const b = sliceTwistPrun[tw * 495 + sl];
  const h = a > b ? a : b;
  if (h > maxDepth - depth) return;
  if (depth === maxDepth) {
    if (tw === 0 && fl === 0 && sl === 0) processPrefix(depth);
    return;
  }
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === face1) continue;
    if (face2 >= 0 && f === face2 && OPP[face1] === f) continue;
    cur1[depth] = m;
    dfs1(depth + 1, maxDepth,
      twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
      f, face1);
    if (nodes > nodeLimit) return;
  }
}

// Phase 2: iterative deepening from the lower bound to maxD. Returns the
// shortest completion as move numbers, or null when none fits in the budget.
function phase2(cp, ep, mp, maxD) {
  const lb = phase2Bound(cp, ep, mp);
  phase2Aborted = false;
  phase2StartNodes = nodes;
  for (let d = lb; d <= maxD; d++) {
    if (dfs2(0, d, cp, ep, mp, -1, -1)) return Array.from(cur2.slice(0, d));
    if (nodes > nodeLimit) return null;
    if (phase2Aborted) return null;
  }
  return null;
}

function dfs2(depth, maxDepth, cp, ep, mp, face1, face2) {
  nodes++;
  nodes2++;
  if (nodes > nodeLimit) return false;
  if (nodes - phase2StartNodes > NODE_CAP_PER_PHASE2) { phase2Aborted = true; return false; }
  const h = phase2Bound(cp, ep, mp);
  if (h > maxDepth - depth) return false;
  if (depth === maxDepth) return cp === 0 && ep === 0 && mp === 0;
  for (let pm = 0; pm < 10; pm++) {
    const f = P2FACE[pm];
    if (f === face1) continue;
    if (face2 >= 0 && f === face2 && OPP[face1] === f) continue;
    cur2[depth] = P2MOVE[pm];
    if (dfs2(depth + 1, maxDepth,
      cpermMove[cp * 10 + pm], epermMove[ep * 10 + pm], mpermMove[mp * 10 + pm],
      f, face1)) return true;
    if (nodes > nodeLimit) return false;
    if (phase2Aborted) return false;
  }
  return false;
}

// Solves one cube (facelet string) and returns its move numbers, or null when
// no solution was found within budget.
function solveCube(facelets) {
  const init = parseFacelets(facelets);
  if (init === null) return null;
  initState = init;
  best = null;
  bestLen = 99;
  nodes = 0;
  nodes1 = 0;
  nodes2 = 0;
  prefixCalls = 0;
  nodeLimit = NODE_BUDGET_PER_CUBE;
  const t0 = coordTwist(init.co);
  const f0 = coordFlip(init.eo);
  const s0 = coordSlice(init.ep);
  for (let d1 = 0; d1 <= 12 && d1 < bestLen; d1++) {
    dfs1(0, d1, t0, f0, s0, -1, -1);
    if (nodes > nodeLimit) break;
  }
  if (best !== null) {
    // Self-check: replay the solution; never ship one that does not solve.
    const st = copyState(init);
    for (const m of best) applyMoveNum(st, m);
    if (!isSolved(st)) {
      if (DEBUG) console.error(`  replay FAILED for len=${bestLen}`);
      best = null;
    }
  }
  if (DEBUG) console.error(`  cube stats: nodes=${nodes} (dfs1=${nodes1} dfs2=${nodes2}) prefixes=${prefixCalls} bestLen=${bestLen}`);
  if (best === null) {
    // Safety net: a generous retry (a solution always exists within
    // phase 1 depth 12 plus phase 2 depth 18). Almost never needed.
    nodes = 0;
    nodeLimit = NODE_BUDGET_FALLBACK;
    best = null;
    bestLen = 25;
    for (let d1 = 0; d1 <= 12 && d1 < bestLen; d1++) {
      dfs1(0, d1, t0, f0, s0, -1, -1);
      if (nodes > nodeLimit) break;
    }
    if (best !== null) {
      const st = copyState(init);
      for (const m of best) applyMoveNum(st, m);
      if (!isSolved(st)) best = null;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const DEBUG = process.env.MAKEFUN_DEBUG === '1';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets);
  if (moves === null) {
    // No solution within budget: an empty answer earns nothing but keeps the
    // format valid. This should not happen; the fallback above guards it.
    console.error(`no solution for ${id}`);
  } else if (DEBUG) {
    console.error(`${id}: ${moves.length} moves, ${nodes} nodes`);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
