'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Schema } = require('@tiptap/pm/model');
const { EditorState } = require('@tiptap/pm/state');
const { wordRangeAtOffset, wordBoundsInDoc } = require('../src/word-select.js');

const ROOT = path.join(__dirname, '..');

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    text: { group: 'inline' },
  },
});

function makeDoc(paragraphs) {
  return schema.node('doc', null, paragraphs.map((p) => (p ? schema.node('paragraph', null, schema.text(p)) : schema.node('paragraph'))));
}

test('wordRangeAtOffset и wordBoundsInDoc точно находят слово в абзаце без захвата текста ниже', () => {
  const line = 'Слово «подкрашенное», второе №1 и don’t.';
  // Внутри первого слова
  assert.deepEqual(wordRangeAtOffset(line, 2, 'ru'), { start: 0, end: 5, word: 'Слово' });
  // На правом краю слова перед «,»
  const idxWord = line.indexOf('подкрашенное');
  assert.deepEqual(wordRangeAtOffset(line, idxWord, 'ru'), { start: idxWord, end: idxWord + 12, word: 'подкрашенное' });
  assert.deepEqual(wordRangeAtOffset(line, idxWord + 12, 'ru'), { start: idxWord, end: idxWord + 12, word: 'подкрашенное' });
  // Апостроф в английском слове
  const idxEn = line.indexOf('don’t');
  assert.deepEqual(wordRangeAtOffset(line, idxEn + 3, 'en'), { start: idxEn, end: idxEn + 5, word: 'don’t' });
  // Пробел или знак препинания не дают выделения
  assert.equal(wordRangeAtOffset(line, 6, 'ru'), null);

  // Документ из трёх абзацев: выбор слова в 1-м абзаце никогда не уходит ко 2-му и 3-му абзацам
  const doc = makeDoc([
    'Быть спокойным, когда сестра уходит.',
    'Второй абзац ниже.',
    'Третий абзац в конце.',
  ]);
  const targetStart = 1 + 'Быть спокойным, '.length; // начало слова «когда»
  const bounds = wordBoundsInDoc(doc, targetStart + 2, 'ru');
  assert.ok(bounds);
  assert.equal(bounds.word, 'когда');
  assert.equal(doc.textBetween(bounds.from, bounds.to, '\n'), 'когда');
  assert.ok(bounds.to < doc.child(0).nodeSize);
});

test('handleWordDoubleClick выделяет одно слово поверх декораций и поддерживает протяжку по словам', async () => {
  const { handleWordDoubleClick } = await import('../renderer/editor-extras.js');
  const prevWin = globalThis.window;
  const winListeners = {};
  globalThis.window = {
    addEventListener(ev, fn) { (winListeners[ev] ||= []).push(fn); },
    removeEventListener(ev, fn) {
      if (winListeners[ev]) winListeners[ev] = winListeners[ev].filter((x) => x !== fn);
    },
  };
  try {
    const doc = makeDoc([
      'Быть спокойным, когда сестра уходит.',
      'Второй абзац текста.',
    ]);
    let state = EditorState.create({ doc });
    const inlineSpan = { className: 'an an-adv' };
    const wordFrom = 1 + 'Быть спокойным, '.length;
    const nextWordFrom = 1 + 'Быть спокойным, когда '.length;
    let coordsMode = 'word1';
    const view = {
      isDestroyed: false,
      dom: { contains: (el) => el === inlineSpan },
      get state() { return state; },
      dispatch(tr) { state = state.apply(tr); },
      posAtCoords() {
        return coordsMode === 'word1' ? { pos: wordFrom + 2, inside: 0 }
          : coordsMode === 'word2' ? { pos: nextWordFrom + 3, inside: 0 }
            : { pos: 1 + 'Быть '.length, inside: 0 }; // после слова «Быть» (на конце слова) -> пробел дальше: проверяем слово до/после
      },
      hasFocus() { return true; },
      focus() {},
    };

    const ok = handleWordDoubleClick(view, wordFrom + 2, { button: 0, clientX: 100, clientY: 100, target: inlineSpan }, 'ru');
    assert.equal(ok, true);
    assert.equal(doc.textBetween(state.selection.from, state.selection.to, '\n'), 'когда');

    // Двойной клик с протяжкой вправо выделяет второе слово целиком, но не уходит к концу документа
    coordsMode = 'word2';
    assert.ok(winListeners.mousemove && winListeners.mousemove.length === 1);
    winListeners.mousemove[0]({ clientX: 140, clientY: 100, buttons: 1, preventDefault() {} });
    assert.equal(doc.textBetween(state.selection.from, state.selection.to, '\n'), 'когда сестра');
    winListeners.mouseup[0]({});
    assert.equal(winListeners.mousemove.length, 0);

    // fallback к переданному pos для слова и отказ в пустом пробеле
    const word1EdgePos = 1 + 'Быть'.length;
    view.posAtCoords = () => null;
    assert.equal(handleWordDoubleClick(view, word1EdgePos, { button: 0, clientX: 50, clientY: 100, target: null }, 'ru'), true);
    assert.equal(doc.textBetween(state.selection.from, state.selection.to, '\n'), 'Быть');
    assert.equal(handleWordDoubleClick(view, 1 + 'Быть спокойным,'.length, { button: 0, clientX: 50, clientY: 100, target: null }, 'ru'), false);
  } finally {
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
  }
});

test('Подсветки не используют -webkit-box-decoration-break: clone, .cmt игнорирует dblclick, Корзина и #themePanel без дублей', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'style.css'), 'utf8');
  assert.doesNotMatch(css, /-webkit-box-decoration-break:\s*clone/);

  const cmt = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '34-comments.js'), 'utf8');
  assert.match(cmt, /e\.target\.closest\s*&&\s*e\.target\.closest\('\.cmt'\)[\s\S]*e\.detail\s*>=\s*2|if\s*\(e\.detail\s*>=\s*2\)\s*return;/);

  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\bid="btnRestore"/);
  assert.match(html, /data-sec="trash"[\s\S]*?<div class="sec-head"[\s\S]*?id="btnEmptyTrash"[\s\S]*?<\/div>\s*<div class="sec-body">/);
  assert.equal([...html.matchAll(/\bid="themePanel"/g)].length, 1, '#themePanel должен встречаться в разметке один раз');

  const notes = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '16-notes.js'), 'utf8');
  assert.doesNotMatch(notes, /#btnRestore/);

  const trash = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '15-trash.js'), 'utf8');
  assert.match(trash, /label:\s*'Восстановить'/);
  assert.match(trash, /label:\s*'Выбрать'/);
  assert.match(trash, /label:\s*'Удалить'/);
});

test('TypeSounds: разморозка при kabinet:window-focus с document.hidden=true, атомарная замена, 400 мс wake и post-play watchdog', async () => {
  const { TypeSounds } = await import('../renderer/sounds.js');
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    performance: globalThis.performance,
    CustomEvent: globalThis.CustomEvent,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    now: Date.now,
  };

  let perfNow = 100;
  let clockNow = 1000;
  let openCount = 0;
  let minOpenAfterCreate = Infinity;
  const contexts = [];
  const winHandlers = {};
  const timers = [];
  let timerSeq = 1;

  class FakeAudioContext {
    constructor(state = 'running') {
      this.sampleRate = 8000;
      this.state = state;
      this.currentTime = 0;
      this.destination = {};
      this.closed = false;
      this.started = 0;
      this.listeners = new Map();
      openCount += 1;
      contexts.push(this);
    }
    createGain() { return { context: this, gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} }, connect() {}, disconnect() {} }; }
    createBuffer(_ch, len) { return { getChannelData: () => new Float32Array(len) }; }
    createBufferSource() { const ctx = this; return { buffer: null, playbackRate: { value: 1 }, connect() {}, disconnect() {}, start() { ctx.started += 1; }, stop() {}, onended: null }; }
    createBiquadFilter() { return { type: '', frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, Q: { value: 1 }, gain: { value: 0 }, connect() {}, disconnect() {} }; }
    createOscillator() { const ctx = this; return { type: '', frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {}, start() { ctx.started += 1; }, stop() {}, onended: null }; }
    resume() { return Promise.resolve(); }
    close() {
      this.closed = true;
      this.state = 'closed';
      openCount -= 1;
      minOpenAfterCreate = Math.min(minOpenAfterCreate, openCount);
      return Promise.resolve();
    }
    addEventListener(ev, fn) { this.listeners.set(ev, fn); }
  }

  let snd = null;
  try {
    Date.now = () => clockNow;
    globalThis.performance = { now: () => perfNow };
    globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } };
    globalThis.setTimeout = (fn, ms) => { const id = timerSeq++; timers.push({ id, fn, ms, cleared: false }); return id; };
    globalThis.clearTimeout = (id) => { const it = timers.find((t) => t.id === id); if (it) it.cleared = true; };
    globalThis.document = { hidden: false, addEventListener() {} };
    globalThis.window = {
      AudioContext: FakeAudioContext,
      addEventListener(ev, fn) { (winHandlers[ev] ||= []).push(fn); },
      dispatchEvent() {},
    };

    snd = new TypeSounds();

    // 1. Атомарная замена при idle >= 45 с создаёт новый контекст ДО закрытия старого (openCount не падает до 0)
    snd.play('key');
    const c1 = contexts[0];
    c1.currentTime = 1;
    perfNow = 50000;
    clockNow = 50000;
    minOpenAfterCreate = Infinity;
    snd.play('key');
    assert.equal(c1.closed, true);
    assert.equal(contexts.length, 2);
    assert.ok(minOpenAfterCreate >= 1, `openCount не должен опускаться до 0 при замене (было ${minOpenAfterCreate})`);

    // 2. Сворачивание -> разворачивание: kabinet:window-focus(focused:true) срабатывает даже пока document.hidden ещё true
    globalThis.document.hidden = true;
    winHandlers['kabinet:window-focus'].forEach((fn) => fn({ detail: { focused: false, minimized: true } }));
    clockNow += 1000;
    winHandlers['kabinet:window-focus'].forEach((fn) => fn({ detail: { focused: true, minimized: false } }));
    assert.equal(contexts[1].closed, true, 'фокус после сворачивания должен сбрасывать старый контекст даже пока document.hidden=true');
    assert.equal(snd.ctx, null);

    // 3. Незамеченный сон дисплея (away=null, но tick старше 1500 мс) сбрасывается при focus/warmUp
    globalThis.document.hidden = false;
    perfNow = 51000;
    clockNow = 60000;
    snd.play('key');
    const c3 = contexts[2];
    c3.currentTime = 0.5;
    perfNow = 51200;
    clockNow = 60200;
    snd.play('key'); // установился tick
    clockNow = 65000; // простой без blur
    winHandlers.focus.forEach((fn) => fn());
    assert.equal(c3.closed, true, 'после простоя > 1.5 с focus без blur должен сбрасывать старый контекст');

    // 4. Задержка пробуждения CoreAudio 400 мс (< 600 мс): первый удар всё равно звучит
    let resolveSlow = null;
    class SlowSuspendedContext extends FakeAudioContext {
      constructor() { super('suspended'); }
      resume() {
        return new Promise((res) => {
          resolveSlow = () => { this.state = 'running'; res(); };
        });
      }
    }
    globalThis.window.AudioContext = SlowSuspendedContext;
    perfNow = 70000;
    snd.play('key');
    const c4 = contexts[3];
    assert.equal(c4.started, 0);
    perfNow = 70400; // 400 мс ожидания железа (< 600 мс)
    resolveSlow();
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(c4.started > 0, 'первый удар при задержке 400 мс должен доиграться');

    // 5. Post-play watchdog (180 мс): если после _emit часы currentTime не сдвинулись, контекст сбрасывается
    c4.currentTime = 0; // не продвинулся
    perfNow = 70500;
    timers.length = 0;
    snd.play('key');
    const wd = timers.find((t) => !t.cleared && t.ms === 180);
    assert.ok(wd, 'должен планироваться watchdog 180 мс после проигрывания');
    wd.fn();
    assert.equal(c4.closed, true, 'watchdog должен закрывать зависший контекст при неподвижном currentTime');
    assert.equal(snd.ctx, null);
  } finally {
    if (snd) snd._drop();
    Date.now = prev.now;
    globalThis.setTimeout = prev.setTimeout;
    globalThis.clearTimeout = prev.clearTimeout;
    if (prev.window === undefined) delete globalThis.window; else globalThis.window = prev.window;
    if (prev.document === undefined) delete globalThis.document; else globalThis.document = prev.document;
    if (prev.performance === undefined) delete globalThis.performance; else globalThis.performance = prev.performance;
    if (prev.CustomEvent === undefined) delete globalThis.CustomEvent; else globalThis.CustomEvent = prev.CustomEvent;
  }
});
