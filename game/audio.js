/* ============================================================
   音效引擎 · 全部由 Web Audio 实时合成（操作音效 + 轻柔背景音乐，无音频文件）
   ============================================================ */
(function (root) {
  'use strict';

  const NOTE = {
    C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880,
    C6: 1046.5, D6: 1174.66, E6: 1318.51, G6: 1567.98
  };
  // 背景音乐：C 大调五声琶音 + 柔和低音，安静不抢戏
  const MUSIC_SEQ = [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.A5, NOTE.G5, NOTE.E5, NOTE.D5, NOTE.G5];
  const BASS_SEQ = [130.81, 110.00, 87.31, 98.00];

  /** 生成一段极短静音 WAV，供 iOS / 微信内置浏览器解锁音频会话 */
  function silentWavUrl() {
    try {
      const rate = 8000, samples = 64;
      const buf = new ArrayBuffer(44 + samples * 2);
      const v = new DataView(buf);
      const put = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      put(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); put(8, 'WAVE');
      put(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
      v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
      v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      put(36, 'data'); v.setUint32(40, samples * 2, true);
      return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    } catch (e) { return ''; }
  }

  const Engine = {
    ctx: null,
    master: null,
    verb: null,
    enabled: true,
    volume: 0.9,
    musicTimer: null,
    musicStep: 0,
    gestureSeen: false,
    firstUnlockPlayed: false,
    warmEl: null,
    warmUrl: '',

    init() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended' && this.ctx.resume) {
          try { Promise.resolve(this.ctx.resume()).catch(() => {}); } catch (e) { /* 需用户手势 */ }
        }
        return this.ctx;
      }
      const AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) { this.enabled = false; return null; }
      const ctx = new AC();
      this.ctx = ctx;

      this.master = ctx.createGain();
      this.master.gain.value = this.enabled ? this.volume : 0;

      // 极简混响：短脉冲响应 + 湿声
      const conv = ctx.createConvolver();
      const len = Math.floor(ctx.sampleRate * 0.9);
      const buf = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch);
        for (let i = 0; i < len; i++) {
          d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
        }
      }
      conv.buffer = buf;
      const wet = ctx.createGain();
      wet.gain.value = 0.17;
      conv.connect(wet);
      wet.connect(this.master);

      this.verb = conv;
      this.master.connect(ctx.destination);
      // iOS Safari 要求音频上下文在手势中真正启动一个节点，否则一直被挂起
      try {
        const b = ctx.createBuffer(1, 1, ctx.sampleRate);
        const s = ctx.createBufferSource();
        s.buffer = b;
        s.connect(this.master);
        s.start(0);
      } catch (e) { /* 忽略 */ }
      if (ctx.state === 'suspended' && ctx.resume) {
        try { Promise.resolve(ctx.resume()).catch(() => {}); } catch (e) { /* 等首次手势 */ }
      }
      return ctx;
    },

    /** 在用户手势中同步调用：解锁移动端浏览器音频并启动背景音乐 */
    unlock() {
      if (!this.enabled) return;
      // iOS / 微信内置浏览器：在手势同步栈里播放一次静音 <audio> 预热音频通道
      try {
        if (!this.warmEl) {
          this.warmUrl = silentWavUrl();
          if (this.warmUrl) {
            const el = new Audio(this.warmUrl);
            el.volume = 0.01;
            el.preload = 'auto';
            this.warmEl = el;
          }
        }
        if (this.warmEl) {
          this.warmEl.currentTime = 0;
          const p = this.warmEl.play();
          if (p && p.catch) p.catch(() => {});
        }
      } catch (e) { /* 忽略 */ }

      const ctx = this.init();
      if (!ctx) return;
      const go = () => {
        if (!this.enabled) return;
        this.startMusic();
        // 首次解锁给一声轻提示，确认音频确实已通
        if (!this.firstUnlockPlayed) {
          this.firstUnlockPlayed = true;
          this.tone(NOTE.G5, { type: 'triangle', dur: 0.2, gain: 0.16, verb: 0.4 });
          this.tone(NOTE.C6, { type: 'triangle', dur: 0.26, gain: 0.16, delay: 0.09, verb: 0.5 });
        }
      };
      if (ctx.state === 'running') go();
      else if (ctx.resume) {
        try {
          const p = ctx.resume();
          if (p && p.then) p.then(go).catch(() => {});
          else go();
        } catch (e) { /* 忽略 */ }
      }
    },

    setEnabled(on) {
      this.enabled = !!on;
      if (!this.enabled) this.stopMusic();
      if (this.master && this.ctx) {
        this.master.gain.cancelScheduledValues(this.ctx.currentTime);
        this.master.gain.setTargetAtTime(this.enabled ? this.volume : 0, this.ctx.currentTime, 0.02);
      }
      if (this.enabled && this.gestureSeen) this.unlock();
    },

    setVolume(v) {
      this.volume = Math.max(0, Math.min(1, v));
      if (this.master) this.master.gain.setTargetAtTime(this.enabled ? this.volume : 0, this.ctx.currentTime, 0.02);
    },

    /** 轻柔背景音乐循环（无音频文件） */
    startMusic() {
      if (!this.enabled || !this.ctx || this.musicTimer) return;
      const step = () => {
        if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
        if (root.document && root.document.hidden) return;
        const i = this.musicStep++;
        const f = MUSIC_SEQ[i % MUSIC_SEQ.length];
        this.tone(f, { type: 'sine', dur: 0.52, gain: 0.085, attack: 0.025, verb: 0.55 });
        if (i % 4 === 0) {
          this.tone(BASS_SEQ[Math.floor(i / 4) % BASS_SEQ.length], {
            type: 'sine', dur: 1.5, gain: 0.07, attack: 0.12, verb: 0.3
          });
        }
      };
      step();
      this.musicTimer = root.setInterval(step, 480);
    },

    stopMusic() {
      if (this.musicTimer) {
        root.clearInterval(this.musicTimer);
        this.musicTimer = null;
      }
    },

    /** 一个带包络的音 */
    tone(freq, opts) {
      if (!this.enabled) return;
      const ctx = this.init();
      if (!ctx) return;
      const o = Object.assign({
        type: 'sine', dur: 0.16, gain: 0.16, attack: 0.005, delay: 0,
        slideTo: null, verb: 0, filter: null
      }, opts || {});

      const t0 = ctx.currentTime + o.delay;
      const osc = ctx.createOscillator();
      osc.type = o.type;
      osc.frequency.setValueAtTime(freq, t0);
      if (o.slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.slideTo), t0 + o.dur);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(o.gain, t0 + o.attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);

      let node = osc;
      if (o.filter) {
        const f = ctx.createBiquadFilter();
        f.type = o.filter.type || 'lowpass';
        f.frequency.value = o.filter.freq || 2000;
        f.Q.value = o.filter.q || 1;
        node.connect(f);
        node = f;
      }
      node.connect(g);
      g.connect(this.master);
      if (o.verb && this.verb) {
        const send = ctx.createGain();
        send.gain.value = o.verb;
        g.connect(send);
        send.connect(this.verb);
      }
      osc.start(t0);
      osc.stop(t0 + o.dur + 0.05);
    },

    /** 短噪声（纸张感） */
    noise(opts) {
      if (!this.enabled) return;
      const ctx = this.init();
      if (!ctx) return;
      const o = Object.assign({ dur: 0.05, gain: 0.05, freq: 2600, q: 0.9, delay: 0 }, opts || {});
      const t0 = ctx.currentTime + o.delay;
      const len = Math.max(1, Math.floor(ctx.sampleRate * o.dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = o.freq;
      bp.Q.value = o.q;
      const g = ctx.createGain();
      g.gain.value = o.gain;
      src.connect(bp); bp.connect(g); g.connect(this.master);
      src.start(t0);
    },

    // ---------- 具体音效 ----------
    place() {
      this.tone(NOTE.E5, { type: 'triangle', dur: 0.12, gain: 0.24, slideTo: NOTE.D5 });
      this.noise({ dur: 0.055, gain: 0.06, freq: 3200 });
    },
    note() {
      this.tone(NOTE.G6, { type: 'sine', dur: 0.07, gain: 0.09 });
      this.noise({ dur: 0.035, gain: 0.03, freq: 4200 });
    },
    select() {
      this.tone(1200, { type: 'sine', dur: 0.06, gain: 0.13 });
    },
    erase() {
      this.tone(NOTE.D5, { type: 'triangle', dur: 0.13, gain: 0.16, slideTo: NOTE.C5 * 0.85 });
    },
    error() {
      this.tone(146.83, { type: 'triangle', dur: 0.28, gain: 0.28, slideTo: 110 });
      this.tone(155.56, { type: 'sine', dur: 0.26, gain: 0.16, slideTo: 116 });
      this.noise({ dur: 0.1, gain: 0.07, freq: 480 });
    },
    unit() {
      this.tone(NOTE.C6, { type: 'triangle', dur: 0.26, gain: 0.18, verb: 0.5 });
      this.tone(NOTE.G6, { type: 'sine', dur: 0.34, gain: 0.11, delay: 0.06, verb: 0.7 });
    },
    hint() {
      this.tone(NOTE.A5, { type: 'sine', dur: 0.18, gain: 0.16, slideTo: NOTE.C6 });
      this.tone(NOTE.E6, { type: 'sine', dur: 0.24, gain: 0.09, delay: 0.08, verb: 0.4 });
    },
    undo() {
      this.tone(NOTE.G5, { type: 'triangle', dur: 0.1, gain: 0.14, slideTo: NOTE.E5 });
    },
    win() {
      const seq = [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6, NOTE.E6, NOTE.G6];
      seq.forEach((f, i) => {
        this.tone(f, { type: 'triangle', dur: 0.42, gain: 0.2, delay: i * 0.085, verb: 0.7 });
      });
      this.tone(NOTE.C5 / 2, { type: 'sine', dur: 0.9, gain: 0.16, delay: 0.12, verb: 0.5 });
    },
    lose() {
      const seq = [NOTE.G5, NOTE.E5, NOTE.D5, NOTE.C5 * 0.75];
      seq.forEach((f, i) => {
        this.tone(f, { type: 'triangle', dur: 0.3, gain: 0.18, delay: i * 0.11, verb: 0.5 });
      });
    },
    chime() {
      [NOTE.C5, NOTE.E5, NOTE.G5].forEach((f, i) => {
        this.tone(f, { type: 'triangle', dur: 0.28, gain: 0.24, delay: i * 0.09, verb: 0.5 });
      });
    },
    tick() {
      this.tone(1800, { type: 'sine', dur: 0.03, gain: 0.03 });
    }
  };

  // 移动端必须在 touchstart / touchend / click 等真实手势同步栈内解锁音频
  ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'click', 'keydown'].forEach((ev) => {
    root.addEventListener(ev, () => {
      Engine.gestureSeen = true;
      if (Engine.enabled) Engine.unlock();
    }, false);
  });
  if (root.document) {
    root.document.addEventListener('visibilitychange', () => {
      if (root.document.hidden) Engine.stopMusic();
      else if (Engine.enabled && Engine.gestureSeen) Engine.unlock();
    });
    root.document.addEventListener('WeixinJSBridgeReady', () => Engine.unlock(), false);
  }
  if (root.WeixinJSBridge && root.WeixinJSBridge.invoke) {
    root.WeixinJSBridge.invoke('getNetworkType', () => Engine.unlock());
  }
  root.addEventListener('pageshow', () => {
    if (Engine.enabled && Engine.gestureSeen) Engine.unlock();
  });

  root.Sound = Engine;
})(window);
