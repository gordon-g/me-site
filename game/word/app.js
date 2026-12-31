/* ============================================================
   英文填词 · 主程序（字母块连线拼写 + 五级闯关 + 服务器档案/排行榜）
   ============================================================ */
(function () {
  'use strict';

  const DATA = window.WORD_DATA;
  const Sound = window.Sound;
  const TIERS = DATA.tiers;
  const WORDS = DATA.words;
  const $ = (id) => document.getElementById(id);
  const KEY = 'word54:v1';
  const SD_KEY = 'sudoku54:v1';
  const DECOY_POOL = 'abcdefghijklmnopqrstuvwxyz';

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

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
  store.settings = Object.assign({ sound: true }, store.settings || {});
  if (sdStore.settings && typeof sdStore.settings.sound === 'boolean' && !store.settings._init) {
    store.settings.sound = sdStore.settings.sound;
    store.settings._init = true;
  }

  function saveLocal() {
    writeLs(KEY, store);
  }
  saveLocal();

  function tierById(id) { return TIERS.find((t) => t.id === id) || TIERS[0]; }
  function stageKey(tierId, n) { return tierId + '-' + n; }
  function stageWords(tier, n) {
    const all = WORDS[tier.id] || [];
    return all.slice((n - 1) * tier.perStage, n * tier.perStage);
  }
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

  // ---------------- 云端档案 ----------------
  let syncOk = null;
  function setSync(ok) {
    syncOk = ok;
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
        stats: computeStats()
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
        if (p.name) store.player.name = p.name;
        saveLocal();
        renderPlayer();
        renderSide();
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

  function startStage(tierId, stageNo) {
    const tier = tierById(tierId);
    if (stageNo < 1 || stageNo > tier.stages || !unlocked(tierId, stageNo)) {
      toast('这一关还没解锁，先完成上一关吧');
      return;
    }
    clearTimeout(revealTimer);
    const list = stageWords(tier, stageNo);
    st = {
      tierId, stageNo, tier, list,
      idx: 0, slots: [], stack: [], pool: [],
      errors: 0, hints: 0, clueUnlocked: !!tier.clueZh,
      solved: [], startedAt: Date.now(), accumulated: 0,
      paused: false, done: false, seq: 0
    };
    $('reveal').classList.remove('show');
    $('summary').classList.remove('show');
    loadWord();
    renderSide();
    renderClock();
  }

  function makePool(target, tier) {
    const letters = target.split('');
    for (let i = 0; i < tier.distract; i++) {
      const c = DECOY_POOL[Math.floor(Math.random() * DECOY_POOL.length)];
      letters.push(c);
    }
    let order;
    for (let k = 0; k < 8; k++) {
      order = shuffle(letters.map((ch, i) => ({ id: 't' + (++st.seq), ch, used: false })));
      if (order.map((x) => x.ch).join('') !== target) break;
    }
    return order;
  }

  function loadWord() {
    const entry = st.list[st.idx];
    if (!entry) { finishStage(); return; }
    st.word = entry[0];
    st.pos = entry[1];
    st.zh = entry[2];
    st.slots = [];
    st.stack = [];
    st.pool = makePool(st.word, st.tier);
    if (st.tier.giveFirst) {
      const idx = st.pool.findIndex((t) => t.ch === st.word[0]);
      if (idx >= 0) { st.slots.push(st.pool[idx].ch); st.pool.splice(idx, 1); }
    }
    $('reveal').classList.remove('show');
    renderStage();
  }

  function pickTile(id, fromHint) {
    if (!st || st.done || st.paused || $('reveal').classList.contains('show')) return;
    const tile = st.pool.find((t) => t.id === id);
    if (!tile || tile.used) return;
    const expect = st.word[st.slots.length];
    if (tile.ch === expect) {
      tile.used = true;
      st.slots.push(tile.ch);
      st.stack.push(tile.id);
      if (Sound) Sound.place();
      renderStage();
      if (st.slots.length === st.word.length) solveWord();
    } else {
      st.errors += 1;
      if (Sound) Sound.error();
      const el = document.querySelector('[data-tile="' + id + '"]');
      if (el) {
        el.classList.remove('wrong');
        void el.offsetWidth;
        el.classList.add('wrong');
        setTimeout(() => el.classList.remove('wrong'), 360);
      }
      if (!fromHint) toast('这个字母不对，再想想');
      renderStageMeta();
    }
  }

  function solveWord() {
    if (Sound) Sound.unit();
    st.solved.push({ w: st.word, pos: st.pos, zh: st.zh });
    $('revealWord').textContent = st.word;
    $('revealPos').textContent = st.pos;
    $('revealZh').textContent = st.zh;
    $('reveal').classList.add('show');
    $('revealCountdown').textContent = st.idx === st.list.length - 1
      ? '这是本关最后一个词…' : '马上进入下一个词…';
    renderStage();
    clearTimeout(revealTimer);
    revealTimer = setTimeout(nextWord, 2600);
  }

  function nextWord() {
    clearTimeout(revealTimer);
    if (!st || st.done) return;
    $('reveal').classList.remove('show');
    st.idx += 1;
    if (st.idx >= st.list.length) finishStage();
    else loadWord();
  }

  function finishStage() {
    if (!st || st.done) return;
    st.done = true;
    st.accumulated = elapsedMs();
    const seconds = Math.max(1, Math.round(st.accumulated / 1000));
    const stars = st.errors === 0 && st.hints === 0 ? 3 : (st.errors + st.hints <= 3 ? 2 : 1);
    const points = st.list.length * 10 + stars * 20;
    const key = stageKey(st.tierId, st.stageNo);
    const rec = {
      stars, time: seconds, errors: st.errors, hints: st.hints,
      words: st.list.length, date: Date.now()
    };
    const cur = store.progress[key];
    if (!cur || stars > cur.stars ||
        (stars === cur.stars && (seconds < cur.time ||
        (seconds === cur.time && (st.errors + st.hints) < (cur.errors + cur.hints))))) {
      store.progress[key] = rec;
    }
    store.history.unshift({
      key, stars, time: seconds, errors: st.errors, hints: st.hints,
      points, t: Date.now()
    });
    store.history = store.history.slice(0, 40);
    saveLocal();
    if (Sound) Sound.win();
    renderStage();
    renderSide();
    pushRecords().then(loadLeaderboard);
  }

  function undo() {
    if (!st || st.done || st.paused || $('reveal').classList.contains('show')) return;
    if (!st.stack.length) return;
    const id = st.stack.pop();
    const tile = st.pool.find((t) => t.id === id);
    if (tile) tile.used = false;
    st.slots.pop();
    if (Sound) Sound.undo();
    renderStage();
  }

  function useHint() {
    if (!st || st.done || st.paused || $('reveal').classList.contains('show')) return;
    if (!st.clueUnlocked && !st.tier.clueZh) {
      st.clueUnlocked = true;
      st.hints += 1;
      if (Sound) Sound.hint();
      toast('已解锁中文线索');
      renderStage();
      return;
    }
    const idx = st.slots.length;
    const tile = st.pool.find((t) => !t.used && t.ch === st.word[idx]);
    if (!tile) return;
    st.hints += 1;
    pickTile(tile.id, true);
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

  // ---------------- 渲染主面板 ----------------
  function renderStageMeta() {
    if (!st) return;
    $('tierLabel').textContent = st.tier.name;
    $('stageLabel').textContent = '第 ' + st.stageNo + ' 关';
    $('wordProgressChip').textContent = st.solved.length + ' / ' + st.list.length;
    $('posTag').textContent = st.pos;
    $('lenTag').textContent = st.word.length + ' 个字母';
    $('clueTag').textContent = st.clueUnlocked ? '中文线索' : '不给中文';
    $('clueMain').textContent = st.clueUnlocked ? st.zh : '把下面的字母依次连成单词';
    $('clueMain').classList.toggle('plain', !st.clueUnlocked);
    const hints = [];
    if (st.tier.giveFirst) hints.push('已给首字母');
    if (st.tier.distract) hints.push(st.tier.distract + ' 个干扰字母');
    hints.push('失误 ' + st.errors + ' · 提示 ' + st.hints);
    $('clueSub').textContent = hints.join(' · ');
    $('stageBar').style.width = Math.round((st.solved.length / st.list.length) * 100) + '%';
    $('fnUndo').disabled = !st.stack.length;
    $('fnHint').classList.toggle('accent', !st.clueUnlocked);
    $('fnHint').textContent = !st.clueUnlocked
      ? '提示 · 看中文'
      : (st.hints > 0 ? '提示 · 填字母 (' + st.hints + ')' : '提示 · 填字母');
    $('btnPause').classList.toggle('on', st.paused);
  }

  function renderStage() {
    if (!st) return;
    renderStageMeta();
    const playDisplay = st.done ? 'none' : '';
    ['clueBox', 'slots', 'pool', 'padActions'].forEach((id) => { $(id).style.display = playDisplay; });
    if (st.done) {
      renderSummary();
      renderClock();
      return;
    }
    const revealed = $('reveal').classList.contains('show');
    const slotsEl = $('slots');
    slotsEl.innerHTML = '';
    for (let i = 0; i < st.word.length; i++) {
      const el = document.createElement('div');
      el.className = 'slot';
      if (revealed) el.classList.add('done');
      if (i < st.slots.length) {
        el.textContent = st.slots[i].toUpperCase();
        el.classList.add(st.tier.giveFirst && i === 0 ? 'given' : 'filled');
      } else if (!revealed && i === st.slots.length && !st.paused) {
        el.classList.add('next');
      }
      slotsEl.appendChild(el);
    }
    const poolEl = $('pool');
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
    renderSummary();
    renderClock();
  }

  function renderSummary() {
    const box = $('summary');
    if (!st || !st.done) { box.classList.remove('show'); box.innerHTML = ''; return; }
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
      '<span>本关积分 <b>+' + (st.list.length * 10 + stars * 20) + '</b></span>' +
      '</div><div class="word-table">';
    st.solved.forEach((x) => {
      html += '<div class="word-line"><span class="en">' + escapeHtml(x.w) + '</span>' +
        '<span class="p">' + escapeHtml(x.pos) + '</span>' +
        '<span class="zh">' + escapeHtml(x.zh) + '</span></div>';
    });
    html += '</div><div class="summary-actions">';
    if (hasNext) {
      html += '<button class="btn primary" id="btnNextStage">进入第 ' + nextNo + ' 关 →</button>';
    } else if (nextTier) {
      html += '<button class="btn primary" id="btnNextTier">解锁 ' + escapeHtml(nextTier.name) + ' · 第 1 关 →</button>';
    }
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
    // 默认展开玩家进度最高的那一档，否则小学
    let best = 'primary', max = -1;
    TIERS.forEach((t) => {
      const done = Object.keys(store.progress).filter((k) => k.indexOf(t.id + '-') === 0).length;
      if (done > max) { max = done; best = t.id; }
    });
    return best;
  })();

  function renderPlayer() {
    $('playerName').textContent = store.player.name;
  }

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
  }

  // ---------------- 弹窗 ----------------
  function openModal(html) {
    $('modalCard').innerHTML = html;
    $('modal').classList.add('show');
  }
  function closeModal() { $('modal').classList.remove('show'); }

  function openPlayerModal() {
    openModal('<h2>玩家名字</h2>' +
      '<p class="lead">这个名字会显示在排行榜上，数独和英文填词共用同一份档案。</p>' +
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
      // 同步名字到数独（同一玩家同一名字，不动数独成绩）
      if (sdStore.player && sdStore.player.id === store.player.id) {
        sdStore.player.name = name;
        writeLs(SD_KEY, sdStore);
        fetch(sdUrl(), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name })
        }).catch(() => {});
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
      '<p class="lead">依次点击字母块，把打乱的字母连成一个完整英文词。每连成一个词，立刻显示它的中文意思。</p>' +
      '<ul class="rules">' +
      '<li><b>五级闯关</b>：小学 6 关 → 初中 9 关 → 高中 12 关 → 四级 15 关 → 六级 18 关，共 60 关 438 词。</li>' +
      '<li><b>难度递进</b>：小学给首字母、中文线索、无干扰字母；初中加 1 个干扰；高中起去掉首字母和默认中文线索，加 2 个干扰；六级加 3 个干扰。</li>' +
      '<li><b>提示</b>：高中及以上第一次提示解锁中文线索，之后再提示会直接填入一个正确字母。提示与失误会计入星级。</li>' +
      '<li><b>星级</b>：零失误零提示 3 星；失误加提示不超过 3 次 2 星；通关 1 星。</li>' +
      '<li><b>键盘</b>：直接敲字母选块，Backspace 撤销一格，Enter 进入下一个词。</li>' +
      '</ul><div class="modal-actions"><button class="btn primary" id="btnGotIt">开始闯关</button></div>');
    $('btnGotIt').onclick = closeModal;
  }

  // ---------------- 事件绑定 ----------------
  function bind() {
    $('fnUndo').onclick = undo;
    $('fnShuffle').onclick = () => {
      if (!st || st.done || $('reveal').classList.contains('show')) return;
      st.pool = shuffle(st.pool);
      renderStage();
    };
    $('fnHint').onclick = useHint;
    $('btnNextWord').onclick = nextWord;
    $('btnPause').onclick = togglePause;
    $('playerChip').onclick = openPlayerModal;
    $('btnHelp').onclick = openHelpModal;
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
      if (e.key === 'Backspace') { e.preventDefault(); undo(); return; }
      if (e.key === 'Enter' && $('reveal').classList.contains('show')) { e.preventDefault(); nextWord(); return; }
      if (/^[a-zA-Z]$/.test(e.key) && st && !st.done && !st.paused && !$('reveal').classList.contains('show')) {
        const ch = e.key.toLowerCase();
        const expect = st.word[st.slots.length];
        const tile = st.pool.find((t) => !t.used && t.ch === ch);
        if (tile) pickTile(tile.id, false);
        else if (ch !== expect && DECOY_POOL.indexOf(ch) >= 0) {
          st.errors += 1;
          if (Sound) Sound.error();
          toast('这个字母不对，再想想');
          renderStageMeta();
        }
      }
    });

    window.addEventListener('online', syncCloud);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) loadLeaderboard();
    });
  }

  // ---------------- 启动 ----------------
  bind();
  activeTier = activeTier || 'primary';
  startStage(activeTier, 1);
  syncCloud();
})();
