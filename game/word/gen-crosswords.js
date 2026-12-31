/* ============================================================
   离线生成 5 档 60 关纵横填字网格（Crossword）
   运行：node gen-crosswords.js > crosswords-data.js
   规则：所有横/竖连续 2+ 字母段必须是词条，横竖必须有交叉，网格连通。
   ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

global.window = {};
require(path.join(__dirname, 'words-data.js'));
const { tiers, words } = global.window.WORD_DATA;

function seeded(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function shuffle(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function key(r, c) { return r + ',' + c; }

function canPlace(grid, word, r, c, dir) {
  const dr = dir === 'D' ? 1 : 0;
  const dc = dir === 'A' ? 1 : 0;
  let cross = 0;
  const cells = [];
  for (let i = 0; i < word.length; i++) {
    const rr = r + dr * i, cc = c + dc * i;
    const cur = grid.get(key(rr, cc));
    if (cur !== undefined) {
      if (cur !== word[i]) return null;
      // 交叉格沿本词方向不得紧邻旧字母：防止同方向重叠或粘连
      if (grid.has(key(rr - dr, cc - dc)) || grid.has(key(rr + dr, cc + dc))) return null;
      cross++;
    } else {
      // 垂直于词方向的前后格必须为空，避免平行粘连产生非法词条
      const pr = dir === 'A' ? rr - 1 : rr, pc = dir === 'A' ? cc : cc - 1;
      const nr = dir === 'A' ? rr + 1 : rr, nc = dir === 'A' ? cc : cc + 1;
      if (grid.has(key(pr, pc)) || grid.has(key(nr, nc))) return null;
    }
    cells.push([rr, cc]);
  }
  // 沿词方向的前后格也必须为空
  if (grid.has(key(r - dr, c - dc)) || grid.has(key(r + dr * word.length, c + dc * word.length))) return null;
  return { cross, cells };
}

function place(grid, word, r, c, dir, info) {
  const dr = dir === 'D' ? 1 : 0;
  const dc = dir === 'A' ? 1 : 0;
  for (let i = 0; i < word.length; i++) grid.set(key(r + dr * i, c + dc * i), word[i]);
  return { word, r, c, dir, cross: info.cross };
}

function bounds(placed) {
  let minR = Infinity, minC = Infinity, maxR = -Infinity, maxC = -Infinity;
  for (const p of placed) {
    const dr = p.dir === 'D' ? 1 : 0, dc = p.dir === 'A' ? 1 : 0;
    for (let i = 0; i < p.word.length; i++) {
      const r = p.r + dr * i, c = p.c + dc * i;
      minR = Math.min(minR, r); maxR = Math.max(maxR, r);
      minC = Math.min(minC, c); maxC = Math.max(maxC, c);
    }
  }
  return { minR, minC, maxR, maxC, h: maxR - minR + 1, w: maxC - minC + 1 };
}

function bestPlacement(grid, placed, word, rnd, forceDir) {
  const candidates = [];
  for (let i = 0; i < word.length; i++) {
    for (const p of placed) {
      const pdir = p.dir === 'D' ? 1 : 0, pdc = p.dir === 'A' ? 1 : 0;
      for (let j = 0; j < p.word.length; j++) {
        if (p.word[j] !== word[i]) continue;
        const ar = p.r + pdir * j, ac = p.c + pdc * j;
        const dirs = forceDir ? [forceDir] : [p.dir === 'A' ? 'D' : 'A'];
        for (const dir of dirs) {
          const dr = dir === 'D' ? 1 : 0, dc = dir === 'A' ? 1 : 0;
          const r = ar - dr * i, c = ac - dc * i;
          const info = canPlace(grid, word, r, c, dir);
          if (!info || info.cross < 1) continue;
          const b = bounds(placed.concat([{ word, r, c, dir }]));
          if (b.h > 13 || b.w > 13) continue;
          const score = info.cross * 14 - (b.h * b.w) * 0.45 - Math.max(0, b.w - 11) * 3 - Math.max(0, b.h - 11) * 3 + rnd() * 1.5;
          candidates.push({ r, c, dir, info, score });
        }
      }
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

function tryBuild(pool, target, seed) {
  const rnd = seeded(seed);
  const order = shuffle(pool, rnd);
  const used = new Set();
  const first = order[0][0];
  used.add(first);
  const grid = new Map();
  const placed = [place(grid, first, 0, 0, 'A', { cross: 0 })];

  for (let k = 1; k < target; k++) {
    let best = null;
    const forceDir = k === 1 ? 'D' : null;
    for (const entry of order) {
      if (used.has(entry[0])) continue;
      const pick = bestPlacement(grid, placed, entry[0], rnd, forceDir);
      if (!pick) continue;
      if (!best || pick.score + (pick.info.cross >= 2 ? 5 : 0) > best.score) {
        best = { entry, pick };
      }
    }
    if (!best) return null;
    used.add(best.entry[0]);
    placed.push(place(grid, best.entry[0], best.pick.r, best.pick.c, best.pick.dir, best.pick.info));
  }

  const list = order.filter(x => used.has(x[0]));
  const b = bounds(placed);
  if (b.h > 13 || b.w > 13) return null;
  const hasA = placed.some(p => p.dir === 'A');
  const hasD = placed.some(p => p.dir === 'D');
  if (!hasA || !hasD) return null;

  // 归一化坐标到 (0,0)
  const norm = new Map();
  for (const [k, v] of grid) {
    const [r, c] = k.split(',').map(Number);
    norm.set(key(r - b.minR, c - b.minC), v);
  }
  const normPlaced = placed.map(p => Object.assign({}, p, { r: p.r - b.minR, c: p.c - b.minC }));

  // 生成编号：按行优先，左/上无格且有延续格
  const holes = new Set();
  for (let r = 0; r < b.h; r++) {
    for (let c = 0; c < b.w; c++) {
      if (!norm.has(key(r, c))) holes.add(r + ',' + c);
    }
  }
  const rows = [];
  let num = 0;
  const starts = new Map();
  for (let r = 0; r < b.h; r++) {
    for (let c = 0; c < b.w; c++) {
      if (!norm.has(key(r, c))) continue;
      const isA = !norm.has(key(r, c - 1)) && norm.has(key(r, c + 1));
      const isD = !norm.has(key(r - 1, c)) && norm.has(key(r + 1, c));
      if (isA || isD) {
        num++;
        starts.set(key(r, c), num);
      }
    }
  }
  const entries = [];
  for (const p of normPlaced) {
    const n = starts.get(key(p.r, p.c));
    if (!n) return null;
    const meta = list.find(x => x[0] === p.word);
    entries.push({
      num: n, dir: p.dir, row: p.r, col: p.c,
      len: p.word.length, answer: p.word,
      pos: meta[1], zh: meta[2]
    });
  }
  entries.sort((a, b) => a.num - b.num || (a.dir === 'A' ? -1 : 1));

  // 校验：所有连续段都被词条覆盖，且横竖交叉连通
  const coverA = new Set(), coverD = new Set();
  for (const e of entries) {
    const dr = e.dir === 'D' ? 1 : 0, dc = e.dir === 'A' ? 1 : 0;
    for (let i = 0; i < e.len; i++) {
      const k = key(e.row + dr * i, e.col + dc * i);
      if (norm.get(k) !== e.answer[i]) return null;
      (e.dir === 'A' ? coverA : coverD).add(k);
    }
  }
  if (coverA.size + coverD.size - crossCount(norm, coverA, coverD) !== norm.size) return null;

  // 连通性
  const cellEntries = new Map();
  for (const e of entries) {
    const dr = e.dir === 'D' ? 1 : 0, dc = e.dir === 'A' ? 1 : 0;
    for (let i = 0; i < e.len; i++) {
      const k = key(e.row + dr * i, e.col + dc * i);
      if (!cellEntries.has(k)) cellEntries.set(k, []);
      cellEntries.get(k).push(e);
    }
  }
  const seenE = new Set([entries[0]]);
  const stack = [entries[0]];
  while (stack.length) {
    const e = stack.pop();
    const dr = e.dir === 'D' ? 1 : 0, dc = e.dir === 'A' ? 1 : 0;
    for (let i = 0; i < e.len; i++) {
      for (const nb of cellEntries.get(key(e.row + dr * i, e.col + dc * i)) || []) {
        if (!seenE.has(nb)) { seenE.add(nb); stack.push(nb); }
      }
    }
  }
  if (seenE.size !== entries.length) return null;

  const gridArr = [];
  for (let r = 0; r < b.h; r++) {
    let line = '';
    for (let c = 0; c < b.w; c++) line += (norm.get(key(r, c)) || '.').toUpperCase();
    gridArr.push(line);
  }
  const crosses = placed.reduce((s, p) => s + p.cross, 0);
  return { grid: gridArr, size: b.w + 'x' + b.h, entries, crosses };
}

function crossCount(norm, a, d) {
  let n = 0;
  for (const k of a) if (d.has(k) && norm.has(k)) n++;
  return n;
}

// 确定性预置字母：编号起点 / 横竖交叉格 / 随机格都可能出现
// 难度按档位递减预置密度，同时保证每条词至少 1 个预置且留至少 2 个空格
const GIVEN_RATIO = { primary: 0.56, junior: 0.48, senior: 0.40, cet4: 0.34, cet6: 0.30 };
function pickGivens(p, tierId, seed) {
  const rnd = seeded(seed);
  const all = [];
  p.grid.forEach((line, r) => {
    [...line].forEach((ch, c) => { if (ch !== '.') all.push(key(r, c)); });
  });
  const eCells = new Map();
  const startKeys = new Set();
  for (const e of p.entries) {
    startKeys.add(key(e.row, e.col));
    const dr = e.dir === 'D' ? 1 : 0, dc = e.dir === 'A' ? 1 : 0;
    const ks = [];
    for (let i = 0; i < e.len; i++) {
      const k = key(e.row + dr * i, e.col + dc * i);
      ks.push(k);
      if (!eCells.has(k)) eCells.set(k, []);
      eCells.get(k).push(e);
    }
    eCells.set('E:' + e.num + e.dir, ks);
  }
  const crossKeys = all.filter((k) => (eCells.get(k) || []).length > 1);
  const startOnly = all.filter((k) => startKeys.has(k) && (eCells.get(k) || []).length === 1);
  const randomKeys = all.filter((k) => !startKeys.has(k) && (eCells.get(k) || []).length === 1);
  const givens = new Set();
  const canAdd = (k) => {
    if (givens.has(k)) return false;
    for (const e of eCells.get(k) || []) {
      const ks = eCells.get('E:' + e.num + e.dir) || [];
      const blanks = ks.filter((x) => !givens.has(x)).length - 1;
      if (blanks < 2) return false;
    }
    return true;
  };
  // 1) 每条词先给 1 个预置：优先交叉格，其次编号起点
  for (const e of shuffle(p.entries.slice(), rnd)) {
    const ks = eCells.get('E:' + e.num + e.dir) || [];
    const ranked = ks.slice().sort((a, b) =>
      ((eCells.get(b) || []).length > 1 ? 2 : (startKeys.has(b) ? 1 : 0)) -
      ((eCells.get(a) || []).length > 1 ? 2 : (startKeys.has(a) ? 1 : 0)) + (rnd() - 0.5) * 0.4
    );
    const pick = ranked.find((k) => canAdd(k));
    if (pick) givens.add(pick);
  }
  // 2) 交叉格 / 编号起点 / 随机格按配额补足，三类位置都会出现预置字母
  const target = Math.max(givens.size, Math.round(all.length * (GIVEN_RATIO[tierId] || 0.35)));
  const take = (pool, quota) => {
    let added = 0;
    for (const k of shuffle(pool, rnd)) {
      if (added >= quota || givens.size >= target) break;
      if (canAdd(k)) { givens.add(k); added++; }
    }
  };
  const need = Math.max(0, target - givens.size);
  take(crossKeys, Math.round(need * 0.45));
  take(startOnly, Math.round(need * 0.25));
  take(randomKeys, need);
  take(shuffle(all, rnd), need);
  return [...givens].sort((a, b) => {
    const [ar, ac] = a.split(',').map(Number), [br, bc] = b.split(',').map(Number);
    return ar - br || ac - bc;
  });
}

const out = {};
for (const tier of tiers) {
  const all = words[tier.id];
  const expect = tier.stages * tier.perStage;
  if (all.length !== expect) throw new Error(tier.id + ' word count mismatch: ' + all.length + ' vs ' + expect);
  const usedGlobal = new Set();
  const uncovered = new Set(all.map(x => x[0]));
  out[tier.id] = [];
  for (let s = 0; s < tier.stages; s++) {
    const fresh = all.filter(x => !usedGlobal.has(x[0]));
    const pools = fresh.length >= tier.perStage ? [fresh, all] : [all];
    let best = null, bestScore = -Infinity;
    for (const pool of pools) {
      for (let seed = 1; seed <= 160; seed++) {
        const res = tryBuild(pool, tier.perStage, seed * 7919 + s * 131 + tier.id.length * 17);
        if (!res) continue;
        const usedHere = res.entries.map(e => e.answer);
        const newCnt = usedHere.filter(w => !usedGlobal.has(w)).length;
        const score = res.crosses * 10 + newCnt * 6 - res.grid.length * res.grid[0].length * 0.2;
        if (score > bestScore) { bestScore = score; best = res; }
        if (newCnt === tier.perStage && res.crosses >= tier.perStage && seed > 24) break;
      }
      if (best && best.entries.every(e => !usedGlobal.has(e.answer))) break;
    }
    if (!best) throw new Error('Cannot build ' + tier.id + ' stage ' + (s + 1));
    best.givens = pickGivens(best, tier.id, s * 3571 + tier.id.length * 911 + 17);
    for (const e of best.entries) { usedGlobal.add(e.answer); uncovered.delete(e.answer); }
    out[tier.id].push(best);
  }
  console.log(tier.id, 'words covered', all.length - uncovered.size, '/', all.length, 'reused-gap', uncovered.size);
}

// 最终严格校验：任意两词只能单点交叉，且不得同方向共享格
function cellsOf(e) {
  const s = new Set(), dr = e.dir === 'D' ? 1 : 0, dc = e.dir === 'A' ? 1 : 0;
  for (let i = 0; i < e.len; i++) s.add(key(e.row + dr * i, e.col + dc * i));
  return s;
}
for (const tier of tiers) {
  out[tier.id].forEach((p, s) => {
    const sets = p.entries.map(cellsOf);
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        let shared = 0;
        for (const k of sets[i]) if (sets[j].has(k)) shared++;
        if (shared > 1 || (p.entries[i].dir === p.entries[j].dir && shared > 0)) {
          throw new Error('Illegal overlap ' + tier.id + ' stage ' + (s + 1) + ' ' + p.entries[i].answer + '/' + p.entries[j].answer);
        }
      }
    }
  });
}

const header = `/* ============================================================
   纵横填字 · 60 关固定网格数据（离线生成，确定性可复现）
   每格为大写字母或 '.'（黑格）；entries 为横(A)/竖(D)词条；
   givens 为预置字母格坐标（编号/交叉/随机位置），无中文线索
   ============================================================ */
`;
fs.writeFileSync(path.join(__dirname, 'crosswords-data.js'), header + 'window.CROSSWORDS = ' + JSON.stringify(out) + ';\n');

// 汇总统计
for (const tier of tiers) {
  const arr = out[tier.id];
  const sizes = arr.map(x => x.size);
  const crosses = arr.reduce((s, x) => s + x.crosses, 0);
  const minC = Math.min(...arr.map(x => x.crosses));
  const maxC = Math.max(...arr.map(x => x.crosses));
  const givenCounts = arr.map(x => x.givens.length);
  console.log(tier.id, 'stages', arr.length, 'sizes', sizes.join(' '), 'crosses avg', (crosses / arr.length).toFixed(1), 'min', minC, 'max', maxC,
    'givens avg', (givenCounts.reduce((a, b) => a + b, 0) / arr.length).toFixed(1));
  arr.forEach((p, s) => {
    const g = new Set(p.givens);
    const cells = new Set();
    p.grid.forEach((line, r) => [...line].forEach((ch, c) => { if (ch !== '.') cells.add(key(r, c)); }));
    for (const k of g) if (!cells.has(k)) throw new Error('Bad given coord ' + tier.id + ' stage ' + (s + 1) + ' ' + k);
    for (const e of p.entries) {
      const dr = e.dir === 'D' ? 1 : 0, dc = e.dir === 'A' ? 1 : 0;
      let given = 0;
      for (let i = 0; i < e.len; i++) if (g.has(key(e.row + dr * i, e.col + dc * i))) given++;
      if (given < 1 || e.len - given < 2) throw new Error('Bad given coverage ' + tier.id + ' stage ' + (s + 1) + ' ' + e.answer + ' ' + given);
    }
  });
}
console.log('TOTAL_STAGES', tiers.reduce((s, t) => s + t.stages, 0));
