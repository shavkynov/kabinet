// Звуки печатной машинки.
// По умолчанию звук синтезируется на лету. Для каждой клавиши (буквы, пробел, delete, enter) можно загрузить
// свои записи и выбрать одну из них или все вперемешку (см. setKeyFiles и setKeySel).
//
// Звуки клавиш сохраняют прежний тембр. У обычной клавиши высота глухого удара каждый раз
// берётся из одной гаммы (ля-минорная пентатоника) и плавно «ходит» по ней, поэтому набор текста
// складывается в ненавязчивую мелодию, а не в случайный шум.

// Варианты звука клавиш (ключ -> подпись).
export const PROFILES = {
  typewriter: 'Машинка',
  soft: 'Мягкие',
  mech: 'Механика',
  pen: 'Перо',
};

const SCALE = [110.0, 130.81, 146.83, 164.81, 196.0, 220.0]; // ля, до, ре, ми, соль, ля (около прежних 150 Гц)

export class TypeSounds {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noise = null;
    this.enabled = true;
    this.volume = 0.6; // 0..1
    this.keyBuf = { key: [], space: [], enter: [], backspace: [] }; // загруженные записи: [{ file, buffer }]
    this.keySel = { key: 'default', space: 'default', enter: 'default', backspace: 'default' }; // default | * | имя файла
    this.profile = 'typewriter';
    this.last = 0;
    this.noteIdx = 2;
    this.wasRunning = false; // контекст хотя бы раз работал: если он перестал, это сбой, а не «ещё не разрешили звук»
    this.away = null;
    this.stuckSince = 0;
    this.lastResumeAt = 0;
    this._lastResumeFromGesture = false;
    this._resumePromise = null;
    this._pendingPlay = null;
    this.tick = null;
    this._reviveTimer = 0;
    this._watchdog = 0;
    this._resetListeners = new Set();
    this._activeCheckers = new Set();

    const markAway = (hidden = false) => {
      if (!this.away) {
        this.away = {
          wall: Date.now(),
          ct: this.ctx ? this.ctx.currentTime : 0,
          outCt: this.ctx ? this._outputTime(this.ctx) : 0,
          hidden: !!hidden,
        };
      } else if (hidden) {
        this.away.hidden = true;
      }
    };

    // После долгого сворачивания или смены звукового устройства WKWebView/WebView2 может оставить контекст
    // в «живом» состоянии без реального вывода звука — при возвращении проверяем, шли ли аудиочасы.
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) markAway(true);
        else this.revive();
      });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', () => markAway(false));
      window.addEventListener('focus', () => {
        if (typeof document === 'undefined' || !document.hidden) this.revive();
        else this._scheduleRevive();
      });
      window.addEventListener('pageshow', () => {
        if (typeof document === 'undefined' || !document.hidden) this.revive();
      });
      window.addEventListener('kabinet:window-focus', (e) => {
        const d = e && e.detail;
        if (!d) return;
        if (d.focused === false || d.minimized === true) {
          markAway(!!d.minimized || (typeof document !== 'undefined' && document.hidden));
        } else if (d.focused === true) {
          this.revive();
          if (typeof document !== 'undefined' && document.hidden) this._scheduleRevive();
        }
      });
    }
    if (typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
      navigator.mediaDevices.addEventListener('devicechange', () => {
        if (this.ctx) this._drop('devicechange');
      });
    }
  }

  onReset(fn) {
    if (typeof fn === 'function') this._resetListeners.add(fn);
    return () => this._resetListeners.delete(fn);
  }

  addActiveChecker(fn) {
    if (typeof fn === 'function') this._activeCheckers.add(fn);
    return () => this._activeCheckers.delete(fn);
  }

  _hasActiveStream() {
    for (const fn of this._activeCheckers) {
      try { if (fn()) return true; } catch { /* ignore */ }
    }
    return false;
  }

  _outputTime(ctx) {
    if (!ctx || typeof ctx.getOutputTimestamp !== 'function') return 0;
    try {
      const ts = ctx.getOutputTimestamp();
      return ts && typeof ts.contextTime === 'number' && ts.contextTime > 0 ? ts.contextTime : 0;
    } catch {
      return 0;
    }
  }

  setProfile(name) {
    this.profile = Object.hasOwn(PROFILES, name) ? name : 'typewriter';
    if (this.native) this.native.dirty();
  }

  /** Какая запись играет для клавиши: 'default' (синтез), '*' (любая из загруженных) или имя файла. */
  setKeySel(kind, sel) {
    if (Object.hasOwn(this.keyBuf, kind)) this.keySel[kind] = sel || 'default';
    if (this.native) this.native.dirty();
  }

  setKeyFiles(kind, items) {
    if (Object.hasOwn(this.keyBuf, kind)) this.keyBuf[kind] = items;
    if (this.native) this.native.dirty();
  }

  /** Байты файла -> AudioBuffer (без создания преждевременного AudioContext на старте). */
  async decode(data) {
    const copy = () => (data instanceof ArrayBuffer ? data.slice(0) : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    const OAC = typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext);
    if (OAC) {
      try {
        return await new OAC(1, 1, 44100).decodeAudioData(copy());
      } catch { /* ниже запасной путь через рабочий AudioContext */ }
    }
    const ctx = this._ensure(0, false);
    if (!ctx) throw new Error('Звук недоступен.');
    return ctx.decodeAudioData(copy());
  }

  /** Контекст звука (создаётся при первом обращении, пытается «проснуться»). */
  getContext() {
    return this._ensure(0, false);
  }

  setEnabled(on) {
    this.enabled = !!on;
  }

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, v));
    if (this.master) this.master.gain.value = this.volume * this.volume;
  }

  /** Короткая демонстрация для кнопки «Проверить звук». */
  test() {
    this.warmUp(true);
    const seq = [['key', 0], ['key', 140], ['key', 270], ['space', 420], ['key', 560], ['backspace', 740], ['enter', 1000]];
    for (const [kind, ms] of seq) setTimeout(() => this.play(kind, true), ms);
  }

  _createContext() {
    const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return null;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume * this.volume;
    this.master.connect(ctx.destination);

    const len = ctx.sampleRate; // секунда белого шума, из неё нарезаются щелчки
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noise = buf;
    if (typeof ctx.addEventListener === 'function') {
      ctx.addEventListener('statechange', () => {
        if (this.ctx !== ctx) return;
        if (ctx.state === 'closed' || ctx.state === 'interrupted') {
          this._drop('statechange');
        } else if (ctx.state === 'running') {
          this._flushPending(ctx);
        }
      });
    }
    return ctx;
  }

  _flushPending(ctx) {
    const p = this._pendingPlay;
    if (!p || p.ctx !== ctx || this.ctx !== ctx || ctx.state !== 'running' || (!this.enabled && !p.force) || this.volume <= 0) return;
    this._pendingPlay = null;
    if (performance.now() - p.at < 600) this._emit(ctx, p.kind);
  }

  _resumeCtx(fromGesture = false) {
    if (!this.ctx) return null;
    if (this._resumePromise && (!fromGesture || this._lastResumeFromGesture)) return this._resumePromise;
    this._lastResumeFromGesture = !!fromGesture;
    try {
      const ctx = this.ctx;
      const r = ctx.resume();
      if (r && typeof r.then === 'function') {
        this._resumePromise = r.then(
          () => {
            if (this.ctx === ctx) {
              this._resumePromise = null;
              if (ctx.state === 'running') this._flushPending(ctx);
            }
          },
          () => { if (this.ctx === ctx) this._resumePromise = null; },
        );
        return this._resumePromise;
      }
    } catch { /* разбудит следующий жест */ }
    return null;
  }

  _rebind() {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || typeof ctx.suspend !== 'function') return;
    try {
      const r = ctx.suspend();
      if (r && typeof r.then === 'function') {
        r.then(() => {
          if (this.ctx === ctx && ctx.state === 'suspended') return this._resumeCtx(false);
        }).catch(() => {});
      }
    } catch { /* ignore */ }
  }

  _ensure(depth = 0, fromGesture = false) {
    if (!this.ctx && !this._createContext()) return null;
    const now = performance.now();
    const state = this.ctx.state;
    // После долгого сворачивания/сна звуковое устройство может уйти: контекст остаётся «suspended»,
    // «interrupted» или «closed» и сам не оживает. Пробуем resume с задержкой, при долгом зависании — строим заново.
    if (state === 'closed' || state === 'interrupted') {
      return this._replace('dead', depth, fromGesture);
    }
    if (state === 'running') {
      this.wasRunning = true;
      this.stuckSince = 0;
      this.lastResumeAt = 0;
      this._lastResumeFromGesture = false;
      this._resumePromise = null;
      // Контекст числится «running», но его часы стоят: звука нет (так «засыпает» звук в свёрнутом окне).
      // Проверяем замирание до обновления this.tick: настенное время ловит и сон/заморозку таймеров.
      const ct = this.ctx.currentTime;
      const outCt = this._outputTime(this.ctx);
      const wallNow = Date.now();
      const perfDt = this.tick ? now - this.tick.at : 0;
      const wallDt = this.tick ? wallNow - this.tick.wall : 0;
      const span = Math.max(perfDt, wallDt);
      if (this.tick && span >= 45000 && !this._hasActiveStream()) {
        return this._replace('idle', depth, fromGesture);
      }
      if (this.tick && (perfDt > 1200 || wallDt > 600)) {
        const ctStalled = (ct - this.tick.ct) * 1000 < span * 0.25;
        const outDied = this.tick.outCt > 0 && outCt <= 0;
        const outStalled = outDied || (outCt > 0 && this.tick.outCt > 0 && (outCt - this.tick.outCt) * 1000 < span * 0.25);
        if (ctStalled || outStalled) {
          this._note(`ctx stalled: ${((ct - this.tick.ct) * 1000).toFixed(0)} ms of ${span.toFixed(0)} ms (out ${outCt.toFixed(2)} vs ${this.tick.outCt.toFixed(2)})`);
          return this._replace('stalled', depth, fromGesture);
        }
      }
      if (!this.tick || ct > this.tick.ct + 0.02) {
        const prevOut = this.tick ? this.tick.outCt : 0;
        this.tick = { at: now, wall: wallNow, ct, outCt: outCt > 0 ? outCt : prevOut };
      }
      return this.ctx;
    }

    if (!this.stuckSince) {
      this.stuckSince = now;
      this._note(`ctx not running: ${state}`);
    }
    if (now - this.stuckSince > 1600) {
      return this._replace('stuck', depth, fromGesture);
    }
    if (!this.lastResumeAt || now - this.lastResumeAt >= 250 || (fromGesture && !this._lastResumeFromGesture)) {
      this.lastResumeAt = now;
      this._resumePromise = null;
      this._resumeCtx(fromGesture);
    }
    return this.ctx;
  }

  _note(msg) {
    try { window.dispatchEvent(new CustomEvent('kabinet:sound-note', { detail: msg })); } catch { /* журнал недоступен */ }
  }

  _clearTimers() {
    if (this._reviveTimer) {
      clearTimeout(this._reviveTimer);
      this._reviveTimer = 0;
    }
    if (this._watchdog) {
      clearTimeout(this._watchdog);
      this._watchdog = 0;
    }
  }

  _scheduleRevive(ms = 220) {
    if (this._reviveTimer || typeof setTimeout !== 'function') return;
    this._reviveTimer = setTimeout(() => {
      this._reviveTimer = 0;
      if (typeof document === 'undefined' || !document.hidden) this.revive();
    }, ms);
  }

  _resetState(reason) {
    const old = this.ctx;
    const oldMaster = this.master;
    const prefix = reason ? `ctx recreated (${reason})` : 'ctx recreated';
    this._note(`${prefix}, was ${old ? old.state : 'none'}`);
    this._clearTimers();
    this.ctx = null; this.master = null; this.noise = null;
    this.wasRunning = false; this.tick = null; this.stuckSince = 0; this.lastResumeAt = 0;
    this._lastResumeFromGesture = false; this._resumePromise = null; this._pendingPlay = null;
    if (oldMaster) { try { oldMaster.disconnect(); } catch { /* ignore */ } }
    for (const fn of this._resetListeners) {
      try { fn(); } catch { /* ignore */ }
    }
    return old;
  }

  _closeOld(old) {
    if (old) { try { const r = old.close(); if (r && r.catch) r.catch(() => {}); } catch { /* уже закрыт */ } }
  }

  /** Забыть звуковой контекст: следующий звук создаст новый (буферы записей от контекста не зависят). */
  _drop(reason = '') {
    this._closeOld(this._resetState(reason));
  }

  /** Атомарная замена: новый AudioContext открывается до закрытия старого, чтобы CoreAudio-сессия WebKit не обнулялась. */
  _replace(reason, depth, fromGesture) {
    const old = this._resetState(reason);
    const next = depth < 1 ? this._createContext() : null;
    this._closeOld(old);
    return next && depth < 1 ? this._ensure(depth + 1, fromGesture) : null;
  }

  /** Подготовить звуковой контекст на жесте пользователя, не дожидаясь первого удара клавиши. */
  warmUp(force = false) {
    if (!force && !this.enabled) return null;
    if (this.away && (typeof document === 'undefined' || !document.hidden)) this.revive();
    if (!this.ctx || this.ctx.state !== 'running') return this._ensure(0, true);
    if (this.tick && (Date.now() - this.tick.wall >= 1000 || performance.now() - this.tick.at >= 1200)) {
      return this._ensure(0, true);
    }
    return this.ctx;
  }

  /** Окно снова на виду: при простое сбрасываем контекст, при живом эмбиенте проверяем часы и переподключаем CoreAudio. */
  revive() {
    const away = this.away;
    this.away = null;
    if (!this.ctx) {
      this.tick = null;
      return;
    }
    if (this.ctx.state === 'closed' || this.ctx.state === 'interrupted') {
      this._drop('revive-dead');
      return;
    }
    if (!away) {
      if (!this.tick) return;
      const idleMs = Date.now() - this.tick.wall;
      const active = this._hasActiveStream();
      if (!active) {
        if (idleMs >= 1500 || this.ctx.state !== 'running') this._drop('revive-untracked');
        return;
      }
      if (this.ctx.state === 'running' && idleMs > 500) {
        const curOut = this._outputTime(this.ctx);
        const ctDeltaMs = (this.ctx.currentTime - this.tick.ct) * 1000;
        const outDied = this.tick.outCt > 0 && curOut <= 0;
        const outDeltaMs = this.tick.outCt > 0 && curOut > 0 ? (curOut - this.tick.outCt) * 1000 : ctDeltaMs;
        if (outDied || ctDeltaMs < idleMs * 0.25 || outDeltaMs < idleMs * 0.25) {
          this._drop('revive-stalled');
          return;
        }
        if (idleMs >= 1500) this._rebind();
      }
      return;
    }
    this.tick = null;
    const awayMs = Date.now() - away.wall;
    const wasHidden = !!away.hidden;
    const active = this._hasActiveStream();
    const curOut = this._outputTime(this.ctx);

    if (!active) {
      if (wasHidden || awayMs >= 250 || this.ctx.state !== 'running') {
        this._drop(wasHidden ? 'revive-hidden' : 'revive-away');
        return;
      }
      if (awayMs > 500) {
        const ctDeltaMs = (this.ctx.currentTime - away.ct) * 1000;
        const outDied = away.outCt > 0 && curOut <= 0;
        const outDeltaMs = away.outCt > 0 && curOut > 0 ? (curOut - away.outCt) * 1000 : ctDeltaMs;
        if (outDied || ctDeltaMs < awayMs * 0.25 || outDeltaMs < awayMs * 0.25) {
          this._drop('revive-stalled');
          return;
        }
      }
      this.tick = { at: performance.now(), wall: Date.now(), ct: this.ctx.currentTime, outCt: curOut };
      return;
    }

    if (this.ctx.state === 'running') {
      if (awayMs > 500) {
        const ctDeltaMs = (this.ctx.currentTime - away.ct) * 1000;
        const outDied = away.outCt > 0 && curOut <= 0;
        const outDeltaMs = away.outCt > 0 && curOut > 0 ? (curOut - away.outCt) * 1000 : ctDeltaMs;
        if (outDied || ctDeltaMs < awayMs * 0.25 || outDeltaMs < awayMs * 0.25) {
          this._drop('revive-stalled');
          return;
        }
      }
      if (wasHidden || awayMs >= 400) this._rebind();
      this.tick = { at: performance.now(), wall: Date.now(), ct: this.ctx.currentTime, outCt: curOut };
    } else if (wasHidden || awayMs > 500) {
      this._drop('revive-suspended');
    } else {
      this._resumeCtx(false);
    }
  }

  _emit(ctx, kind) {
    try {
      const list = this.keyBuf[kind];
      const sel = this.keySel[kind];
      if (list && list.length && sel !== 'default') {
        const pick = sel === '*' ? list[Math.floor(Math.random() * list.length)] : list.find((x) => x.file === sel);
        if (pick) {
          this._sample(pick.buffer);
          return;
        }
      }
      const t = ctx.currentTime + 0.002;
      const name = Object.hasOwn(PROFILES, this.profile) ? this.profile : 'typewriter';
      const fn = this[`_${kind}_${name}`] || this[`_${kind}_typewriter`] || this._key_typewriter;
      fn.call(this, t);
    } catch {
      this._drop();
    }
  }

  play(kind, force = false) {
    if ((!this.enabled && !force) || this.volume <= 0) return;
    const now = performance.now();
    if (now - this.last < 18) return; // не чаще ~50 звуков в секунду
    this.last = now;
    if (this.native && this.native.play(kind, this.volume)) return;
    const ctx = this._ensure(0, true);
    if (!ctx) return;
    if (ctx.state === 'running') {
      this._pendingPlay = null;
      const ct0 = ctx.currentTime;
      this._emit(ctx, kind);
      if (!this._watchdog && typeof setTimeout === 'function') {
        this._watchdog = setTimeout(() => {
          this._watchdog = 0;
          if (this.ctx === ctx && ctx.state === 'running' && (typeof document === 'undefined' || !document.hidden) && ctx.currentTime <= ct0) {
            this._note('ctx post-play clock frozen');
            this._drop('post-play-frozen');
          }
        }, 180);
      }
      return;
    }
    this._pendingPlay = { ctx, kind, at: now, force };
  }

  /**
   * Лёгкий «динь» при достижении цели по словам: две мягкие чистые ноты из той же гаммы.
   * Не зависит от выключателя звуков клавиш, но подчиняется громкости.
   */
  chime() {
    if (this.volume <= 0) return;
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t = ctx.currentTime + 0.01;
      this._ding(t, 659.25, 0.55, 0.12);        // ми
      this._ding(t + 0.12, 880.0, 0.95, 0.1);   // ля
    } catch {
      this._drop();
    }
  }

  // ---------- готовые записи ----------

  _sample(buffer) {
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = 0.96 + Math.random() * 0.08; // лёгкая случайность, чтобы не было «пулемёта»
    src.connect(this.master);
    src.onended = () => { try { src.disconnect(); } catch { /* ignore */ } };
    src.start();
  }

  // ---------- синтез ----------

  _burst(t, dur, { type = 'bandpass', freq = 2000, q = 1, gain = 0.4, attack = 0.001 } = {}) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.onended = () => {
      try { src.disconnect(); } catch { /* ignore */ }
      try { filter.disconnect(); } catch { /* ignore */ }
      try { g.disconnect(); } catch { /* ignore */ }
    };
    src.start(t, Math.random() * 0.5, dur + 0.05);
    return filter;
  }

  // Глухой удар с падающим тоном: from -> to за dur секунд.
  _tone(t, from, to, dur, gain, type = 'sine') {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(this.master);
    osc.onended = () => {
      try { osc.disconnect(); } catch { /* ignore */ }
      try { g.disconnect(); } catch { /* ignore */ }
    };
    osc.start(t);
    osc.stop(t + dur + 0.03);
  }

  _ding(t, freq, dur, gain) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(this.master);
    osc.onended = () => {
      try { osc.disconnect(); } catch { /* ignore */ }
      try { g.disconnect(); } catch { /* ignore */ }
    };
    osc.start(t);
    osc.stop(t + dur + 0.03);
  }

  // Следующая нота обычной клавиши: небольшой шаг по гамме вверх или вниз, у краёв отражается.
  _nextNote() {
    const steps = [-2, -1, -1, 0, 1, 1, 2];
    let i = this.noteIdx + steps[Math.floor(Math.random() * steps.length)];
    const max = SCALE.length - 1;
    if (i < 0) i = -i;
    if (i > max) i = 2 * max - i;
    this.noteIdx = Math.min(max, Math.max(0, i));
    return SCALE[this.noteIdx];
  }

  // обычная клавиша: удар литеры + глухой «стук» о валик. Высота стука из гаммы,
  // падение тона то же, что и раньше (примерно вдвое).
  _key_typewriter(t) {
    const j = 0.9 + Math.random() * 0.2;
    const note = this._nextNote();
    this._burst(t, 0.03, { freq: 2400 * j, q: 0.9, gain: 0.5 });
    this._burst(t, 0.012, { type: 'highpass', freq: 5000, gain: 0.22, attack: 0.0005 });
    this._tone(t, note, note * 0.47, 0.06, 0.32);
    this._burst(t + 0.035, 0.05, { type: 'lowpass', freq: 600, gain: 0.18 });
  }

  // пробел: ниже и глуше
  _space_typewriter(t) {
    const j = 0.92 + Math.random() * 0.16;
    this._burst(t, 0.07, { freq: 1100 * j, q: 0.7, gain: 0.45 });
    this._tone(t, 95 * j, 55, 0.1, 0.42);
    this._burst(t + 0.04, 0.06, { type: 'lowpass', freq: 400, gain: 0.25 });
  }

  // удаление: короткий сухой двойной «тик», отличается от обычной клавиши
  _backspace_typewriter(t) {
    const j = 0.94 + Math.random() * 0.12;
    this._burst(t, 0.02, { freq: 3600 * j, q: 1.2, gain: 0.42 });
    this._tone(t, 900 * j, 500, 0.03, 0.12, 'triangle');
    this._burst(t + 0.065, 0.016, { freq: 3000 * j, q: 1.2, gain: 0.22 });
  }

  // Enter: возврат каретки. Звучит иначе, чем буква: сначала сухая трещотка (шесть быстрых
  // щелчков ниже по тембру, чем у клавиши), затем тяжёлый глухой упор каретки с лёгким отскоком.
  // Без звона. Около 0.3 с.
  _enter_typewriter(t) {
    // Возврат каретки: «тррр» (быстрая трещотка, отличается от одиночного стука буквы)
    // и тяжёлый упор в конце. Упор лежит в слышимой на ноутбуке области, а не в самом басу.
    const j = 0.97 + Math.random() * 0.06;
    for (let i = 0; i < 6; i++) {
      this._burst(t + i * 0.022, 0.014, { freq: (1500 + i * 60) * j, q: 2.2, gain: 0.3, attack: 0.0004 });
    }
    const hit = t + 0.19;
    this._tone(hit, 150, 68, 0.16, 0.8);
    this._tone(hit, 300, 140, 0.05, 0.25);
    this._burst(hit, 0.12, { type: 'lowpass', freq: 520, gain: 0.7 });
    this._burst(hit, 0.02, { freq: 1000, q: 0.7, gain: 0.4 });
    this._tone(hit + 0.075, 120, 70, 0.06, 0.22);
    this._burst(hit + 0.075, 0.03, { type: 'lowpass', freq: 500, gain: 0.2 });
  }


  // ---------- вариант «Мягкие»: приглушённые подушечные удары, без резких высоких ----------

  _key_soft(t) {
    const note = this._nextNote();
    this._burst(t, 0.05, { type: 'lowpass', freq: 1300, gain: 0.22, attack: 0.004 });
    this._tone(t, note * 1.5, note * 1.1, 0.09, 0.22);
  }

  _space_soft(t) {
    this._burst(t, 0.08, { type: 'lowpass', freq: 600, gain: 0.26, attack: 0.004 });
    this._tone(t, 100, 62, 0.12, 0.3);
  }

  _backspace_soft(t) {
    this._burst(t, 0.035, { type: 'lowpass', freq: 1800, gain: 0.2, attack: 0.003 });
    this._tone(t, 320, 210, 0.05, 0.12);
  }

  _enter_soft(t) {
    this._burst(t, 0.11, { type: 'lowpass', freq: 900, gain: 0.3, attack: 0.01 });
    this._tone(t + 0.02, 150, 80, 0.14, 0.4);
    this._burst(t + 0.12, 0.06, { type: 'lowpass', freq: 450, gain: 0.2 });
  }

  // ---------- вариант «Механика»: сухой щелчок переключателя и глухой «тук» ----------

  _key_mech(t) {
    const j = 0.92 + Math.random() * 0.16;
    const note = this._nextNote();
    this._burst(t, 0.008, { freq: 4200 * j, q: 1.5, gain: 0.5, attack: 0.0003 });
    this._tone(t + 0.004, note * 1.8, note * 0.9, 0.05, 0.28, 'triangle');
    this._burst(t + 0.012, 0.03, { type: 'lowpass', freq: 900, gain: 0.22 });
  }

  _space_mech(t) {
    const j = 0.94 + Math.random() * 0.12;
    this._burst(t, 0.01, { freq: 2600 * j, q: 1.2, gain: 0.45, attack: 0.0004 });
    this._tone(t + 0.006, 150, 72, 0.09, 0.42);
    this._burst(t + 0.012, 0.05, { type: 'lowpass', freq: 650, gain: 0.3 });
    this._burst(t + 0.075, 0.01, { freq: 3000 * j, q: 1.2, gain: 0.15 });
  }

  _backspace_mech(t) {
    const j = 0.94 + Math.random() * 0.12;
    this._burst(t, 0.006, { freq: 5000 * j, q: 1.4, gain: 0.4, attack: 0.0003 });
    this._tone(t, 700 * j, 480, 0.025, 0.14, 'triangle');
  }

  _enter_mech(t) {
    this._burst(t, 0.01, { freq: 3800, q: 1.4, gain: 0.45, attack: 0.0003 });
    this._burst(t + 0.05, 0.01, { freq: 3300, q: 1.4, gain: 0.45, attack: 0.0003 });
    this._tone(t + 0.05, 130, 70, 0.1, 0.5);
    this._burst(t + 0.05, 0.07, { type: 'lowpass', freq: 700, gain: 0.35 });
  }

  // ---------- вариант «Перо»: шорох пера по бумаге ----------

  _key_pen(t) {
    const f = 3500 + Math.random() * 2500;
    this._burst(t, 0.06, { freq: f, q: 0.8, gain: 0.15, attack: 0.012 });
    this._burst(t + 0.01, 0.03, { type: 'highpass', freq: 6000, gain: 0.06, attack: 0.006 });
  }

  _space_pen(t) {
    this._burst(t, 0.1, { freq: 2600, q: 0.7, gain: 0.11, attack: 0.03 });
  }

  _backspace_pen(t) {
    this._burst(t, 0.035, { freq: 5600, q: 1.0, gain: 0.17, attack: 0.004 });
    this._burst(t + 0.045, 0.03, { freq: 5000, q: 1.0, gain: 0.12, attack: 0.004 });
  }

  _enter_pen(t) {
    const f = this._burst(t, 0.24, { freq: 5000, q: 0.8, gain: 0.14, attack: 0.05 });
    f.frequency.setValueAtTime(5000, t);
    f.frequency.exponentialRampToValueAtTime(1800, t + 0.24);
    this._tone(t + 0.22, 220, 130, 0.05, 0.16);
    this._burst(t + 0.22, 0.03, { type: 'lowpass', freq: 800, gain: 0.14 });
  }
}
