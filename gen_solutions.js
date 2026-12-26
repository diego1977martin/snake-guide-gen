"use strict";
// Genera la ruta solución guardada (lvl.sol, string R/L/D/U) para cada nivel.
// Estrategia offline: variantes de tramos por piso (como el guiado del juego)
// con presupuestos grandes y retroceso por fruta; valida con replay al ganar.
// Uso: node gen_solutions.js [fromId toId] [--fresh]
const fs = require("fs");
global.window = {};
global.localStorage = { getItem: () => null, setItem: () => null };
require(__dirname + "/js/levels.js");
const ALL0 = global.window.LEVELS.slice();
require(__dirname + "/js/game.js");
const Game = global.window.SnakePuzzleGame;

const _argv = process.argv.slice(2);
const _wi = _argv.indexOf("--worker");
const _ni = _argv.indexOf("--workers");
const WORKER = _wi >= 0 ? Number(_argv[_wi + 1]) : 0;
const WORKERS = _ni >= 0 ? Math.max(1, Number(_argv[_ni + 1])) : 1;
const BASE_OUT = __dirname + "/sols_out.json";
const OUT = WORKERS > 1 ? __dirname + `/sols_out_w${WORKER}.json` : BASE_OUT;
const LOG = WORKERS > 1 ? __dirname + `/gen_sol_w${WORKER}.log` : __dirname + "/gen_sol.log";
const FAILS = __dirname + `/sols_fails_w${WORKER}.json`;
const PER_LEVEL_TIMEOUT_MS = 2700000; // 45 min por nivel (tanda reforzada)
// Guardia de memoria: cortar la búsqueda antes de que el proceso muera por
// OOM. Al cortar, el nivel queda registrado y el proceso sigue con el
// siguiente (no se pierden los datos ya guardados). Ajustable por entorno.
const MEM_LIMIT_BYTES = (Number(process.env.GEN_MEM_LIMIT_MB || 5200)) * 1024 * 1024;
const FULL_BUDGET = 10000000;
const FULL_DEADLINE_MS = 1500000;
const T0 = Date.now();

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line + ` (${((Date.now() - T0) / 1000).toFixed(0)}s)`);
  try { fs.appendFileSync(LOG, line + "\n"); } catch (e) {}
}
const zOf = (o, d = 1) => (o && o.z !== undefined ? o.z : d);

function freshCloneOf(lvl) {
  const src = new Game();
  src.difficulty = "dificil";
  global.window.LEVELS = [lvl];
  src.loadLevel(0);
  const clone = new Game();
  clone.difficulty = "dificil";
  global.window.LEVELS = [lvl];
  clone.loadLevel(0);
  src._loadSnapshotInto(clone, src._makeSnapshot());
  clone.hintActive = false;
  clone.hint = null;
  clone.onStateChange = null;
  clone.onGameOver = null;
  clone.onCheckpointRestore = null;
  return { src, clone };
}

const DIRCH = (d) => d.x === 1 && d.y === 0 ? "R" : d.x === -1 && d.y === 0 ? "L" : d.x === 0 && d.y === 1 ? "D" : d.x === 0 && d.y === -1 ? "U" : "?";

function fruitsEaten(clone, list) {
  return list.every(r => !clone.fruits.some(f => !f.collected && f.x === r.x && f.y === r.y && zOf(f) === r.z));
}

async function eatLegGen(gen, clone, list, depth, state, aborted) {
  if (!list.length) return [];
  if (state.calls > 900 || aborted()) return null;
  const snap0 = clone._makeSnapshot();
  if (depth === 0 && state.sortMode !== "long") {
    state.calls++;
    const seg = await clone.findSolutionPathAsync(2500000, { requiredFruits: list }, aborted);
    if (aborted()) return null;
    if (seg && gen._replayDirs(clone, seg) && fruitsEaten(clone, list)) return seg;
    clone._loadSnapshotInto(clone, snap0);
  }
  const cands = [];
  for (const f of list) {
    if (state.calls > 900 || aborted()) break;
    state.calls++;
    const seg = await clone.findSolutionPathAsync(1200000, { targetFruit: { x: f.x, y: f.y, z: f.z } }, aborted);
    if (seg) cands.push({ seg, f });
  }
  cands.sort((a, b) => state.sortMode === "long" ? b.seg.length - a.seg.length : a.seg.length - b.seg.length);
  for (const cand of cands.slice(0, 6)) {
    const snap = clone._makeSnapshot();
    if (gen._replayDirs(clone, cand.seg) && fruitsEaten(clone, [cand.f])) {
      const rem = list.filter(r => clone.fruits.some(f => !f.collected && f.x === r.x && f.y === r.y && zOf(f) === r.z));
      const sub = await eatLegGen(gen, clone, rem, depth + 1, state, aborted);
      if (sub) return [...cand.seg, ...sub];
    }
    clone._loadSnapshotInto(clone, snap);
    if (state.calls > 900 || aborted()) return null;
  }
  return null;
}

function buildTransportLegs(lvl, startCell) {
  if (!startCell) return null;
  const W = lvl.width, H = lvl.height;
  const key = (x, y, z) => x + "," + y + "," + z;
  const wallSet = new Set();
  for (const w of lvl.walls || []) {
    const zs = (w.z === undefined || w.allZ) ? [0, 1, 2] : [w.z];
    for (const z of zs) if (z >= 0 && z <= 4) wallSet.add(key(w.x, w.y, z));
  }
  const bridgeSet = new Set(), deck2Set = new Set(), deck3Set = new Set(), scaffSet = new Set(), moonSet = new Set();
  for (const b of lvl.bridges || []) bridgeSet.add(key(b.x, b.y, 2));
  for (const d of lvl.decks || []) (d.z === 3 ? deck3Set : deck2Set).add(key(d.x, d.y, d.z === 3 ? 3 : 2));
  for (const s of lvl.scaffolds || []) scaffSet.add(key(s.x, s.y, 3));
  for (const m of lvl.moonTiles || []) moonSet.add(key(m.x, m.y, 4));
  const rampCells = new Set();
  for (const r of lvl.ramps || []) {
    rampCells.add(key(r.x1, r.y1, r.z1 !== undefined ? r.z1 : 1));
    rampCells.add(key(r.x2, r.y2, r.z2 !== undefined ? r.z2 : 2));
  }
  const walkable = (x, y, z) => {
    if (x < 0 || y < 0 || x >= W || y >= H || z < 0 || z > 4) return false;
    if (wallSet.has(key(x, y, z))) return false;
    if (z <= 1) return true;
    if (z === 2) return bridgeSet.has(key(x, y, 2)) || deck2Set.has(key(x, y, 2)) || rampCells.has(key(x, y, 2));
    if (z === 3) return scaffSet.has(key(x, y, 3)) || deck3Set.has(key(x, y, 3)) || rampCells.has(key(x, y, 3));
    return moonSet.has(key(x, y, 4));
  };
  const transportEdges = [];
  for (const r of lvl.ramps || []) {
    const z1 = r.z1 !== undefined ? r.z1 : 1, z2 = r.z2 !== undefined ? r.z2 : 2;
    transportEdges.push([r.x1, r.y1, z1, r.x2, r.y2, z2]);
    transportEdges.push([r.x2, r.y2, z2, r.x1, r.y1, z1]);
  }
  for (const dh of lvl.dropHoles || []) {
    const a = dh.fromZ !== undefined ? dh.fromZ : (dh.z !== undefined ? dh.z : 1);
    const b = dh.toZ !== undefined ? dh.toZ : 0;
    transportEdges.push([dh.x, dh.y, a, dh.x, dh.y, b]);
    transportEdges.push([dh.x, dh.y, b, dh.x, dh.y, a]);
  }
  for (const p of lvl.portals || []) {
    const z1 = p.z1 !== undefined ? p.z1 : 1, z2 = p.z2 !== undefined ? p.z2 : 1;
    transportEdges.push([p.x1, p.y1, z1, p.x2, p.y2, z2]);
    transportEdges.push([p.x2, p.y2, z2, p.x1, p.y1, z1]);
  }
  (lvl.balloons || []).forEach(b => {
    const z1 = b.z1 !== undefined ? b.z1 : 1, z2 = b.z2 !== undefined ? b.z2 : 2;
    if (b.kind === "rope" || b.kind === "parachute") transportEdges.push([b.x2, b.y2, z2, b.x1, b.y1, z1]);
    else transportEdges.push([b.x1, b.y1, z1, b.x2, b.y2, z2]);
  });
  const transByFrom = new Map();
  for (const e of transportEdges) {
    const fk = key(e[0], e[1], e[2]);
    if (!transByFrom.has(fk)) transByFrom.set(fk, []);
    transByFrom.get(fk).push(e);
  }
  const dist = new Map();
  const sk = key(startCell.x, startCell.y, startCell.z);
  dist.set(sk, 0);
  const deque = [sk];
  while (deque.length) {
    const ck = deque.shift();
    const parts = ck.split(",").map(Number);
    const cx = parts[0], cy = parts[1], cz = parts[2];
    const cd = dist.get(ck);
    for (const dd of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dd[0], ny = cy + dd[1];
      if (!walkable(nx, ny, cz)) continue;
      const nk = key(nx, ny, cz);
      if (!dist.has(nk)) { dist.set(nk, cd); deque.unshift(nk); }
    }
    for (const e of (transByFrom.get(ck) || [])) {
      const nk = key(e[3], e[4], e[5]);
      if (!dist.has(nk) || dist.get(nk) > cd + 1) { dist.set(nk, cd + 1); deque.push(nk); }
    }
  }
  const groups = new Map();
  for (const f of lvl.fruits || []) {
    const z = zOf(f);
    const d = dist.get(key(f.x, f.y, z));
    const seg = d === undefined ? 999 : d;
    if (!groups.has(seg)) groups.set(seg, new Set());
    groups.get(seg).add(key(f.x, f.y, z));
  }
  if (groups.size < 2) return null;
  const segs = Array.from(groups.keys()).sort((a, b) => a - b).filter(s => s !== 999);
  if (groups.has(999)) segs.push(999);
  return segs.map(s => ({ fruitCells: groups.get(s) }));
}

function buildVariants(lvl, startCell) {
  const balloons = lvl.balloons || [];
  const balloonUp = balloons.find(b => (b.kind === "balloon" || !b.kind) && (b.z2 !== undefined ? b.z2 : 2) === 3);
  const hasMoon = !!(lvl.moonTiles && lvl.moonTiles.length);
  let balloonKey = null;
  if (balloonUp) {
    const bi = balloons.indexOf(balloonUp);
    balloonKey = balloonUp.id || `${bi}:${balloonUp.x1},${balloonUp.y1},${balloonUp.z1 !== undefined ? balloonUp.z1 : 1}`;
  }
  const rocketHome = balloons.find(b => b.kind === "rocket" && (b.z1 !== undefined ? b.z1 : 1) === 4);
  let homeGateLeg = null;
  if (rocketHome) {
    const sd = (lvl.switchDoors || []).find(d => d.x === rocketHome.x2 && d.y === rocketHome.y2 && (d.z === undefined || d.z === (rocketHome.z2 !== undefined ? rocketHome.z2 : 1)));
    if (sd) {
      const sw = (lvl.switches || []).find(s => s.id === (sd.switchId || sd.id) || (sd.color && s.color === sd.color));
      if (sw) homeGateLeg = { floors: [zOf(sw)], endCell: { x: sw.x, y: sw.y, z: zOf(sw) } };
    }
  }
  let variants;
  if (lvl.mars) {
    variants = [[{ floors: [1] }, { floors: [3] }, { floors: [0, 2] }], [{ floors: [0, 1, 2, 3] }]];
  } else if (hasMoon && balloonUp) {
    variants = [
      [{ floors: [1] }, { floors: [3, 4] }, { floors: [0, 2] }],
      [{ floors: [3, 4] }, { floors: [0, 1, 2] }],
      [{ floors: [0, 1, 2], forbid: [balloonKey] }, { floors: [3, 4] }],
      [{ floors: [0, 1, 2, 3, 4] }],
    ];
  } else if (hasMoon) {
    variants = [[{ floors: [0, 1, 2, 3] }, { floors: [4] }], [{ floors: [0, 1, 2, 3, 4] }]];
  } else {
    variants = [[{ floors: [0, 1, 2, 3, 4] }]];
  }
  const transportLegs = buildTransportLegs(lvl, startCell);
  if (transportLegs) variants.unshift(transportLegs);
  if (homeGateLeg) {
    const gated = variants.map(legs => [homeGateLeg, ...legs]);
    const plain = variants;
    variants = [...gated, ...plain];
  }
  return variants;
}

async function solveLevel(lvl) {
  const flag = { stop: false };
  let memHit = false;
  await new Promise((r) => setTimeout(r, 25));
  let heapStart = 0;
  try { heapStart = process.memoryUsage().heapUsed; } catch (e) { /* sin datos */ }
  const memExceeded = () => {
    try {
      const h = process.memoryUsage().heapUsed;
      return h > MEM_LIMIT_BYTES && h > heapStart + 256 * 1024 * 1024;
    } catch (e) { return false; }
  };
  const aborted = () => {
    if (flag.stop) return true;
    if (memExceeded()) { memHit = true; return true; }
    return false;
  };
  const timer = setTimeout(() => { flag.stop = true; }, PER_LEVEL_TIMEOUT_MS);
  const legsDeadline = Date.now() + 1200000; // 20 min de tramos
  const abortedLegs = () => aborted() || Date.now() > legsDeadline;
  const { clone: cloneS } = freshCloneOf(lvl);
  const startHead = cloneS.snake[0] ? { x: cloneS.snake[0].x, y: cloneS.snake[0].y, z: zOf(cloneS.snake[0]) } : null;
  const variants = buildVariants(lvl, startHead);
  {
    const { src: srcF, clone: cloneF } = freshCloneOf(lvl);
    // Intento completo rapido primero (3 min); si no sale, van los tramos y al final el completo grande.
    const fullDeadline = Date.now() + 180000; // 3 min completo rapido
    const abortedFull = () => aborted() || Date.now() > fullDeadline;
    const segFull = await cloneF.findSolutionPathAsync(FULL_BUDGET, null, abortedFull);
    if (segFull && !aborted()) {
      const { clone: cloneV } = freshCloneOf(lvl);
      if (srcF._replayDirs(cloneV, segFull) && (cloneV.isLevelWon || cloneV.isEnteringPortal)) {
        clearTimeout(timer);
        return finishRoute(lvl, srcF, segFull);
      }
    }
    if (aborted()) { clearTimeout(timer); return { ok: false, reason: memHit ? "OOM memoria cortada (heap)" : "timeout" }; }
  }
  try {
    for (const sortMode of ["short", "long"]) {
    for (let vi = 0; vi < variants.length; vi++) {
      if (aborted()) break;
      const { src, clone } = freshCloneOf(lvl);
      const legs = variants[vi];
      const route = [];
      const state = { calls: 0, sortMode };
      let ok = true;
      for (const leg of legs) {
        if (aborted()) { ok = false; break; }
        const list = (clone.fruits || []).filter(f => !f.collected && (leg.fruitCells ? leg.fruitCells.has(f.x + "," + f.y + "," + zOf(f)) : leg.floors.includes(zOf(f))))
          .map(f => ({ x: f.x, y: f.y, z: zOf(f) }));
        if (list.length) {
          const segLeg = await eatLegGen(src, clone, list, 0, state, abortedLegs);
          if (!segLeg || aborted()) { ok = false; break; }
          route.push(...segLeg);
        }
        if (leg.endCell) {
          const he = clone.snake[0];
          if (!(he.x === leg.endCell.x && he.y === leg.endCell.y && he.z === leg.endCell.z)) {
            const segEnd = await clone.findSolutionPathAsync(1800000, { endCell: leg.endCell, forbidBalloonIds: leg.forbid }, abortedLegs);
            if (!segEnd || aborted()) { ok = false; break; }
            if (!src._replayDirs(clone, segEnd)) { ok = false; break; }
            route.push(...segEnd);
          }
        }
      }
      if (!ok || aborted()) continue;
      if (clone.isLevelWon || clone.isEnteringPortal) {
        clearTimeout(timer);
        return finishRoute(lvl, src, route);
      }
      const exit = lvl.exit;
      if (!exit) continue;
      const remAll = (clone.fruits || []).filter(f => !f.collected).map(f => ({ x: f.x, y: f.y, z: zOf(f) }));
      let segF = await clone.findSolutionPathAsync(2500000, { requiredFruits: remAll, endCell: { x: exit.x, y: exit.y, z: zOf(exit) } }, abortedLegs);
      if (!segF && !aborted()) segF = await clone.findSolutionPathAsync(2500000, { endCell: { x: exit.x, y: exit.y, z: zOf(exit) }, requireAllFruits: true }, abortedLegs);
      if (!segF || aborted()) continue;
      if (!src._replayDirs(clone, segF)) continue;
      route.push(...segF);
      if (!(clone.isLevelWon || clone.isEnteringPortal)) continue;
      return finishRoute(lvl, src, route);
    }
    }
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, reason: "error: " + e.message };
  }
  if (!aborted()) {
    // Respaldo final: solver completo con plazo grande (recortado por el timeout por nivel).
    try {
      const { src: srcB, clone: cloneB } = freshCloneOf(lvl);
      const bigDeadline = Date.now() + FULL_DEADLINE_MS;
      const abortedBig = () => aborted() || Date.now() > bigDeadline;
      const segBig = await cloneB.findSolutionPathAsync(FULL_BUDGET, null, abortedBig);
      if (segBig && !aborted()) {
        const { clone: cloneBV } = freshCloneOf(lvl);
        if (srcB._replayDirs(cloneBV, segBig) && (cloneBV.isLevelWon || cloneBV.isEnteringPortal)) {
          clearTimeout(timer);
          return finishRoute(lvl, srcB, segBig);
        }
      }
    } catch (e) { /* cae al fallo final */ }
  }
  clearTimeout(timer);
  return { ok: false, reason: memHit ? "OOM memoria cortada (heap)" : (flag.stop ? "timeout" : "sin ruta en variantes ni completo") };
}

function finishRoute(lvl, src, route) {
  if (!route.length) return { ok: false, reason: "ruta vacia" };
  const sol = route.map(DIRCH).join("");
  if (sol.includes("?")) return { ok: false, reason: "dir rara en ruta" };
  const { clone: clone2 } = freshCloneOf(lvl);
  if (!src._replayDirs(clone2, route)) return { ok: false, reason: "replay invalido" };
  if (!(clone2.isLevelWon || clone2.isEnteringPortal)) return { ok: false, reason: "no gana al replay" };
  return { ok: true, sol, len: route.length };
}

async function main() {
  const args = process.argv.slice(2).filter((a, i, arr) => arr[i - 1] !== "--worker" && arr[i - 1] !== "--workers");
  const nums = args.filter(a => /^\d+$/.test(a)).map(Number);
  const from = nums.length >= 1 ? nums[0] : 1;
  const to = nums.length >= 2 ? nums[1] : 300;
  const fresh = args.includes("--fresh");
  let sols = {};
  let base = {};
  if (!fresh && WORKERS > 1 && fs.existsSync(BASE_OUT)) {
    try { base = JSON.parse(fs.readFileSync(BASE_OUT, "utf8")); } catch (e) { base = {}; }
  }
  if (!fresh && fs.existsSync(OUT)) {
    try { sols = JSON.parse(fs.readFileSync(OUT, "utf8")); log(`resume w${WORKER}: ${Object.keys(sols).length} propias + ${Object.keys(base).length} base`); } catch (e) { sols = {}; }
  }
  let fails = {};
  if (!fresh && fs.existsSync(FAILS)) {
    try { fails = JSON.parse(fs.readFileSync(FAILS, "utf8")); } catch (e) { fails = {}; }
  }
  let done = 0, failed = 0, skipped = 0;
  const ids = [];
  for (let id = from; id <= to; id++) ids.push(id);
  if (WORKERS > 1) {
    // Orden aleatorio por shard: cosecha niveles fáciles de todo el rango
    // antes de chocar con los duros que cortan por memoria.
    let seed = (WORKER + 1) * 2654435761 >>> 0;
    const runSeed = Number(process.env.GITHUB_RUN_ID || 0);
    if (runSeed) seed ^= runSeed >>> 0; // cada tanda ataca en otro orden
    const rnd = () => {
      seed ^= seed << 13; seed >>>= 0;
      seed ^= seed >> 17;
      seed ^= seed << 5; seed >>>= 0;
      return seed / 4294967296;
    };
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = ids[i]; ids[i] = ids[j]; ids[j] = t;
    }
  }
  for (const id of ids) {
    if (WORKERS > 1 && (id % WORKERS) !== WORKER) { skipped++; continue; }
    if (sols[String(id)] || base[String(id)] || fails[String(id)]) { skipped++; continue; }
    const lvl = ALL0.find(l => l.id === id);
    if (!lvl) continue;
    const t0 = Date.now();
    const r = await solveLevel(lvl);
    const dt = Math.round((Date.now() - t0) / 1000);
    if (r.ok) {
      sols[String(id)] = r.sol;
      fs.writeFileSync(OUT, JSON.stringify(sols));
      done++;
      log(`L${id}: OK len=${r.len} (${dt}s)`);
    } else {
      failed++;
      fails[String(id)] = r.reason;
      try { fs.writeFileSync(FAILS, JSON.stringify(fails)); } catch (e) { }
      log(`L${id}: FALLO ${r.reason} (${dt}s)`);
    }
  }
  log(`fin: ok=${done} fallos=${failed} ya=${skipped} total=${Object.keys(sols).length + Object.keys(base).length}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
