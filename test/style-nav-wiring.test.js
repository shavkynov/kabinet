'use strict';
// Регрессия F.3.1-B2: кнопки «‹ ›» панели «Стиль текста» лежат вне #viewAnalysis, и обработчик клика
// с блокировкой пустых категорий был привязан только к нему, поэтому переход не работал.
// Здесь проверяется проводка по исходникам: каждая кнопка data-an-nav должна быть внутри контейнера,
// на который повешен обработчик.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const src = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '28-analysis.js'), 'utf8');

// Для каждой кнопки data-an-nav — id всех объемлющих div.
function navAncestors() {
  const stack = [];
  const found = [];
  const re = /<div\b([^>]*)>|<\/div>|<button\b([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('</div')) { stack.pop(); continue; }
    if (m[0].startsWith('<div')) {
      const id = /\bid="([^"]+)"/.exec(m[1]);
      stack.push(id ? id[1] : null);
      continue;
    }
    const nav = /data-an-nav="([^"]+)"/.exec(m[2] || '');
    if (nav) found.push({ cat: nav[1], ancestors: stack.filter(Boolean) });
  }
  return found;
}

test('«‹ ›»: обработчик клика повешен на каждый контейнер с кнопками data-an-nav', () => {
  const wired = [...src.matchAll(/\$\('#(\w+)'\)\.addEventListener\('click', onNavClick\)/g)].map((m) => m[1]);
  const buttons = navAncestors();
  assert.ok(buttons.length >= 26, `кнопок «‹ ›» найдено ${buttons.length}`);
  for (const b of buttons) {
    assert.ok(b.ancestors.some((id) => wired.includes(id)), `кнопки «${b.cat}» лежат в [${b.ancestors}], обработчик есть только у [${wired}]`);
  }
  assert.ok(wired.includes('stylePanel'), 'панель «Стиль текста» обслуживается');
});

test('«‹ ›»: блокировка пустых категорий не ограничена #viewAnalysis', () => {
  assert.ok(!/querySelectorAll\('#viewAnalysis \[data-an-nav\]'\)/.test(src));
  assert.ok(/querySelectorAll\('\[data-an-nav\]'\)/.test(src));
});

test('Перетаскивание списков и доски: без нативного drag-n-drop, через pointer-события', () => {
  const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
  assert.equal(tauriConf.app.windows[0].dragDropEnabled, false);

  for (const rel of ['renderer/lists.js', 'renderer/app/09-board.js']) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!code.includes('dragstart'), `${rel} не должен использовать HTML5 dragstart`);
    assert.ok(!/\.draggable\s*=\s*true/.test(code), `${rel} не должен ставить draggable = true`);
    for (const ev of ['pointerdown', 'pointermove', 'pointerup']) {
      assert.ok(code.includes(ev), `${rel} должен обрабатывать ${ev}`);
    }
  }
});

test('Меню списков и split-панель синхронизируются при изменении порядка', () => {
  const listsApp = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '14-lists.js'), 'utf8');
  const trashApp = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '15-trash.js'), 'utf8');
  const notesApp = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '16-notes.js'), 'utf8');

  assert.match(listsApp, /reorderDoc[\s\S]*if\s*\(kind\s*===\s*'chapter'\)\s*fillP2Select\(\)/);
  assert.ok(listsApp.includes('moveDocBy'));
  assert.ok(listsApp.includes('reorderMenuEntries'));
  assert.ok(listsApp.includes('...reorderMenuEntries(\'chapter\''));
  assert.ok(trashApp.includes('...reorderMenuEntries(kind'));
  assert.match(notesApp, /trashListCtl\s*=\s*createList\(\{[\s\S]*?reorderable:\s*false/);
});

test('Мой словарь склоняется в spellskip и применяется к обоим редакторам', () => {
  const skip = fs.readFileSync(path.join(ROOT, 'renderer', 'spellskip.js'), 'utf8');
  const links = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '12-links.js'), 'utf8');
  assert.match(skip, /import\s*\{\s*expandWords\s*\}\s*from\s*'\.\.\/src\/dict\.js'/);
  assert.ok(skip.includes('expandWords(words || [])'));
  assert.match(links, /for\s*\(const\s+\w+\s+of\s+\[editor,\s*editor2\]\)/);
});

test('Нижняя полоса #statusDock и оформление панелей', () => {
  const dock = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '38-dock.js'), 'utf8');
  const screens = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '02-screens.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'style.css'), 'utf8');
  const checkJs = fs.readFileSync(path.join(ROOT, 'renderer', 'textcheck.js'), 'utf8');

  assert.match(dock, /dock\.classList\.toggle\('empty'/);
  assert.match(dock, /dock\.hidden\s*=\s*!project;/);
  assert.ok(screens.includes('refreshSaveState()'));
  assert.match(css, /body\.typing\s+#statusDock:not\(\.has-err\)\s*>\s*\*/);
  assert.match(css, /\.ctx-icons\s*\{[^}]*max-height:\s*\d+px[^}]*overflow-y:\s*auto/);
  assert.ok(checkJs.includes('#checkKindsBox'));
  assert.ok(checkJs.includes('#checkLtHint'));
});

test('Android: mobileBack закрывает .ctx-menu, а свайп не перехватывается поверх .ctx-menu', () => {
  const mob = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '35-mobile.js'), 'utf8');
  assert.match(mob, /mobileBack[\s\S]*document\.querySelector\('\.ctx-menu'\)[\s\S]*closeMenu\(\)/);
  assert.match(mob, /closest\([^)]*\.ctx-menu[^)]*\)/);
  assert.doesNotMatch(mob, /closest\([^)]*#menu[^)]*\)/);
});

test('Кнопка сохранения #btnSave на нижней панели, горячая клавиша ⌘S/Ctrl+S и проводка состояния', () => {
  const toolbarSection = html.slice(html.indexOf('id="toolbar"'), html.indexOf('id="status"'));
  const chromeSection = html.slice(html.indexOf('id="chromeRight"'), html.indexOf('id="settings"'));
  assert.match(toolbarSection, /id="btnSave"[^>]*data-act="save"/);
  assert.ok(!chromeSection.includes('id="btnSave"'), '#btnSave не должен перегружать #chromeRight');

  const saveApp = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '13-save.js'), 'utf8');
  const barApp = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '19-toolbar.js'), 'utf8');
  const dockApp = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '38-dock.js'), 'utf8');
  assert.match(saveApp, /async function saveNow\(/);
  assert.match(saveApp, /e\.code === 'KeyS'/);
  assert.match(barApp, /case 'save': saveNow\(\); break;/);
  assert.match(dockApp, /#btnSave[\s\S]*saveBtn\.classList\.toggle\('dirty'/);
});

test('TypeSounds и Ambient восстанавливаются после простоя и зависания часов', async () => {
  const { TypeSounds } = await import('../renderer/sounds.js');
  const { Ambient } = await import('../renderer/ambient.js');

  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    performance: globalThis.performance,
    CustomEvent: globalThis.CustomEvent,
    now: Date.now,
  };
  let perfNow = 0;
  let clockNow = 1000;
  let nextState = 'suspended';
  let nextCt = 0;
  const contexts = [];
  const docHandlers = {};
  const winHandlers = {};

  class FakeAudioContext {
    constructor() {
      this.sampleRate = 8000;
      this.state = nextState;
      this.currentTime = nextCt;
      this.destination = {};
      this.closed = false;
      this.resumes = 0;
      this.started = 0;
      this.listeners = new Map();
      contexts.push(this);
    }
    createGain() {
      return {
        context: this,
        gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} },
        connect() {}, disconnect() {},
      };
    }
    createBuffer(_ch, len) { return { getChannelData: () => new Float32Array(len) }; }
    createBufferSource() {
      const ctx = this;
      return { buffer: null, loop: false, playbackRate: { value: 1 }, connect() {}, start() { ctx.started += 1; }, stop() {} };
    }
    createBiquadFilter() { return { type: '', frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, Q: { value: 1 }, gain: { value: 0 }, connect() {} }; }
    createOscillator() {
      const ctx = this;
      return { type: '', frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, start() { ctx.started += 1; }, stop() {} };
    }
    resume() { this.resumes += 1; return Promise.resolve(); }
    close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
    addEventListener(ev, fn) { this.listeners.set(ev, fn); }
  }

  let snd = null;
  let amb = null;
  try {
    Date.now = () => clockNow;
    globalThis.performance = { now: () => perfNow };
    globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } };
    globalThis.document = {
      hidden: false,
      addEventListener(ev, fn) { (docHandlers[ev] ||= []).push(fn); },
    };
    globalThis.window = {
      AudioContext: FakeAudioContext,
      addEventListener(ev, fn) { (winHandlers[ev] ||= []).push(fn); },
      dispatchEvent() {},
    };

    snd = new TypeSounds();
    amb = new Ambient(snd);
    let resets = 0;
    snd.onReset(() => { amb.reset(); resets += 1; });

    // 1. Быстрая серия нажатий, пока AudioContext просыпается (suspended <= 1500 мс), не пересоздаёт контекст
    for (const t of [100, 160, 220, 280, 340, 400]) {
      perfNow = t;
      snd.play('key');
    }
    assert.equal(contexts.length, 1);
    assert.equal(contexts[0].resumes, 2); // троттлинг 250 мс: на t=100 и t=400

    // Перешёл в running и часы идут
    contexts[0].state = 'running';
    contexts[0].currentTime = 0.5;
    perfNow = 500;
    snd.play('key');
    assert.equal(contexts.length, 1);

    // 2. Если часы остановились (currentTime замер) даже при непрерывном быстром наборе каждые 100 мс — пересоздаём
    for (let t = 600; t <= 1900; t += 100) {
      perfNow = t;
      snd.play('key');
    }
    assert.equal(contexts.length, 2, 'застывшие часы должны пересоздавать контекст даже при частом наборе');
    assert.equal(contexts[0].closed, true);

    // 3. Обычный blur/focus или сворачивание, пока часы currentTime идут (эмбиент играет), не сбрасывают контекст
    contexts[1].state = 'running';
    contexts[1].currentTime = 1;
    amb.play('rain');
    assert.equal(amb.bus.context, contexts[1]);

    globalThis.document.hidden = true;
    clockNow = 2000;
    docHandlers.visibilitychange.forEach((fn) => fn());
    globalThis.document.hidden = false;
    clockNow = 15000;
    contexts[1].currentTime = 14; // часы шли всё это время
    docHandlers.visibilitychange.forEach((fn) => fn());
    assert.equal(contexts[1].closed, false, 'живой контекст с тикающими часами не должен сбрасываться');
    assert.equal(amb.bus.context, contexts[1]);

    // 4. Эмбиент переподключается к новому контексту после долгого сворачивания с замершими часами (>10 с)
    globalThis.document.hidden = true;
    clockNow = 16000;
    docHandlers.visibilitychange.forEach((fn) => fn());
    globalThis.document.hidden = false;
    clockNow = 30000; // прошло 14 с, но currentTime остался 14
    docHandlers.visibilitychange.forEach((fn) => fn());
    assert.equal(contexts[1].closed, true);
    assert.equal(amb.bus, null);
    assert.ok(resets >= 2);

    amb.play('rain');
    assert.equal(contexts.length, 3);
    assert.equal(amb.bus.context, contexts[2]);

    // 5. Короткое сворачивание (~1 с, >500 мс) или blur с замершими часами тоже пересоздаёт контекст
    contexts[2].state = 'running';
    contexts[2].currentTime = 5;
    winHandlers.blur.forEach((fn) => fn());
    clockNow = 30800; // пауза 800 мс (было +800 мс от 30000), currentTime остался 5
    winHandlers.focus.forEach((fn) => fn());
    assert.equal(contexts[2].closed, true);

    // 6. Первый звук на просыпающемся контексте доигрывается после разрешения resume()
    let resolveResume = null;
    FakeAudioContext.prototype.resume = function resumeDeferred() {
      this.resumes += 1;
      return new Promise((res) => { resolveResume = () => { this.state = 'running'; res(); }; });
    };
    perfNow = 5000;
    snd.play('key');
    assert.equal(contexts.length, 4);
    assert.equal(contexts[3].started, 0);
    resolveResume();
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(contexts[3].started > 0, 'первый удар клавиши должен прозвучать сразу после resume()');
  } finally {
    if (amb) amb.reset();
    if (snd) snd._drop();
    Date.now = prev.now;
    if (prev.window === undefined) delete globalThis.window; else globalThis.window = prev.window;
    if (prev.document === undefined) delete globalThis.document; else globalThis.document = prev.document;
    if (prev.performance === undefined) delete globalThis.performance; else globalThis.performance = prev.performance;
    if (prev.CustomEvent === undefined) delete globalThis.CustomEvent; else globalThis.CustomEvent = prev.CustomEvent;
  }
});

test('TypeSounds сбрасывает зомби-контекст CoreAudio после скрытия/простоя и декодирует через OfflineAudioContext', async () => {
  const { TypeSounds } = await import('../renderer/sounds.js');
  const { Ambient } = await import('../renderer/ambient.js');

  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    performance: globalThis.performance,
    CustomEvent: globalThis.CustomEvent,
    now: Date.now,
  };
  let perfNow = 100;
  let clockNow = 1000;
  const contexts = [];
  const offlineDecodes = [];
  const docHandlers = {};
  const winHandlers = {};

  class FakeAudioContext {
    constructor() {
      this.sampleRate = 8000;
      this.state = 'running';
      this.currentTime = 0;
      this.outputCt = 0;
      this.destination = {};
      this.closed = false;
      this.resumes = 0;
      this.suspends = 0;
      this.started = 0;
      this.disconnected = 0;
      this.nodes = [];
      this.listeners = new Map();
      contexts.push(this);
    }
    getOutputTimestamp() { return { contextTime: this.outputCt, performanceTime: 0 }; }
    createGain() {
      const ctx = this;
      return {
        context: this,
        gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} },
        connect() {}, disconnect() { ctx.disconnected += 1; },
      };
    }
    createBuffer(_ch, len) { return { getChannelData: () => new Float32Array(len) }; }
    createBufferSource() {
      const ctx = this;
      const node = { buffer: null, loop: false, playbackRate: { value: 1 }, connect() {}, disconnect() { ctx.disconnected += 1; }, start() { ctx.started += 1; }, stop() {}, onended: null };
      ctx.nodes.push(node);
      return node;
    }
    createBiquadFilter() {
      const ctx = this;
      return { type: '', frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, Q: { value: 1 }, gain: { value: 0 }, connect() {}, disconnect() { ctx.disconnected += 1; } };
    }
    createOscillator() {
      const ctx = this;
      const node = { type: '', frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() { ctx.disconnected += 1; }, start() { ctx.started += 1; }, stop() {}, onended: null };
      ctx.nodes.push(node);
      return node;
    }
    suspend() { this.suspends += 1; this.state = 'suspended'; return Promise.resolve(); }
    resume() { this.resumes += 1; this.state = 'running'; return Promise.resolve(); }
    close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
    addEventListener(ev, fn) { this.listeners.set(ev, fn); }
  }

  class FakeOfflineAudioContext {
    constructor(ch, len, rate) { offlineDecodes.push({ ch, len, rate }); }
    decodeAudioData(buf) { return Promise.resolve({ byteLength: buf.byteLength, offline: true }); }
  }

  let snd = null;
  let amb = null;
  try {
    Date.now = () => clockNow;
    globalThis.performance = { now: () => perfNow };
    globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } };
    globalThis.document = {
      hidden: false,
      addEventListener(ev, fn) { (docHandlers[ev] ||= []).push(fn); },
    };
    globalThis.window = {
      AudioContext: FakeAudioContext,
      OfflineAudioContext: FakeOfflineAudioContext,
      addEventListener(ev, fn) { (winHandlers[ev] ||= []).push(fn); },
      dispatchEvent() {},
    };

    snd = new TypeSounds();
    amb = new Ambient(snd);
    snd.onReset(() => amb.reset());

    // 5. decode() использует OfflineAudioContext на старте и не создаёт игровой snd.ctx
    const decoded = await snd.decode(new Uint8Array([1, 2, 3, 4]));
    assert.equal(decoded.offline, true);
    assert.equal(offlineDecodes.length, 1);
    assert.equal(snd.ctx, null);
    assert.equal(contexts.length, 0);

    // 1. Без эмбиента скрытие окна (visibilitychange) сбрасывает контекст даже за 200 мс и с тикающим currentTime
    snd.play('key');
    assert.equal(contexts.length, 1);
    globalThis.document.hidden = true;
    clockNow = 2000;
    docHandlers.visibilitychange.forEach((fn) => fn());
    globalThis.document.hidden = false;
    clockNow = 2200;
    contexts[0].currentTime = 0.2;
    docHandlers.visibilitychange.forEach((fn) => fn());
    assert.equal(contexts[0].closed, true);
    assert.equal(snd.ctx, null);

    // 2. Без эмбиента простой blur -> focus >= 1500 мс сбрасывает контекст даже с тикающим currentTime
    perfNow = 300;
    snd.play('key');
    assert.equal(contexts.length, 2);
    winHandlers.blur.forEach((fn) => fn());
    clockNow = 4000;
    contexts[1].currentTime = 1.8;
    winHandlers.focus.forEach((fn) => fn());
    assert.equal(contexts[1].closed, true);
    assert.equal(snd.ctx, null);

    // 3. При играющем эмбиенте скрытие -> возврат с тикающими часами делает suspend -> resume без закрытия
    perfNow = 500;
    amb.play('rain');
    assert.equal(contexts.length, 3);
    globalThis.document.hidden = true;
    clockNow = 5000;
    docHandlers.visibilitychange.forEach((fn) => fn());
    globalThis.document.hidden = false;
    clockNow = 8000;
    contexts[2].currentTime = 3.0;
    docHandlers.visibilitychange.forEach((fn) => fn());
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(contexts[2].closed, false);
    assert.equal(contexts[2].suspends, 1);
    assert.equal(contexts[2].resumes, 1);
    assert.equal(amb.bus.context, contexts[2]);

    // 6. kabinet:window-focus (минимизация -> фокус) сбрасывает простой без эмбиента
    amb.stop();
    winHandlers['kabinet:window-focus'].forEach((fn) => fn({ detail: { focused: false, minimized: true } }));
    clockNow = 8200;
    winHandlers['kabinet:window-focus'].forEach((fn) => fn({ detail: { focused: true, minimized: false } }));
    assert.equal(contexts[2].closed, true);
    assert.equal(snd.ctx, null);

    // 4. Не-жестовый getContext() не троттлит последующий жестовый play() в пределах 250 мс
    let manualResolve = null;
    class SuspendedAudioContext extends FakeAudioContext {
      constructor() { super(); this.state = 'suspended'; }
      resume() {
        this.resumes += 1;
        return new Promise((res) => { manualResolve = () => { this.state = 'running'; res(); }; });
      }
    }
    globalThis.window.AudioContext = SuspendedAudioContext;
    perfNow = 1000;
    snd.getContext();
    assert.equal(contexts.length, 4);
    assert.equal(contexts[3].resumes, 1);
    perfNow = 1050; // спустя 50 мс (< 250 мс) — реальное нажатие клавиши
    snd.play('key');
    assert.equal(contexts[3].resumes, 2, 'жест пользователя должен сразу вызывать resume() после не-жестовой попытки');
    // Поздний window-focus без предшествующего away не должен сбрасывать свежий suspended контекст
    winHandlers['kabinet:window-focus'].forEach((fn) => fn({ detail: { focused: true, minimized: false } }));
    assert.equal(contexts[3].closed, false, 'поздний focus без away не должен закрывать новый контекст');
    assert.equal(snd.ctx, contexts[3]);
    manualResolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(contexts[3].started > 0);

    // 7. Простой >= 45 000 мс в открытом активном окне без эмбиента сбрасывает контекст
    globalThis.window.AudioContext = FakeAudioContext;
    snd._drop();
    perfNow = 2000;
    clockNow = 10000;
    snd.play('key');
    const cIdle = contexts.at(-1);
    cIdle.currentTime = 1.0;
    cIdle.outputCt = 1.0;
    perfNow = 2100;
    clockNow = 10100;
    snd.play('key');
    assert.equal(cIdle.closed, false);

    perfNow = 50000;
    clockNow = 58000;
    cIdle.currentTime = 49.0;
    cIdle.outputCt = 49.0;
    snd.play('key');
    assert.equal(cIdle.closed, true, 'простой >= 45 с без эмбиента должен сбрасывать активный контекст');
    const cOut = contexts.at(-1);
    assert.notEqual(cOut, cIdle);

    // 8. Падение getOutputTimestamp().contextTime с > 0 до 0 сбрасывает контекст как зависший
    cOut.currentTime = 0.5;
    cOut.outputCt = 1.5;
    perfNow = 50100;
    clockNow = 58100;
    snd.play('key');
    perfNow = 50800;
    clockNow = 58800;
    cOut.currentTime = 1.2;
    cOut.outputCt = 0;
    snd.play('key');
    assert.equal(cOut.closed, true, 'обнуление getOutputTimestamp после > 0 должно сбрасывать контекст');
    const cAir = contexts.at(-1);
    assert.notEqual(cAir, cOut);

    // 9. Короткий blur -> focus (300 мс, переключение AirPods / Пункта управления) сбрасывает холостой контекст
    winHandlers.blur.forEach((fn) => fn());
    clockNow = 59100;
    cAir.currentTime = 0.3;
    winHandlers.focus.forEach((fn) => fn());
    assert.equal(cAir.closed, true, 'короткое переключение фокуса >= 250 мс без эмбиента должно сбрасывать контекст');

    // 10. Кнопка «Проверить звук» (test) работает даже при выключенных клавишах, а узлы вызывают disconnect() по onended
    const realSetTimeout = globalThis.setTimeout;
    const timers = [];
    globalThis.setTimeout = (fn) => { timers.push(fn); return timers.length; };
    try {
      snd.setEnabled(false);
      snd.setVolume(0.5);
      perfNow = 60000;
      snd.test();
      assert.ok(timers.length > 0);
      timers[0]();
      const cTest = contexts.at(-1);
      assert.ok(cTest.started > 0, 'test() должен звучать даже при выключенных звуках клавиш');
      for (const n of cTest.nodes) if (typeof n.onended === 'function') n.onended();
      assert.ok(cTest.disconnected > 0, 'отработавшие узлы должны освобождаться через disconnect()');
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  } finally {
    if (amb) amb.reset();
    if (snd) snd._drop();
    Date.now = prev.now;
    if (prev.window === undefined) delete globalThis.window; else globalThis.window = prev.window;
    if (prev.document === undefined) delete globalThis.document; else globalThis.document = prev.document;
    if (prev.performance === undefined) delete globalThis.performance; else globalThis.performance = prev.performance;
    if (prev.CustomEvent === undefined) delete globalThis.CustomEvent; else globalThis.CustomEvent = prev.CustomEvent;
  }
});

test('Глобальный Escape в 25-sound.js не отсекается e.defaultPrevented (ProseMirror)', () => {
  const soundSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '25-sound.js'), 'utf8');
  const m = /document\.addEventListener\('keydown',\s*\(e\)\s*=>\s*\{[\s\S]*?toggleFocusMode\(false\);\s*\}\s*\}\);/.exec(soundSrc);
  assert.ok(m, 'обработчик Escape в 25-sound.js должен существовать');
  const block = m[0].replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(block, /e\.defaultPrevented/, 'ProseMirror всегда ставит defaultPrevented на Escape');
  assert.match(block, /dialog\[open\]/);
  assert.match(block, /e\.isComposing/);
  assert.match(block, /isChallengeActive\(\)/);
  assert.match(block, /#streakPop/);
  assert.match(block, /#cmtPop/);
  assert.match(block, /focus-mode/);
});

test('Десктопный #toolbar .bar-info не схлопывает #barStreak до 0px', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'style.css'), 'utf8');
  assert.match(
    css,
    /body:not\(\.mob\) #toolbar \.bar-info\s*\{[^}]*justify-self:\s*stretch[^}]*container-type:\s*normal/,
  );
  assert.match(css, /#toolbar #barStreak\s*\{/);
  assert.match(css, /#toolbar #barStreak\.met\s*\{/);
});

test('Вторая панель (editor2) подключает SpellSkip, TypeAnim, HiddenMarks и Typography', () => {
  const pane2 = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '05-pane2.js'), 'utf8');
  const look = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '21-look.js'), 'utf8');
  assert.match(pane2, /SpellSkip/);
  assert.match(pane2, /TypeAnim\.configure/);
  assert.match(pane2, /HiddenMarks\.configure/);
  assert.match(pane2, /Typography\.configure/);
  assert.match(look, /for\s*\(const\s+ed\s+of\s+\[editor,\s*editor2\]\)\s*if\s*\(ed\)\s*refreshMarks\(ed\)/);
});

test('Иконки заметок, закреплённая панель добавления иконки и заглушка пропавшей картинки', () => {
  const trash = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '15-trash.js'), 'utf8');
  const menu = fs.readFileSync(path.join(ROOT, 'renderer', 'menu.js'), 'utf8');
  const icons = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '11-icons.js'), 'utf8');
  const cards = fs.readFileSync(path.join(ROOT, 'renderer', 'cards.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
  assert.doesNotMatch(trash, /if\s*\(kind\s*!==\s*'note'\)/);
  assert.match(menu, /ctx-icon-foot/);
  assert.match(menu, /onAddFile/);
  assert.match(icons, /parseIconBatch/);
  assert.match(html, /id="cardPhotoMissing"/);
  assert.match(cards, /cardPhotoMissing/);
});

test('renderer/app: последовательная нумерация 00..40, финал 99-boot.js и запуск init() после всех констант', () => {
  const parts = fs.readdirSync(path.join(ROOT, 'renderer', 'app'))
    .filter((f) => f.endsWith('.js'))
    .sort();
  for (const f of parts) assert.match(f, /^\d\d-.+\.js$/, `ожидался префикс NN- у ${f}`);
  const prefixes = parts.map((f) => f.slice(0, 2));
  assert.equal(new Set(prefixes).size, prefixes.length, `дублирующиеся префиксы в renderer/app: ${prefixes.join(', ')}`);
  assert.equal(parts.at(-1), '99-boot.js');
  const bodyPrefixes = prefixes.slice(0, -1).map(Number);
  assert.deepEqual(bodyPrefixes, Array.from({ length: 41 }, (_, i) => i), 'ожидались последовательные префиксы 00..40');

  const { buildApp } = require('../scripts/concat');
  const appGenPath = buildApp();
  const bundled = fs.readFileSync(appGenPath, 'utf8');
  const initIdx = bundled.lastIndexOf('\ninit();\n');
  assert.ok(initIdx > 0, 'финальный вызов init() должен присутствовать в renderer/app.gen.js');
  for (const decl of [
    'const SEC_KEY =',
    'const STREAK_STORAGE_KEY =',
    'const ICON_IMG_RE =',
    'const KEY_KINDS =',
    'const SHADOW_CATEGORIES =',
  ]) {
    const pos = bundled.indexOf(decl);
    assert.ok(pos > 0 && pos < initIdx, `объявление «${decl}» должно выполняться до init()`);
  }
});
