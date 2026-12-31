/* ============================================================
   纵横填字 · 主程序（横竖交叉填字闯关 + 错题本字母速记 + 服务器档案/排行榜）
   ============================================================ */
(function () {
  'use strict';

  const DATA = window.WORD_DATA;
  const PUZZLES = window.CROSSWORDS || {};
  const Sound = window.Sound;
  const TIERS = DATA.tiers;
  const WORDS = DATA.words;
  const $ = (id) => document.getElementById(id);
  const KEY = 'word54:v1';
  const SD_KEY = 'sudoku54:v1';
  const DECOY_POOL = 'abcdefghijklmnopqrstuvwxyz';
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const DAY = 86400000;
  // 熟练度 0..5 对应间隔：今天 / 1 / 3 / 7 / 14 / 30 天（5 级视为已掌握）
  const SRS_INTERVALS = [0, 1, 3, 7, 14, 30];
  let srsListOpen = false;
  let srsPushTimer = null;

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function ck(r, c) { return r + ',' + c; }
  function newPlayerId() {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    const buf = new Uint8Array(12);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(buf);
    else for (let i = 0; i < 12; i++) buf[i] = Math.floor(Math.random() * 256);
    let id = '';
    for (let i = 0; i < 12; i++) id += chars[buf[i] % chars.length];
    return id;
  }
  function readLs(k) {
    try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; }
  }
  function writeLs(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 隐私模式忽略 */ }
  }

  // 玩家身份与数独共享：已有数独档案则沿用其 id 与名字
  let sdStore = readLs(SD_KEY);
  let store = readLs(KEY);
  store.player = store.player || {};
  if (sdStore.player && sdStore.player.id) {
    store.player.id = sdStore.player.id;
    if (!store.player.name && sdStore.player.name) store.player.name = sdStore.player.name;
  }
  if (!store.player.id) store.player.id = newPlayerId();
  if (!store.player.name) store.player.name = '玩家 ' + store.player.id.slice(-4).toUpperCase();
  store.progress = store.progress || {};
  store.history = Array.isArray(store.history) ? store.history : [];
  store.srs = store.srs || {};
  store.srsReviews = store.srsReviews || 0;
  store.settings = Object.assign({ sound: true }, store.settings || {});
  if (sdStore.settings && typeof sdStore.settings.sound === 'boolean' && !store.settings._init) {
    store.settings.sound = sdStore.settings.sound;
    store.settings._init = true;
  }
  function saveLocal() { writeLs(KEY, store); }
  saveLocal();

  function tierById(id) { return TIERS.find((t) => t.id === id) || TIERS[0]; }
  function stageKey(tierId, n) { return tierId + '-' + n; }
  function unlocked(tierId, n) {
    if (n <= 1) return true;
    return !!store.progress[stageKey(tierId, n - 1)];
  }
  function fmtTime(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  // ---------------- 错题本 · 间隔重复 ----------------
  function findEntry(word) {
    for (let i = 0; i < TIERS.length; i++) {
      const t = TIERS[i];
      const hit = (WORDS[t.id] || []).find((x) => x[0] === word);
      if (hit) return { w: hit[0], pos: hit[1], zh: hit[2], tier: t.id, distract: t.distract };
    }
    return null;
  }
  function srsMark(word, correct, src) {
    const info = findEntry(word);
    if (!info) return;
    const now = Date.now();
    const c = store.srs[word] || {
      w: word, pos: info.pos, zh: info.zh, tier: info.tier,
      lvl: 0, due: now, miss: 0, hit: 0, last: 0, src: src || ''
    };
    c.pos = info.pos;
    c.zh = info.zh;
    c.tier = info.tier;
    c.last = now;
    if (correct) {
      c.lvl = Math.min(5, (c.lvl || 0) + 1);
      c.hit = (c.hit || 0) + 1;
      c.due = now + SRS_INTERVALS[c.lvl] * DAY;
      store.srsReviews = (store.srsReviews || 0) + 1;
    } else {
      c.lvl = 0;
      c.miss = (c.miss || 0) + 1;
      c.due = now;
    }
    store.srs[word] = c;
    saveLocal();
    renderSrs();
    clearTimeout(srsPushTimer);
    srsPushTimer = setTimeout(() => pushRecords(), 1200);
  }
  function srsStats() {
    const now = Date.now();
    let due = 0, learning = 0, mastered = 0;
    Object.keys(store.srs).forEach((w) => {
      const c = store.srs[w];
      if (c.lvl >= 5) mastered += 1;
      else if (c.due <= now) due += 1;
      else learning += 1;
    });
    return { due, learning, mastered, total: Object.keys(store.srs).length };
  }
  function srsDueList() {
    const now = Date.now();
    return Object.keys(store.srs).map((w) => store.srs[w])
      .filter((c) => c.lvl < 5 && c.due <= now)
      .sort((a, b) => (b.miss - a.miss) || (a.due - b.due));
  }
  function srsLabel(c) {
    if (c.lvl >= 5) return '已掌握';
    const days = Math.ceil((c.due - Date.now()) / DAY);
    if (days <= 0) return '待复习';
    if (days === 1) return '明天';
    return days + ' 天后';
  }

  // ---------------- 云端档案 ----------------
  function setSync(ok) {
    const el = $('syncDot');
    if (!el) return;
    el.className = 'sync-dot ' + (ok ? 'ok' : 'off');
    el.title = ok ? '记录已保存到服务器' : '离线中，记录先存在本机';
  }
  function wordUrl() { return '/api/word/player/' + encodeURIComponent(store.player.id); }
  function sdUrl() { return '/api/player/' + encodeURIComponent(store.player.id); }

  function pushRecords() {
    return fetch(wordUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: store.player.name,
        progress: store.progress,
        history: store.history,
        stats: computeStats(),
        srs: store.srs,
        srsReviews: store.srsReviews
      })
    }).then((r) => (r.ok ? r.json() : null))
      .then((d) => { setSync(true); return d; })
      .catch(() => { setSync(false); return null; });
  }
  function pullRecords() {
    return fetch(wordUrl(), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || !d.player) return null;
        const p = d.player;
        Object.keys(p.progress || {}).forEach((k) => {
          const cur = store.progress[k], inc = p.progress[k];
          if (!cur || inc.stars > cur.stars ||
              (inc.stars === cur.stars && (inc.time < cur.time ||
              (inc.time === cur.time && (inc.errors + inc.hints) < (cur.errors + cur.hints))))) {
            store.progress[k] = inc;
          }
        });
        const map = {};
        (p.history || []).concat(store.history).forEach((h) => {
          if (h && h.key && h.t) map[h.key + '|' + h.t + '|' + h.stars] = h;
        });
        store.history = Object.values(map).sort((a, b) => b.t - a.t).slice(0, 40);
        Object.keys(p.srs || {}).forEach((w) => {
          const a = store.srs[w], b = p.srs[w];
          if (!a || b.last > a.last || (b.last === a.last && b.lvl > a.lvl)) store.srs[w] = b;
        });
        store.srsReviews = Math.max(store.srsReviews || 0, p.srsReviews || 0);
        if (p.name) store.player.name = p.name;
        saveLocal();
        renderPlayer();
        renderSide();
        renderSrs();
        setSync(true);
        return p;
      })
      .catch(() => { setSync(false); return null; });
  }
  function syncCloud() {
    return pullRecords().then(() => pushRecords()).then(() => loadLeaderboard());
  }
  function computeStats() {
    let words = 0, stages = 0, stars = 0, points = 0, seconds = 0;
    Object.keys(store.progress).forEach((k) => {
      const v = store.progress[k];
      if (!v || typeof v.stars !== 'number') return;
      stages += 1;
      words += v.words || 0;
      stars += v.stars;
      points += (v.words || 0) * 10 + v.stars * 20;
      seconds += v.time || 0;
    });
    return { words, stages, stars, points, seconds };
  }

  // ---------------- 排行榜 ----------------
  let lbTier = 'all';
  let lbData = null;
  function loadLeaderboard() {
    const url = '/api/word/leaderboard?tier=' + encodeURIComponent(lbTier) +
      '&player=' + encodeURIComponent(store.player.id);
    return fetch(url, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.ok) { lbData = d; renderLeaderboard(); }
        else { lbData = null; renderLeaderboard('err'); }
      })
      .catch(() => { lbData = null; renderLeaderboard('err'); });
  }
  function renderLeaderboard(state) {
    const list = $('lbList'), foot = $('lbFoot');
    if (state === 'err' || !lbData) {
      list.innerHTML = '<div class="lb-empty">' +
        (state === 'err' ? '排行榜暂时没加载出来，稍后再试。' : '正在读排行榜…') + '</div>';
      foot.innerHTML = '';
      return;
    }
    const rows = lbData.rows || [];
    if (!rows.length) {
      list.innerHTML = '<div class="lb-empty">还没有人上榜。通关第 1 关，就是第一个。</div>';
      foot.innerHTML = '';
      return;
    }
    let html = '<div class="lb-row lb-head-row">' +
      '<span>名次</span><span>玩家</span><span>星数</span><span class="lb-stages-col">关数</span>' +
      '<span class="lb-time">累计用时</span></div>';
    rows.forEach((r) => {
      const cls = 'lb-row' + (r.me ? ' me' : '') + (r.rank <= 3 ? ' r' + r.rank : '');
      html += '<div class="' + cls + '">' +
        '<span class="lb-rank">' + r.rank + '</span>' +
        '<span class="lb-name">' + escapeHtml(r.name) + (r.me ? '<em class="lb-me-tag">你</em>' : '') + '</span>' +
        '<span class="lb-stars">' + '★'.repeat(r.stars) + '</span>' +
        '<span class="lb-stages-col">' + r.stages + ' 关</span>' +
        '<span class="lb-time">' + fmtTime(r.time) + '</span>' +
        '</div>';
    });
    list.innerHTML = html;
    const parts = ['共 ' + lbData.total + ' 位玩家上榜'];
    if (lbData.me && lbData.me.rank > 10) {
      parts.push('你目前第 <b>' + lbData.me.rank + '</b> 名 · ' + lbData.me.stars + ' 星 / ' + lbData.me.stages + ' 关');
    } else if (!lbData.me) {
      parts.push('通关任意一关就能上榜');
    }
    foot.innerHTML = parts.map((s) => '<span>' + s + '</span>').join('');
  }

  // ---------------- 游戏状态 ----------------
  let st = null;
  let toastTimer = null;
  let revealTimer = null;
  let lastStage = null;

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1900);
  }
  function elapsedMs() {
    if (!st) return 0;
    return st.accumulated + (st.paused || st.done || !st.startedAt ? 0 : Date.now() - st.startedAt);
  }
  function renderClock() {
    $('clock').textContent = fmtTime(Math.floor(elapsedMs() / 1000));
  }
  setInterval(() => { if (st && !st.paused && !st.done) renderClock(); }, 250);

  // 由固定网格数据构建运行时状态
  function buildPuzzle(raw, tier) {
    const cells = {}, cellEntries = {};
    const rows = raw.grid.length, cols = raw.grid[0].length;
    const entries = raw.entries.map((e, i) => {
      const dr = e.dir === 'D' ? 1 : 0, dc = e.dir === 'A' ? 1 : 0;
      const keys = [];
      for (let k = 0; k < e.len; k++) {
        const r = e.row + dr * k, c = e.col + dc * k;
        const key = ck(r, c);
        keys.push(key);
        cells[key] = { r, c, sol: e.answer[k].toUpperCase(), val: '' };
        if (!cellEntries[key]) cellEntries[key] = [];
        cellEntries[key].push(i);
      }
      return Object.assign({}, e, { idx: i, keys, solved: false, clueShown: !!tier.clueZh, faults: 0 });
    });
    return { rows, cols, cells, cellEntries, entries };
  }

  function stagePuzzle(tierId, stageNo) {
    const arr = PUZZLES[tierId] || [];
    return arr[stageNo - 1] || null;
  }

  function startStage(tierId, stageNo) {
    const tier = tierById(tierId);
    if (stageNo < 1 || stageNo > tier.stages || !unlocked(tierId, stageNo)) {
      toast('这一关还没解锁，先完成上一关吧');
      return;
    }
    const raw = stagePuzzle(tierId, stageNo);
    if (!raw) { toast('关卡数据加载失败，请刷新页面'); return; }
    lastStage = { tierId, stageNo };
    clearTimeout(revealTimer);
    const puzzle = buildPuzzle(raw, tier);
    st = {
      mode: 'stage', tierId, stageNo, tier, puzzle,
      cells: puzzle.cells, cellEntries: puzzle.cellEntries,
      entries: puzzle.entries,
      active: 0,
      cursor: puzzle.entries[0].keys[0],
      fillStack: [],
      errors: 0, hints: 0,
      solved: [], reviewed: [], retries: {},
      startedAt: Date.now(), accumulated: 0,
      paused: false, done: false, seq: 0
    };
    $('reveal').classList.remove('show');
    $('summary').classList.remove('show');
    renderStage();
    renderSide();
    renderClock();
  }

  // ---------------- 错题本：字母速记复习（轻量独立模式） ----------------
  function startReview(all) {
    let cards = srsDueList();
    if (!cards.length && !all) {
      toast('今天没有到期的错词，可以点「错词表」看进度');
      return;
    }
    if (all) cards = Object.keys(store.srs).map((w) => store.srs[w]).sort((a, b) => a.lvl - b.lvl || b.miss - a.miss);
    cards = cards.slice(0, 12);
    if (!cards.length) { toast('错题本还是空的，闯关时拼错或用提示就会收进来'); return; }
    clearTimeout(revealTimer);
    st = {
      mode: 'review', tierId: 'review', stageNo: 0,
      tier: { name: '错题本 · 字母速记', short: '速记', giveFirst: false, clueZh: true, distract: 0 },
      list: cards.map((c) => {
        const info = findEntry(c.w);
        return [c.w, c.pos || (info ? info.pos : ''), c.zh, info ? info.distract : 0];
      }),
      idx: 0, word: '', pos: '', zh: '', wordErrors: 0,
      slots: [], stack: [], pool: [],
      errors: 0, hints: 0, clueUnlocked: true,
      solved: [], reviewed: [], retries: {},
      startedAt: Date.now(), accumulated: 0,
      paused: false, done: false, seq: 0
    };
    $('reveal').classList.remove('show');
    $('summary').classList.remove('show');
    loadReviewWord();
    renderSide();
    renderClock();
  }
  function makePool(target, distract) {
    const letters = target.split('');
    for (let i = 0; i < (distract || 0); i++) letters.push(DECOY_POOL[Math.floor(Math.random() * DECOY_POOL.length)]);
    let order;
    for (let k = 0; k < 8; k++) {
      order = shuffle(letters.map((ch) => ({ id: 't' + (++st.seq), ch, used: false })));
      if (order.map((x) => x.ch).join('') !== target) break;
    }
    return order;
  }
  function loadReviewWord() {
    const entry = st.list[st.idx];
    if (!entry) { finishStage(); return; }
    st.word = entry[0]; st.pos = entry[1]; st.zh = entry[2];
    st.slots = []; st.stack = []; st.wordErrors = 0;
    st.pool = makePool(st.word, entry[3] || 0);
    $('reveal').classList.remove('show');
    renderStage();
  }
  function noteMissReview() {
    st.wordErrors = (st.wordErrors || 0) + 1;
    srsMark(st.word, false, 'review');
    const rc = st.retries[st.word] || 0;
    if (rc < 1) {
      st.retries[st.word] = rc + 1;
      const info = findEntry(st.word);
      st.list.push([st.word, st.pos, st.zh, info ? info.distract : 0]);
    }
  }
  function pickTile(id, fromHint) {
    if (!st || st.mode !== 'review' || st.done || st.paused || $('reveal').classList.contains('show')) return;
    const tile = st.pool.find((t) => t.id === id);
    if (!tile || tile.used) return;
    const expect = st.word[st.slots.length];
    if (tile.ch === expect) {
      tile.used = true;
      st.slots.push(tile.ch);
      st.stack.push(tile.id);
      if (Sound) Sound.place();
      renderStage();
      if (st.slots.length === st.word.length) solveReviewWord();
    } else {
      st.errors += 1;
      noteMissReview();
      if (Sound) Sound.error();
      const el = document.querySelector('[data-tile="' + id + '"]');
      if (el) {
        el.classList.remove('wrong'); void el.offsetWidth; el.classList.add('wrong');
        setTimeout(() => el.classList.remove('wrong'), 360);
      }
      if (!fromHint) toast('这个字母不对，再想想');
      renderStageMeta();
    }
  }
  function solveReviewWord() {
    if (Sound) Sound.unit();
    const clean = !st.wordErrors;
    srsMark(st.word, clean, 'review');
    st.reviewed.push({ w: st.word, pos: st.pos, zh: st.zh, ok: clean });
    $('reveal').querySelector('.reveal-tag').textContent = '连成啦';
    $('revealWord').textContent = st.word;
    $('revealPos').textContent = st.pos;
    $('revealZh').textContent = st.zh;
    $('reveal').classList.add('show');
    renderStage();
    clearTimeout(revealTimer);
    revealTimer = setTimeout(nextWord, 2400);
  }
  function nextWord() {
    clearTimeout(revealTimer);
    if (!st || st.done) return;
    $('reveal').classList.remove('show');
    if (st.mode === 'review') {
      st.idx += 1;
      if (st.idx >= st.list.length) finishStage();
      else loadReviewWord();
    }
  }
  function undoReview() {
    if (!st || st.mode !== 'review' || st.done || st.paused || $('reveal').classList.contains('show')) return;
    if (!st.stack.length) return;
    const id = st.stack.pop();
    const tile = st.pool.find((t) => t.id === id);
    if (tile) tile.used = false;
    st.slots.pop();
    if (Sound) Sound.undo();
    renderStage();
  }
  function hintReview() {
    if (!st || st.mode !== 'review' || st.done || st.paused || $('reveal').classList.contains('show')) return;
    const idx = st.slots.length;
    const tile = st.pool.find((t) => !t.used && t.ch === st.word[idx]);
    if (!tile) return;
    st.hints += 1;
    noteMissReview();
    pickTile(tile.id, true);
  }

  // ---------------- 纵横填字核心 ----------------
  function activeEntry() { return st && st.puzzle ? st.entries[st.active] : null; }
  function entryAt(key) { return st && st.puzzle ? st.cellEntries[key] || [] : []; }
  function solvedEntries() { return st && st.puzzle ? st.entries.filter((e) => e.solved) : []; }

  function selectCell(r, c, toggleDir) {
    if (!st || st.mode !== 'stage' || st.done || st.paused) return;
    const key = ck(r, c);
    const list = entryAt(key);
    if (!list.length) return;
    const cur = activeEntry();
    let target = st.active;
    if (toggleDir && list.length > 1) {
      target = list.find((i) => st.entries[i].dir !== cur.dir);
      if (target === undefined) target = list[0];
    } else if (!cur || cur.keys.indexOf(key) < 0) {
      const same = list.find((i) => st.entries[i].dir === (cur ? cur.dir : 'A'));
      target = same !== undefined ? same : list[0];
    }
    st.active = target;
    st.cursor = key;
    renderStage();
  }

  function selectEntry(idx, focusFirstEmpty) {
    if (!st || st.mode !== 'stage' || st.done) return;
    const e = st.entries[idx];
    if (!e) return;
    st.active = idx;
    st.cursor = focusFirstEmpty !== false
      ? (e.keys.find((k) => !st.puzzle.cells[k].val) || e.keys[0])
      : e.keys[0];
    renderStage();
  }

  function toggleDir() {
    if (!st || st.mode !== 'stage' || st.done || st.paused) return;
    selectCell(st.puzzle.cells[st.cursor].r, st.puzzle.cells[st.cursor].c, true);
  }

  function advanceCursor() {
    const e = activeEntry();
    if (!e) return;
    const pos = e.keys.indexOf(st.cursor);
    for (let i = pos + 1; i < e.keys.length; i++) {
      if (!st.puzzle.cells[e.keys[i]].val) { st.cursor = e.keys[i]; return; }
    }
    for (let i = 0; i < e.keys.length; i++) {
      if (!st.puzzle.cells[e.keys[i]].val) { st.cursor = e.keys[i]; return; }
    }
    st.cursor = e.keys[Math.min(pos + 1, e.keys.length - 1)];
  }

  function refreshSolved() {
    const before = st.entries.map((e) => e.solved);
    st.entries.forEach((e) => {
      e.solved = e.keys.every((k) => st.puzzle.cells[k].val === st.puzzle.cells[k].sol);
      if (e.solved && !before[e.idx]) {
        st.solved.push({ w: e.answer, pos: e.pos, zh: e.zh });
        onEntrySolved(e);
      } else if (!e.solved && before[e.idx]) {
        const at = st.solved.findIndex((x) => x.w === e.answer);
        if (at >= 0) st.solved.splice(at, 1);
      }
    });
    if (st.entries.every((e) => e.solved) && !st.done) finishStage();
  }

  function onEntrySolved(e) {
    if (Sound) Sound.unit();
    if (store.srs[e.answer] && e.faults === 0) srsMark(e.answer, true, stageKey(st.tierId, st.stageNo));
    $('revealWord').textContent = e.answer.toUpperCase();
    $('revealPos').textContent = e.pos;
    $('revealZh').textContent = e.zh;
    const dirName = e.dir === 'A' ? '横向' : '纵向';
    $('reveal').querySelector('.reveal-tag').textContent = '连成啦 · ' + dirName + ' ' + e.num;
    $('revealCountdown').textContent = '继续填其它词…';
    $('reveal').classList.add('show');
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => $('reveal').classList.remove('show'), 2200);
    // 自动切到下一条未解词条
    const next = st.entries.find((x) => !x.solved && x.idx > e.idx) || st.entries.find((x) => !x.solved);
    if (next) {
      st.active = next.idx;
      st.cursor = next.keys.find((k) => !st.puzzle.cells[k].val) || next.keys[0];
    }
  }

  function noteMissEntry(e) {
    st.errors += 1;
    e.faults = (e.faults || 0) + 1;
    srsMark(e.answer, false, stageKey(st.tierId, st.stageNo));
  }

  function inputLetter(ch) {
    if (!st || st.mode !== 'stage' || st.done || st.paused) return;
    const cell = st.puzzle.cells[st.cursor];
    const e = activeEntry();
    if (!cell || !e) return;
    if (cell.val === cell.sol) { advanceCursor(); renderStage(); return; }
    if (ch === cell.sol) {
      cell.val = ch;
      st.fillStack.push({ key: st.cursor, by: e.idx });
      if (Sound) Sound.place();
      advanceCursor();
      refreshSolved();
      renderStage();
    } else {
      noteMissEntry(e);
      if (Sound) Sound.error();
      const el = document.querySelector('[data-cell="' + st.cursor + '"]');
      if (el) {
        el.classList.remove('wrong'); void el.offsetWidth; el.classList.add('wrong');
        setTimeout(() => el.classList.remove('wrong'), 360);
      }
      toast('这个字母不对，再想想');
      renderStageMeta();
    }
  }

  function undoFill() {
    if (!st || st.mode !== 'stage' || st.done || st.paused) return;
    while (st.fillStack.length) {
      const last = st.fillStack[st.fillStack.length - 1];
      const cell = st.puzzle.cells[last.key];
      if (cell && cell.val && last.by === st.active) {
        st.fillStack.pop();
        cell.val = '';
        st.cursor = last.key;
        if (Sound) Sound.undo();
        refreshSolved();
        renderStage();
        return;
      }
      // 属于其它词条的已填字母不能撤销，跳过
      if (cell && cell.val && last.by !== st.active) { st.fillStack.pop(); continue; }
      st.fillStack.pop();
    }
  }

  function revealEntryClue(idx) {
    if (!st || st.mode !== 'stage' || st.done) return;
    const e = st.entries[idx];
    if (!e || e.clueShown) return;
    e.clueShown = true;
    st.active = idx;
    st.cursor = e.keys.find((k) => !st.puzzle.cells[k].val) || e.keys[0];
    st.hints += 1;
    e.faults = (e.faults || 0) + 1;
    srsMark(e.answer, false, stageKey(st.tierId, st.stageNo));
    if (Sound) Sound.hint();
    toast('已显示这条中文线索 · 已加入错题本');
    renderStage();
  }

  function useHint() {
    if (!st || st.done || st.paused) return;
    if (st.mode === 'review') { hintReview(); return; }
    const e = activeEntry();
    if (!e || e.solved) return;
    if (!e.clueShown && !st.tier.clueZh) {
      revealEntryClue(st.active);
      return;
    }
    const cell = st.puzzle.cells[st.cursor];
    if (!cell || cell.val === cell.sol) { advanceCursor(); }
    const target = st.puzzle.cells[st.cursor];
    if (!target || target.val === target.sol) return;
    st.hints += 1;
    e.faults = (e.faults || 0) + 1;
    srsMark(e.answer, false, stageKey(st.tierId, st.stageNo));
    target.val = target.sol;
    st.fillStack.push({ key: st.cursor, by: e.idx });
    if (Sound) Sound.hint();
    advanceCursor();
    refreshSolved();
    renderStage();
  }

  function togglePause() {
    if (!st || st.done) return;
    if (st.paused) {
      st.paused = false;
      st.startedAt = Date.now();
    } else {
      st.accumulated = elapsedMs();
      st.paused = true;
      st.startedAt = 0;
    }
    $('btnPause').classList.toggle('on', st.paused);
    $('btnPause').title = st.paused ? '继续' : '暂停 / 继续';
    renderStage();
  }

  function finishStage() {
    if (!st || st.done) return;
    st.done = true;
    st.accumulated = elapsedMs();
    if (st.mode === 'review') {
      if (Sound) Sound.win();
      renderStage();
      renderSide();
      pushRecords().then(loadLeaderboard);
      return;
    }
    const seconds = Math.max(1, Math.round(st.accumulated / 1000));
    const stars = st.errors === 0 && st.hints === 0 ? 3 : (st.errors + st.hints <= 3 ? 2 : 1);
    const points = st.entries.length * 10 + stars * 20;
    const key = stageKey(st.tierId, st.stageNo);
    const rec = {
      stars, time: seconds, errors: st.errors, hints: st.hints,
      words: st.entries.length, date: Date.now()
    };
    const cur = store.progress[key];
    if (!cur || stars > cur.stars ||
        (stars === cur.stars && (seconds < cur.time ||
        (seconds === cur.time && (st.errors + st.hints) < (cur.errors + cur.hints))))) {
      store.progress[key] = rec;
    }
    store.history.unshift({ key, stars, time: seconds, errors: st.errors, hints: st.hints, points, t: Date.now() });
    store.history = store.history.slice(0, 40);
    saveLocal();
    if (Sound) Sound.win();
    renderStage();
    renderSide();
    pushRecords().then(loadLeaderboard);
  }

  // ---------------- 渲染 ----------------
  function renderStageMeta() {
    if (!st) return;
    const review = st.mode === 'review';
    $('tierLabel').textContent = st.tier.name;
    $('stageLabel').textContent = review
      ? '第 ' + (st.idx + 1) + ' / ' + st.list.length + ' 词'
      : '第 ' + st.stageNo + ' 关';
    $('wordProgressChip').textContent = review
      ? '复习 ' + st.reviewed.length + ' 词'
      : (st.solved.length + ' / ' + st.entries.length);
    $('wordProgressChip').className = 'rank' + (review ? ' review' : '');
    if (review) {
      $('posTag').textContent = st.pos;
      $('lenTag').textContent = st.word.length + ' 个字母';
      $('clueTag').textContent = '中文线索';
      $('clueMain').textContent = st.zh;
      $('clueMain').classList.remove('plain');
      $('clueSub').textContent = '拼对拉长间隔 1→3→7→14→30 天 · 失误 ' + st.errors + ' · 提示 ' + st.hints;
      $('fnUndo').disabled = !st.stack.length;
      $('fnHint').textContent = st.hints > 0 ? '提示 · 填字母 (' + st.hints + ')' : '提示 · 填字母';
      $('fnHint').classList.remove('accent');
      $('fnDir').disabled = true;
      $('stageBar').style.width = Math.round((st.idx / st.list.length) * 100) + '%';
    } else {
      const e = activeEntry();
      if (!e) return;
      const dirName = e.dir === 'A' ? '横向' : '纵向';
      $('dirTag').textContent = dirName + ' ' + e.num;
      $('posTag').textContent = e.pos;
      $('lenTag').textContent = e.len + ' 个字母';
      $('clueTag').textContent = e.clueShown ? '中文线索' : '未给中文';
      $('clueMain').textContent = e.clueShown ? e.zh : '按词性与交叉字母推理，或用提示看中文';
      $('clueMain').classList.toggle('plain', !e.clueShown);
      const parts = ['横竖交叉共享字母'];
      if (st.tier.giveFirst) parts.push('小学引导：点任一格可填');
      parts.push('失误 ' + st.errors + ' · 提示 ' + st.hints);
      $('clueSub').textContent = parts.join(' · ');
      $('stageBar').style.width = Math.round((st.solved.length / st.entries.length) * 100) + '%';
      $('fnUndo').disabled = !st.fillStack.length;
      $('fnHint').classList.toggle('accent', !e.clueShown);
      $('fnHint').textContent = !e.clueShown
        ? '提示 · 看中文' : (st.hints > 0 ? '提示 · 填字母 (' + st.hints + ')' : '提示 · 填字母');
      $('fnDir').disabled = (st.cellEntries[st.cursor] || []).length < 2;
    }
    $('btnPause').classList.toggle('on', st.paused);
  }

  function renderCrossword() {
    const p = st.puzzle;
    const e = activeEntry();
    const grid = $('xwGrid');
    grid.style.setProperty('--cols', p.cols);
    grid.innerHTML = '';
    for (let r = 0; r < p.rows; r++) {
      for (let c = 0; c < p.cols; c++) {
        const key = ck(r, c);
        const cell = p.cells[key];
        const el = document.createElement('button');
        el.className = 'xw-cell';
        el.dataset.cell = key;
        if (!cell) {
          el.classList.add('block');
          el.disabled = true;
          grid.appendChild(el);
          continue;
        }
        const num = st.entries.find((x) => (x.dir === 'A' ? !p.cells[ck(r, c - 1)] && p.cells[ck(r, c + 1)]
          : !p.cells[ck(r - 1, c)] && p.cells[ck(r + 1, c)]) && x.row === r && x.col === c);
        if (num) {
          const n = document.createElement('span');
          n.className = 'num';
          n.textContent = num.num;
          el.appendChild(n);
        }
        if (e && e.keys.indexOf(key) >= 0) el.classList.add('active-word');
        if (cell.val) el.classList.add('filled');
        const entrySolved = (p.cellEntries[key] || []).some((i) => st.entries[i].solved);
        if (entrySolved) el.classList.add('done');
        if (key === st.cursor) el.classList.add('cursor');
        el.appendChild(document.createTextNode(cell.val));
        el.onclick = () => selectCell(r, c, key === st.cursor);
        grid.appendChild(el);
      }
    }
    // 词条列表
    ['A', 'D'].forEach((dir) => {
      const box = $(dir === 'A' ? 'acrossList' : 'downList');
      box.innerHTML = '';
      st.entries.filter((x) => x.dir === dir).forEach((x) => {
        const b = document.createElement('button');
        b.className = 'clue-item' + (st.active === x.idx ? ' active' : '') + (x.solved ? ' solved' : '');
        let text = x.solved
          ? '<span class="cen">' + escapeHtml(x.answer.toUpperCase()) + '</span>' + escapeHtml(x.zh)
          : (x.clueShown
            ? escapeHtml(x.zh)
            : '<span class="cmeta">' + escapeHtml(x.pos) + ' · ' + x.len + ' 字母</span>');
        b.innerHTML = '<span class="cnum">' + x.num + '</span><span class="ctext">' + text + '</span>' +
          (!x.clueShown && !x.solved ? '<span class="clock-btn" data-clue="' + x.idx + '">看中文</span>' : '');
        b.onclick = (ev) => {
          const cb = ev.target.closest('[data-clue]');
          if (cb) { revealEntryClue(Number(cb.dataset.clue)); return; }
          selectEntry(x.idx);
        };
        box.appendChild(b);
      });
    });
  }

  function renderReviewPlay() {
    const playDisplay = st.done ? 'none' : '';
    $('xwWrap').style.display = 'none';
    $('clueLists').style.display = 'none';
    $('reviewPlay').style.display = playDisplay;
    ['clueBox', 'letterPad', 'padActions'].forEach((id) => { $(id).style.display = playDisplay; });
    $('dirTag').style.display = 'none';
    if (st.done) return;
    const revealed = $('reveal').classList.contains('show');
    $('clueLists').style.display = 'none';
    const slotsEl = $('slots');
    if (slotsEl) {
      slotsEl.innerHTML = '';
      for (let i = 0; i < st.word.length; i++) {
        const el = document.createElement('div');
        el.className = 'slot';
        if (revealed) el.classList.add('done');
        if (i < st.slots.length) el.textContent = st.slots[i].toUpperCase();
        else if (!revealed && i === st.slots.length && !st.paused) el.classList.add('next');
        slotsEl.appendChild(el);
      }
    }
    const poolEl = $('pool');
    if (poolEl) {
      poolEl.innerHTML = '';
      st.pool.forEach((t) => {
        const b = document.createElement('button');
        b.className = 'tile';
        b.textContent = t.ch.toUpperCase();
        b.dataset.tile = t.id;
        b.disabled = t.used || revealed || st.paused || st.done;
        b.onclick = () => pickTile(t.id, false);
        poolEl.appendChild(b);
      });
    }
  }

  function renderStage() {
    if (!st) return;
    renderStageMeta();
    if (st.mode === 'review') {
      renderReviewPlay();
      renderSummary();
      renderClock();
      return;
    }
    const playDisplay = st.done ? 'none' : '';
    $('reviewPlay').style.display = 'none';
    $('dirTag').style.display = '';
    $('clueLists').style.display = playDisplay;
    $('xwWrap').style.display = playDisplay;
    $('letterPad').style.display = playDisplay;
    $('padActions').style.display = playDisplay;
    $('clueBox').style.display = playDisplay;
    if (st.done) { renderSummary(); renderClock(); return; }
    renderCrossword();
    renderSummary();
    renderClock();
  }

  function renderSummary() {
    const box = $('summary');
    if (!st || !st.done) { box.classList.remove('show'); box.innerHTML = ''; return; }
    if (st.mode === 'review') {
      const ok = st.reviewed.filter((x) => x.ok).length;
      const seen = {};
      st.reviewed.forEach((x) => { seen[x.w] = x; });
      const words = Object.keys(seen);
      const need = words.filter((w) => store.srs[w] && store.srs[w].lvl === 0).length;
      let html = '<div class="summary-card"><div class="summary-head">' +
        '<h3>错题速记完成</h3><div class="summary-stars">' + ok +
        ' <span style="font-size:13px;color:var(--ink-faint)">/ ' + st.reviewed.length + ' 次拼对</span></div></div>' +
        '<div class="summary-meta"><span>记住 <b>' + (words.length - need) + '</b> 词</span>' +
        '<span>仍需巩固 <b>' + need + '</b> 词</span>' +
        '<span>累计复习 <b>' + (store.srsReviews || 0) + '</b> 次</span></div><div class="word-table">';
      words.forEach((w) => {
        const x = seen[w], c = store.srs[x.w];
        html += '<div class="word-line four"><span class="en">' + escapeHtml(x.w) + '</span>' +
          '<span class="p">' + escapeHtml(x.pos || '') + '</span>' +
          '<span class="zh">' + escapeHtml(x.zh) + '</span>' +
          '<span class="next-review">' + (c ? escapeHtml(srsLabel(c)) : '') + '</span></div>';
      });
      html += '</div><div class="summary-actions">' +
        '<button class="btn primary" id="btnReviewAgain">再复习一轮</button>' +
        '<button class="btn" id="btnBackStage">返回闯关</button></div></div>';
      box.innerHTML = html;
      box.classList.add('show');
      $('btnReviewAgain').onclick = () => startReview(srsStats().due === 0);
      $('btnBackStage').onclick = () => {
        const ls = lastStage || { tierId: activeTier, stageNo: 1 };
        startStage(ls.tierId, ls.stageNo);
      };
      return;
    }
    const key = stageKey(st.tierId, st.stageNo);
    const rec = store.progress[key];
    const stars = rec ? rec.stars : 1;
    const nextNo = st.stageNo + 1;
    const hasNext = nextNo <= st.tier.stages;
    const nextTier = st.tierId === 'cet6' ? null : TIERS[TIERS.findIndex((t) => t.id === st.tierId) + 1];
    let html = '<div class="summary-card"><div class="summary-head">' +
      '<h3>' + escapeHtml(st.tier.short) + ' · 第 ' + st.stageNo + ' 关通关</h3>' +
      '<div class="summary-stars">' + '★'.repeat(stars) + '<span style="color:var(--line-strong)">' + '★'.repeat(3 - stars) + '</span></div>' +
      '</div><div class="summary-meta">' +
      '<span>用时 <b>' + fmtTime(rec ? rec.time : 0) + '</b></span>' +
      '<span>失误 <b>' + st.errors + '</b></span>' +
      '<span>提示 <b>' + st.hints + '</b></span>' +
      '<span>本关积分 <b>+' + (st.entries.length * 10 + stars * 20) + '</b></span>' +
      '</div><div class="word-table">';
    st.solved.forEach((x) => {
      html += '<div class="word-line"><span class="en">' + escapeHtml(x.w.toUpperCase()) + '</span>' +
        '<span class="p">' + escapeHtml(x.pos) + '</span>' +
        '<span class="zh">' + escapeHtml(x.zh) + '</span></div>';
    });
    html += '</div><div class="summary-actions">';
    if (hasNext) html += '<button class="btn primary" id="btnNextStage">进入第 ' + nextNo + ' 关 →</button>';
    else if (nextTier) html += '<button class="btn primary" id="btnNextTier">解锁 ' + escapeHtml(nextTier.name) + ' · 第 1 关 →</button>';
    html += '<button class="btn" id="btnReplay">重玩本关</button></div></div>';
    box.innerHTML = html;
    box.classList.add('show');
    const ns = $('btnNextStage');
    if (ns) ns.onclick = () => startStage(st.tierId, nextNo);
    const nt = $('btnNextTier');
    if (nt) nt.onclick = () => { activeTier = nextTier.id; startStage(nextTier.id, 1); renderSide(); };
    $('btnReplay').onclick = () => startStage(st.tierId, st.stageNo);
  }

  // ---------------- 侧栏 ----------------
  let activeTier = (function () {
    let best = 'primary', max = -1;
    TIERS.forEach((t) => {
      const done = Object.keys(store.progress).filter((k) => k.indexOf(t.id + '-') === 0).length;
      if (done > max) { max = done; best = t.id; }
    });
    return best;
  })();
  function renderPlayer() { $('playerName').textContent = store.player.name; }
  function renderSide() {
    const stats = computeStats();
    $('statStars').textContent = stats.stars;
    $('statStages').textContent = stats.stages;
    $('statPoints').textContent = stats.points;
    renderPlayer();
    const tierList = $('tierList');
    tierList.innerHTML = '';
    TIERS.forEach((t) => {
      const done = Object.keys(store.progress).filter((k) => k.indexOf(t.id + '-') === 0).length;
      const b = document.createElement('button');
      b.className = 'tier-item' + (t.id === activeTier ? ' active' : '');
      b.innerHTML = '<span class="tier-dot" style="background:' + t.accent + '"></span>' +
        '<span class="tier-info"><span class="tier-name">' + escapeHtml(t.name) + '</span>' +
        '<span class="tier-desc">' + t.stages + ' 关 · ' + (t.stages * t.perStage) + ' 词</span></span>' +
        '<span class="tier-prog">' + done + '/' + t.stages + '</span>';
      b.onclick = () => { activeTier = t.id; renderSide(); };
      tierList.appendChild(b);
    });
    const tier = tierById(activeTier);
    $('stageTierName').textContent = tier.short;
    const done = Object.keys(store.progress).filter((k) => k.indexOf(tier.id + '-') === 0).length;
    $('stageCount').textContent = done + ' / ' + tier.stages;
    const grid = $('stageGrid');
    grid.innerHTML = '';
    for (let n = 1; n <= tier.stages; n++) {
      const rec = store.progress[stageKey(tier.id, n)];
      const isUnlocked = unlocked(tier.id, n);
      const isCurrent = st && st.tierId === tier.id && st.stageNo === n && !st.done;
      const b = document.createElement('button');
      b.className = 'stage-btn' + (isCurrent ? ' active' : '');
      b.disabled = !isUnlocked;
      b.title = isUnlocked
        ? (rec ? '已通关 · ' + rec.stars + ' 星 · ' + fmtTime(rec.time) : '第 ' + n + ' 关')
        : '完成第 ' + (n - 1) + ' 关后解锁';
      b.innerHTML = (isUnlocked ? n : '·') +
        (rec ? '<span class="mini-stars">' + '★'.repeat(rec.stars) + '</span>' : '');
      b.onclick = () => startStage(tier.id, n);
      grid.appendChild(b);
    }
    const recent = $('recentList');
    if (!store.history.length) {
      recent.innerHTML = '<div class="recent-empty">还没有通关记录，从第 1 关开始吧。</div>';
    } else {
      recent.innerHTML = store.history.slice(0, 5).map((h) => {
        const parts = String(h.key || '').split('-');
        const t = tierById(parts[0]);
        return '<div class="recent-row"><span class="k">' + escapeHtml(t.short) + ' · 第 ' + parts[1] + ' 关 ' +
          '<span style="color:var(--amber)">' + '★'.repeat(h.stars) + '</span></span>' +
          '<span class="v">' + fmtTime(h.time) + '</span></div>';
      }).join('');
    }
    renderSrs();
  }
  function renderSrs() {
    const s = srsStats();
    $('srsDue').textContent = s.due;
    $('srsLearning').textContent = s.learning;
    $('srsMastered').textContent = s.mastered;
    $('srsCount').textContent = s.total ? s.total + ' 词' : '';
    $('btnReview').textContent = s.due > 0
      ? '开始复习 (' + s.due + ')'
      : (s.total > s.mastered ? '全部再练' : '开始复习');
    if (srsListOpen) renderSrsList();
  }
  function renderSrsList() {
    const cards = Object.keys(store.srs).map((w) => store.srs[w]).sort((a, b) => a.lvl - b.lvl || b.miss - a.miss);
    const el = $('srsList');
    if (!el) return;
    if (!cards.length) {
      el.innerHTML = '<div class="srs-empty">还没有收词。闯关时拼错或用提示的词会自动进来。</div>';
      return;
    }
    el.innerHTML = cards.map((c) =>
      '<div class="review-word-row"><span class="rw-en">' + escapeHtml(c.w) + '</span>' +
      '<span class="rw-zh">' + escapeHtml(c.zh) + '</span>' +
      '<span class="rw-lv">' + escapeHtml(srsLabel(c)) + '</span>' +
      '<button class="rw-del" data-del="' + escapeHtml(c.w) + '" title="移出错题本">×</button></div>'
    ).join('');
    el.querySelectorAll('.rw-del').forEach((b) => {
      b.onclick = () => {
        const w = b.dataset.del;
        delete store.srs[w];
        saveLocal();
        renderSrs();
        pushRecords();
        toast('已移出错题本：' + w);
      };
    });
  }
  function openSrsList() {
    srsListOpen = true;
    openModal('<h2>错题本</h2>' +
      '<p class="lead">拼错或用过提示的词会自动收进来。每拼对一次，复习间隔按 1 → 3 → 7 → 14 → 30 天拉长；拼错则回到今天重练。复习用字母块速记，不计入闯关榜。</p>' +
      '<div class="review-list" id="srsList"></div>' +
      '<div class="modal-actions"><button class="btn primary" id="btnListReview">开始复习</button>' +
      '<button class="btn" id="btnCloseSrs">关闭</button></div>');
    renderSrsList();
    $('btnCloseSrs').onclick = closeModal;
    $('btnListReview').onclick = () => { closeModal(); startReview(srsStats().due === 0); };
  }

  // ---------------- 弹窗 ----------------
  function openModal(html) { $('modalCard').innerHTML = html; $('modal').classList.add('show'); }
  function closeModal() { srsListOpen = false; $('modal').classList.remove('show'); }
  function openPlayerModal() {
    openModal('<h2>玩家名字</h2>' +
      '<p class="lead">这个名字会显示在排行榜上，数独和纵横填字共用同一份档案。</p>' +
      '<label class="field-label" for="playerInput">名字（最多 20 字）</label>' +
      '<input class="text-input" id="playerInput" maxlength="20" value="' + escapeHtml(store.player.name) + '">' +
      '<p class="player-id">玩家编号 <code>' + escapeHtml(store.player.id) + '</code> · 换设备时用同一编号可拉回记录</p>' +
      '<div class="modal-actions"><button class="btn primary" id="btnSaveName">保存名字</button>' +
      '<button class="btn" id="btnCancelModal">取消</button></div>');
    $('playerInput').focus();
    $('playerInput').select();
    $('btnCancelModal').onclick = closeModal;
    $('btnSaveName').onclick = () => {
      const name = $('playerInput').value.replace(/\s+/g, ' ').trim().slice(0, 20);
      if (!name) { toast('名字不能为空'); return; }
      store.player.name = name;
      if (sdStore.player && sdStore.player.id === store.player.id) {
        sdStore.player.name = name;
        writeLs(SD_KEY, sdStore);
        fetch(sdUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => {});
      }
      saveLocal();
      renderPlayer();
      closeModal();
      pushRecords().then(loadLeaderboard);
      toast('名字已保存');
    };
  }
  function openHelpModal() {
    openModal('<h2>怎么玩</h2>' +
      '<p class="lead">在网格里横向、纵向交叉填英文单词。横竖共用的格子里，字母两边都算数；每连成一个词，立刻弹出它的中文意思。</p>' +
      '<ul class="rules">' +
      '<li><b>五级闯关</b>：小学 6 关 → 初中 9 关 → 高中 12 关 → 四级 15 关 → 六级 18 关，共 60 关 438 词，每关一张固定填字网格。</li>' +
      '<li><b>怎么填</b>：点格子或下方线索选定横向 / 纵向词条，再敲键盘或点字母键。点同一个交叉格可切换横竖方向；填错的字母不会落格，会记一次失误。</li>' +
      '<li><b>难度递进</b>：小学给中文线索和引导；初中给中文线索；高中起默认只给词性和字母长度，点「看中文」或「提示」解锁中文线索，交叉字母能帮你推理。</li>' +
      '<li><b>星级</b>：零失误零提示 3 星；失误加提示不超过 3 次 2 星；通关 1 星。提示与看中文都会计入错题本。</li>' +
      '<li><b>错题本 · 字母速记</b>：拼错或用提示的词自动收进错题本，用字母块速记按 1 → 3 → 7 → 14 → 30 天间隔回来复习；复习成绩单独保存，不计入闯关排行榜。</li>' +
      '<li><b>键盘</b>：A–Z 填字母，Backspace 撤销一格，方向键 / Tab 切换方向，Enter 关闭词义卡。</li>' +
      '</ul><div class="modal-actions"><button class="btn primary" id="btnGotIt">开始闯关</button></div>');
    $('btnGotIt').onclick = closeModal;
  }

  // ---------------- 事件绑定 ----------------
  function bind() {
    // 字母键盘
    const pad = $('letterPad');
    ALPHABET.split('').forEach((ch) => {
      const b = document.createElement('button');
      b.className = 'lkey';
      b.textContent = ch;
      b.dataset.ch = ch;
      b.onclick = () => {
        if (st && st.mode === 'review') {
          const idx = st.slots.length;
          const tile = st.pool.find((t) => !t.used && t.ch === ch.toLowerCase());
          if (tile) pickTile(tile.id, false);
          else if (st.word[idx] !== ch.toLowerCase()) {
            st.errors += 1; noteMissReview(); if (Sound) Sound.error();
            toast('这个字母不对，再想想'); renderStageMeta();
          }
        } else inputLetter(ch.toLowerCase());
      };
      pad.appendChild(b);
    });
    $('fnUndo').onclick = () => { if (st && st.mode === 'review') undoReview(); else undoFill(); };
    $('fnDir').onclick = toggleDir;
    $('fnHint').onclick = useHint;
    $('btnNextWord').onclick = nextWord;
    $('btnPause').onclick = togglePause;
    $('playerChip').onclick = openPlayerModal;
    $('btnHelp').onclick = openHelpModal;
    $('btnReview').onclick = () => startReview(srsStats().due === 0);
    $('btnSrsList').onclick = openSrsList;
    $('modal').onclick = (e) => { if (e.target === $('modal')) closeModal(); };

    $('lbTabs').querySelectorAll('.lb-tab').forEach((btn) => {
      btn.onclick = () => {
        lbTier = btn.dataset.tier;
        $('lbTabs').querySelectorAll('.lb-tab').forEach((b) => b.classList.toggle('active', b === btn));
        loadLeaderboard();
      };
    });

    const sb = $('btnSound');
    function applySound() {
      if (Sound) Sound.setEnabled(store.settings.sound);
      sb.setAttribute('aria-pressed', store.settings.sound ? 'true' : 'false');
      sb.classList.toggle('on', !!store.settings.sound);
      sb.querySelector('.wave').style.display = store.settings.sound ? '' : 'none';
      sb.querySelector('.wave2').style.display = store.settings.sound ? '' : 'none';
      sb.querySelector('.mute-x').style.display = store.settings.sound ? 'none' : '';
    }
    sb.onclick = () => {
      store.settings.sound = !store.settings.sound;
      sdStore.settings = sdStore.settings || {};
      sdStore.settings.sound = store.settings.sound;
      writeLs(SD_KEY, sdStore);
      saveLocal();
      applySound();
    };
    applySound();

    document.addEventListener('keydown', (e) => {
      if ($('modal').classList.contains('show')) {
        if (e.key === 'Escape') closeModal();
        return;
      }
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      if (e.key === 'Backspace') {
        e.preventDefault();
        if (st && st.mode === 'review') undoReview(); else undoFill();
        return;
      }
      if (e.key === 'Enter') {
        if ($('reveal').classList.contains('show')) { e.preventDefault(); nextWord(); }
        return;
      }
      if (e.key === 'Tab' && st && st.mode === 'stage' && !st.done && !st.paused) {
        e.preventDefault(); toggleDir(); return;
      }
      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
          st && st.mode === 'stage' && !st.done && !st.paused) {
        e.preventDefault();
        const cell = st.puzzle.cells[st.cursor];
        const dr = e.key === 'ArrowDown' ? 1 : (e.key === 'ArrowUp' ? -1 : 0);
        const dc = e.key === 'ArrowRight' ? 1 : (e.key === 'ArrowLeft' ? -1 : 0);
        const dest = ck(cell.r + dr, cell.c + dc);
        if (st.puzzle.cells[dest]) {
          st.cursor = dest;
          const want = dr ? 'D' : 'A';
          const idx = (st.cellEntries[dest] || []).find((i) => st.entries[i].dir === want);
          if (idx !== undefined) st.active = idx;
          renderStage();
        }
        return;
      }
      if (/^[a-zA-Z]$/.test(e.key) && st && !st.done && !st.paused) {
        const ch = e.key.toLowerCase();
        if (st.mode === 'review') {
          const expect = st.word[st.slots.length];
          const tile = st.pool.find((t) => !t.used && t.ch === ch);
          if (tile) pickTile(tile.id, false);
          else if (ch !== expect && DECOY_POOL.indexOf(ch) >= 0) {
            st.errors += 1; noteMissReview(); if (Sound) Sound.error();
            toast('这个字母不对，再想想'); renderStageMeta();
          }
        } else inputLetter(ch);
      }
    });

    window.addEventListener('online', syncCloud);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { loadLeaderboard(); renderSrs(); }
    });
  }

  // ---------------- 启动 ----------------
  bind();
  activeTier = activeTier || 'primary';
  startStage(activeTier, 1);
  renderSrs();
  syncCloud();

  window.__word = {
    state: () => st,
    srs: () => store.srs,
    srsStats,
    startReview,
    startStage,
    srsMark,
    syncCloud,
    inputLetter,
    selectCell,
    selectEntry,
    toggleDir,
    useHint
  };
})();
