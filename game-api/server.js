#!/usr/bin/env node
/* 数独记录服务：按玩家 id 各存一份 JSON，零依赖
   生产：/opt/game-api/server.js，监听 127.0.0.1:8802，nginx 反代 /api/
   本地：STATIC_DIR=../site/game PORT=8765 DATA_DIR=/tmp/game-api-data node server.js */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 8802);
const DATA_DIR = process.env.DATA_DIR || '/opt/game-api/data';
const STATIC_DIR = process.env.STATIC_DIR || '';

const ID_RE = /^[A-Za-z0-9_-]{6,40}$/;
const MAX_BODY = 128 * 1024;
const LEVELS = ['easy', 'medium', 'hard', 'expert'];
const SIZES = [3, 4, 6, 9];
const WORD_TIERS = ['primary', 'junior', 'senior', 'cet4', 'cet6'];
const WORD_DATA_DIR = path.join(DATA_DIR, 'word');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(WORD_DATA_DIR, { recursive: true });

function playerFile(id) {
  return path.join(DATA_DIR, id + '.json');
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function toInt(v) {
  const n = Math.round(Number(v) || 0);
  return n > 0 ? n : 0;
}

function cleanBest(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  Object.keys(obj).slice(0, 64).forEach((k) => {
    if (!/^(3|4|6|9)x(easy|medium|hard|expert)$/.test(k)) return;
    const v = obj[k];
    if (!v || typeof v.time !== 'number' || !isFinite(v.time)) return;
    out[k] = {
      time: toInt(v.time),
      errors: toInt(v.errors),
      hints: toInt(v.hints),
      date: toInt(v.date)
    };
  });
  return out;
}

function cleanDaily(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  Object.keys(obj).slice(0, 1500).forEach((k) => {
    if (!/^\d{8}$/.test(k)) return;
    const v = obj[k];
    if (!v || typeof v.time !== 'number' || !isFinite(v.time)) return;
    out[k] = {
      time: toInt(v.time),
      errors: toInt(v.errors),
      hints: toInt(v.hints),
      level: LEVELS.indexOf(v.level) >= 0 ? v.level : 'medium'
    };
  });
  return out;
}

function cleanHistory(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  arr.slice(0, 80).forEach((h) => {
    if (!h || typeof h.t !== 'number' || !isFinite(h.t)) return;
    out.push({
      t: toInt(h.t),
      size: SIZES.indexOf(h.size) >= 0 ? h.size : 9,
      level: LEVELS.indexOf(h.level) >= 0 ? h.level : 'medium',
      mode: h.mode === 'daily' ? 'daily' : 'practice',
      time: toInt(h.time),
      errors: toInt(h.errors),
      hints: toInt(h.hints),
      perfect: !!h.perfect
    });
  });
  return out;
}

function cleanStats(obj) {
  const s = obj || {};
  return {
    games: toInt(s.games),
    wins: toInt(s.wins),
    seconds: toInt(s.seconds)
  };
}

function cleanName(v, fallback) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 24);
  return s || fallback;
}

// ---------------- 排行榜 ----------------
// 不同宫数、不同难度的用时不可直接比较，折算成“相对速度分”（越小越快）：
// 分数 = 用时 ÷ (该宫数参考用时 × 难度系数)。仅用于排序，展示仍是原始用时。
const SIZE_BASE = { 3: 8, 4: 18, 6: 70, 9: 240 };
const LEVEL_MULT = { easy: 1, medium: 1.5, hard: 2.2, expert: 3.2 };

function speedScore(e) {
  return e.time / ((SIZE_BASE[e.size] || 240) * (LEVEL_MULT[e.level] || 1));
}

function compareEntry(a, b) {
  if (a.score !== b.score) return a.score - b.score;
  if (a.time !== b.time) return a.time - b.time;
  if (a.errors !== b.errors) return a.errors - b.errors;
  return a.hints - b.hints;
}

let lbCache = { at: 0, entries: null };
const LB_TTL = 15000;

function collectEntries() {
  const now = Date.now();
  if (lbCache.entries && now - lbCache.at < LB_TTL) return lbCache.entries;
  const entries = [];
  let files = [];
  try { files = fs.readdirSync(DATA_DIR); } catch (e) { files = []; }
  files.forEach((f) => {
    if (!/\.json$/.test(f)) return;
    const id = f.slice(0, -5);
    if (!ID_RE.test(id)) return;
    const p = readJson(path.join(DATA_DIR, f), null);
    if (!p || typeof p !== 'object') return;
    const name = cleanName(p.name, '玩家 ' + id.slice(-4).toUpperCase());
    const best = p.best && typeof p.best === 'object' ? p.best : {};
    Object.keys(best).forEach((k) => {
      const m = k.match(/^(3|4|6|9)x(easy|medium|hard|expert)$/);
      if (!m) return;
      const v = best[k];
      if (!v || typeof v.time !== 'number' || !isFinite(v.time) || v.time <= 0) return;
      entries.push({
        id,
        name,
        size: Number(m[1]),
        level: m[2],
        time: Math.round(v.time),
        errors: toInt(v.errors),
        hints: toInt(v.hints),
        date: toInt(v.date)
      });
    });
  });
  lbCache = { at: now, entries };
  return entries;
}

function leaderboard(sizeFilter, playerId) {
  const entries = collectEntries();
  const bestById = {};
  entries.forEach((e) => {
    if (sizeFilter && e.size !== sizeFilter) return;
    if (e.score == null) e.score = speedScore(e);
    const cur = bestById[e.id];
    if (!cur || compareEntry(e, cur) < 0) bestById[e.id] = e;
  });
  const list = Object.values(bestById).sort(compareEntry);
  const pick = (e) => ({
    name: e.name, size: e.size, level: e.level, time: e.time,
    errors: e.errors, hints: e.hints, date: e.date
  });
  const rows = list.slice(0, 10).map((e, i) => Object.assign({ rank: i + 1, me: !!playerId && e.id === playerId }, pick(e)));
  let me = null;
  if (playerId) {
    const idx = list.findIndex((e) => e.id === playerId);
    if (idx >= 0) me = Object.assign({ rank: idx + 1 }, pick(list[idx]));
  }
  return { rows, me, total: list.length };
}

// 同一玩家多条记录合并：最佳取更小用时，历史按 (时间|尺寸|难度|用时) 去重
function mergeRecords(prev, inc) {
  const cur = prev || {};
  const curStats = cleanStats(cur.stats);
  const incStats = cleanStats(inc && inc.stats);
  const best = Object.assign({}, cur.best || {});
  const incBest = cleanBest(inc && inc.best);
  Object.keys(incBest).forEach((k) => {
    if (!best[k] || incBest[k].time < best[k].time) best[k] = incBest[k];
  });
  const daily = Object.assign({}, cur.daily || {});
  const incDaily = cleanDaily(inc && inc.daily);
  Object.keys(incDaily).forEach((k) => {
    if (!daily[k] || incDaily[k].time < daily[k].time) daily[k] = incDaily[k];
  });
  const map = {};
  (cur.history || []).concat(cleanHistory(inc && inc.history)).forEach((h) => {
    map[h.t + '|' + h.size + '|' + h.level + '|' + h.time] = h;
  });
  const history = Object.values(map).sort((a, b) => b.t - a.t).slice(0, 40);
  return {
    id: cur.id,
    name: cleanName(inc && inc.name, cur.name || ''),
    best,
    daily,
    stats: {
      games: Math.max(curStats.games, incStats.games),
      wins: Math.max(curStats.wins, incStats.wins),
      seconds: Math.max(curStats.seconds, incStats.seconds)
    },
    history,
    createdAt: cur.createdAt || Date.now(),
    updatedAt: Date.now()
  };
}

// ---------------- 英文填词：独立档案与排行榜 ----------------
// 词游档案放在 DATA_DIR/word/<id>.json，与数独记录完全隔离，不互相覆盖。
const WORD_KEY_RE = /^(primary|junior|senior|cet4|cet6)-(\d{1,2})$/;

function wordPlayerFile(id) {
  return path.join(WORD_DATA_DIR, id + '.json');
}

function cleanWordProgress(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  Object.keys(obj).slice(0, 120).forEach((k) => {
    if (!WORD_KEY_RE.test(k)) return;
    const v = obj[k];
    if (!v || typeof v.time !== 'number' || !isFinite(v.time) || v.time <= 0) return;
    out[k] = {
      stars: Math.min(3, Math.max(1, toInt(v.stars) || 1)),
      time: toInt(v.time),
      errors: toInt(v.errors),
      hints: toInt(v.hints),
      words: toInt(v.words),
      date: toInt(v.date)
    };
  });
  return out;
}

function cleanWordHistory(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  arr.slice(0, 80).forEach((h) => {
    if (!h || typeof h !== 'object' || !WORD_KEY_RE.test(String(h.key || ''))) return;
    out.push({
      key: String(h.key),
      stars: Math.min(3, Math.max(1, toInt(h.stars) || 1)),
      time: toInt(h.time),
      errors: toInt(h.errors),
      hints: toInt(h.hints),
      points: toInt(h.points),
      t: toInt(h.t)
    });
  });
  return out;
}

function cleanWordStats(obj) {
  const s = obj || {};
  return {
    words: toInt(s.words),
    stages: toInt(s.stages),
    stars: toInt(s.stars),
    points: toInt(s.points),
    seconds: toInt(s.seconds)
  };
}

// 错题本间隔重复卡片：以单词为键，记录熟练度与下次复习时间
function cleanSrs(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  Object.keys(obj).slice(0, 600).forEach((w) => {
    if (!/^[a-z]{2,16}$/.test(w)) return;
    const c = obj[w];
    if (!c || typeof c !== 'object') return;
    const zh = String(c.zh || '').trim().slice(0, 80);
    if (!zh) return;
    out[w] = {
      w,
      pos: String(c.pos || '').trim().slice(0, 16),
      zh,
      tier: WORD_TIERS.indexOf(c.tier) >= 0 ? c.tier : 'primary',
      lvl: Math.min(5, Math.max(0, toInt(c.lvl))),
      due: toInt(c.due),
      miss: toInt(c.miss),
      hit: toInt(c.hit),
      last: toInt(c.last),
      src: String(c.src || '').slice(0, 24)
    };
  });
  return out;
}

// 同一关重复提交：星数取高，同星数下用时/失误/提示取低
function mergeWordRecords(prev, inc) {
  const cur = prev || {};
  const progress = Object.assign({}, cur.progress || {});
  const incProgress = cleanWordProgress(inc && inc.progress);
  Object.keys(incProgress).forEach((k) => {
    const a = progress[k], b = incProgress[k];
    if (!a || b.stars > a.stars ||
        (b.stars === a.stars && (b.time < a.time ||
        (b.time === a.time && (b.errors + b.hints) < (a.errors + a.hints))))) {
      progress[k] = b;
    }
  });
  const map = {};
  (cur.history || []).concat(cleanWordHistory(inc && inc.history)).forEach((h) => {
    map[h.key + '|' + h.t + '|' + h.stars] = h;
  });
  const history = Object.values(map).sort((a, b) => b.t - a.t).slice(0, 40);
  // 统计以已确认的通关记录为准重算，避免客户端上报不一致
  const computed = { words: 0, stages: 0, stars: 0, points: 0, seconds: 0 };
  Object.keys(progress).forEach((k) => {
    const v = progress[k];
    computed.stages += 1;
    computed.words += toInt(v.words);
    computed.stars += v.stars;
    computed.points += toInt(v.words) * 10 + v.stars * 20;
    computed.seconds += toInt(v.time);
  });
  const oldStats = cleanWordStats(cur.stats);
  // 错词卡按最后复习时间取新；时间相同取熟练度更高的
  const srs = cleanSrs(cur.srs);
  const incSrs = cleanSrs(inc && inc.srs);
  Object.keys(incSrs).forEach((w) => {
    const a = srs[w], b = incSrs[w];
    if (!a || b.last > a.last || (b.last === a.last && b.lvl > a.lvl)) srs[w] = b;
  });
  return {
    id: cur.id,
    name: cleanName(inc && inc.name, cur.name || ''),
    progress,
    stats: cleanWordStats({
      words: Math.max(oldStats.words, computed.words),
      stages: Math.max(oldStats.stages, computed.stages),
      stars: Math.max(oldStats.stars, computed.stars),
      points: Math.max(oldStats.points, computed.points),
      seconds: Math.max(oldStats.seconds, computed.seconds)
    }),
    history,
    srs,
    srsReviews: Math.max(toInt(cur.srsReviews), toInt(inc && inc.srsReviews)),
    createdAt: cur.createdAt || Date.now(),
    updatedAt: Date.now()
  };
}

// 排行榜口径：星数多的在前 → 通关关数多的在前 → 累计用时少的在前
function wordRankCompare(a, b) {
  if (a.stars !== b.stars) return b.stars - a.stars;
  if (a.stages !== b.stages) return b.stages - a.stages;
  if (a.time !== b.time) return a.time - b.time;
  return a.points - b.points;
}

let wordLbCache = { at: 0, entries: null };
const WORD_LB_TTL = 15000;

function wordRankOf(p, tierFilter) {
  const progress = p.progress && typeof p.progress === 'object' ? p.progress : {};
  const keys = Object.keys(progress).filter((k) => {
    const m = k.match(WORD_KEY_RE);
    if (!m) return false;
    return !tierFilter || m[1] === tierFilter;
  });
  let stars = 0, time = 0, points = 0;
  keys.forEach((k) => {
    const v = progress[k];
    if (!v || typeof v.stars !== 'number') return;
    stars += Math.min(3, Math.max(1, toInt(v.stars) || 1));
    time += toInt(v.time);
    points += toInt(v.words) * 10 + Math.min(3, Math.max(1, toInt(v.stars) || 1)) * 20;
  });
  return { stars, stages: keys.length, time, points };
}

function wordLeaderboard(tierFilter, playerId) {
  const now = Date.now();
  let entries = wordLbCache.entries;
  if (!entries || now - wordLbCache.at >= WORD_LB_TTL) {
    entries = [];
    let files = [];
    try { files = fs.readdirSync(WORD_DATA_DIR); } catch (e) { files = []; }
    files.forEach((f) => {
      if (!/\.json$/.test(f)) return;
      const id = f.slice(0, -5);
      if (!ID_RE.test(id)) return;
      const p = readJson(path.join(WORD_DATA_DIR, f), null);
      if (!p || typeof p !== 'object') return;
      const name = cleanName(p.name, '玩家 ' + id.slice(-4).toUpperCase());
      WORD_TIERS.forEach((tier) => {
        const r = wordRankOf(p, tier);
        if (r.stages > 0) entries.push(Object.assign({ id, name, tier }, r));
      });
      const all = wordRankOf(p, null);
      if (all.stages > 0) entries.push(Object.assign({ id, name, tier: 'all' }, all));
    });
    wordLbCache = { at: now, entries };
  }
  const list = entries.filter((e) => e.tier === (tierFilter || 'all')).sort(wordRankCompare);
  const pick = (e) => ({
    name: e.name, stars: e.stars, stages: e.stages,
    time: e.time, points: e.points
  });
  const rows = list.slice(0, 10).map((e, i) =>
    Object.assign({ rank: i + 1, me: !!playerId && e.id === playerId }, pick(e)));
  let me = null;
  if (playerId) {
    const idx = list.findIndex((e) => e.id === playerId);
    if (idx >= 0) me = Object.assign({ rank: idx + 1 }, pick(list[idx]));
  }
  return { rows, me, total: list.length };
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function serveStatic(res, pathname) {
  const root = path.resolve(STATIC_DIR);
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch (e) {
    res.writeHead(400); res.end('bad path'); return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  else if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(root, '.' + rel);
  if (file !== root && file.indexOf(root + path.sep) !== 0) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

function handleApi(req, res, pathname) {
  if (pathname === '/api/health') {
    sendJson(res, 200, { ok: true, time: Date.now() });
    return true;
  }
  if (pathname === '/api/leaderboard') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' });
      return true;
    }
    let u;
    try { u = new URL(req.url, 'http://localhost'); } catch (e) { u = null; }
    const sizeParam = u ? String(u.searchParams.get('size') || 'all') : 'all';
    const sizeNum = Number(sizeParam);
    const sizeFilter = SIZES.indexOf(sizeNum) >= 0 ? sizeNum : null;
    const pidRaw = u ? String(u.searchParams.get('player') || '') : '';
    const pid = ID_RE.test(pidRaw) ? pidRaw : '';
    const lb = leaderboard(sizeFilter, pid);
    sendJson(res, 200, {
      ok: true,
      size: sizeFilter || 'all',
      updatedAt: Date.now(),
      rows: lb.rows,
      me: lb.me,
      total: lb.total
    });
    return true;
  }
  // ---------------- 英文填词路由 ----------------
  if (pathname === '/api/word/leaderboard') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' });
      return true;
    }
    let u;
    try { u = new URL(req.url, 'http://localhost'); } catch (e) { u = null; }
    const tierParam = u ? String(u.searchParams.get('tier') || 'all') : 'all';
    const tier = WORD_TIERS.indexOf(tierParam) >= 0 ? tierParam : 'all';
    const pidRaw = u ? String(u.searchParams.get('player') || '') : '';
    const pid = ID_RE.test(pidRaw) ? pidRaw : '';
    const lb = wordLeaderboard(tier === 'all' ? null : tier, pid);
    sendJson(res, 200, {
      ok: true,
      tier,
      updatedAt: Date.now(),
      rows: lb.rows,
      me: lb.me,
      total: lb.total
    });
    return true;
  }

  const wm = pathname.match(/^\/api\/word\/player\/([A-Za-z0-9_-]{6,40})$/);
  if (wm) {
    const id = wm[1];
    if (req.method === 'GET') {
      const p = readJson(wordPlayerFile(id), null);
      if (!p) sendJson(res, 404, { ok: false, error: 'not found' });
      else sendJson(res, 200, { ok: true, player: p });
      return true;
    }
    if (req.method === 'POST') {
      let size = 0;
      let tooBig = false;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { tooBig = true; return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (tooBig) { sendJson(res, 413, { ok: false, error: 'too large' }); return; }
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch (e) {
          sendJson(res, 400, { ok: false, error: 'bad json' });
          return;
        }
        if (!body || typeof body !== 'object') {
          sendJson(res, 400, { ok: false, error: 'bad body' });
          return;
        }
        const prev = readJson(wordPlayerFile(id), null);
        const base = prev
          ? Object.assign({ id }, prev)
          : { id, name: '玩家 ' + id.slice(-4).toUpperCase(), createdAt: Date.now() };
        base.id = id;
        const next = mergeWordRecords(base, body);
        next.id = id;
        try {
          const tmp = wordPlayerFile(id) + '.' + process.pid + '.tmp';
          fs.writeFileSync(tmp, JSON.stringify(next));
          fs.renameSync(tmp, wordPlayerFile(id));
          wordLbCache.entries = null;
        } catch (e) {
          sendJson(res, 500, { ok: false, error: 'write failed' });
          return;
        }
        sendJson(res, 200, { ok: true, player: next });
      });
      return true;
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' });
    return true;
  }

  const m = pathname.match(/^\/api\/player\/([A-Za-z0-9_-]{6,40})$/);
  if (!m) return false;
  const id = m[1];

  if (req.method === 'GET') {
    const p = readJson(playerFile(id), null);
    if (!p) sendJson(res, 404, { ok: false, error: 'not found' });
    else sendJson(res, 200, { ok: true, player: p });
    return true;
  }

  if (req.method === 'POST') {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { tooBig = true; return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) { sendJson(res, 413, { ok: false, error: 'too large' }); return; }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'bad json' });
        return;
      }
      if (!body || typeof body !== 'object') {
        sendJson(res, 400, { ok: false, error: 'bad body' });
        return;
      }
      const prev = readJson(playerFile(id), null);
      const base = prev
        ? Object.assign({ id }, prev)
        : { id, name: '玩家 ' + id.slice(-4).toUpperCase(), createdAt: Date.now() };
      base.id = id;
      const next = mergeRecords(base, body);
      next.id = id;
      try {
        const tmp = playerFile(id) + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(next));
        fs.renameSync(tmp, playerFile(id));
        lbCache.entries = null;
      } catch (e) {
        sendJson(res, 500, { ok: false, error: 'write failed' });
        return;
      }
      sendJson(res, 200, { ok: true, player: next });
    });
    return true;
  }

  sendJson(res, 405, { ok: false, error: 'method not allowed' });
  return true;
}

const server = http.createServer((req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch (e) {
    res.writeHead(400); res.end('bad url'); return;
  }

  if (pathname.indexOf('/api/') === 0) {
    if (!handleApi(req, res, pathname) && !res.writableEnded) {
      sendJson(res, 404, { ok: false, error: 'not found' });
    }
    return;
  }

  if (STATIC_DIR) {
    serveStatic(res, pathname);
    return;
  }
  sendJson(res, 404, { ok: false, error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('game-api listening on 127.0.0.1:' + PORT + ' data=' + DATA_DIR + (STATIC_DIR ? ' static=' + STATIC_DIR : ''));
});
