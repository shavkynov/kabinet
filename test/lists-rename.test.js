'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function installMiniDom() {
  const doc = { activeElement: null };
  class MiniClassList {
    constructor(el) { this.el = el; this.set = new Set(); }
    add(...cls) { for (const c of cls) if (c) this.set.add(c); }
    remove(...cls) { for (const c of cls) this.set.delete(c); }
    toggle(c, force) {
      if (force === undefined) { if (this.set.has(c)) { this.set.delete(c); return false; } this.set.add(c); return true; }
      if (force) this.set.add(c); else this.set.delete(c);
      return !!force;
    }
    contains(c) { return this.set.has(c); }
  }
  class MiniNode {
    constructor(tag = '') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.attrs = {};
      this.listeners = new Map();
      this.classList = new MiniClassList(this);
      this.value = '';
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this._text = '';
      this.hidden = false;
    }
    get isConnected() {
      let cur = this;
      while (cur) { if (cur === docRoot) return true; cur = cur.parentNode; }
      return false;
    }
    set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get className() { return [...this.classList.set].join(' '); }
    set textContent(v) {
      if (v === '') {
        for (const ch of this.children) ch.parentNode = null;
        this.children = [];
      }
      this._text = String(v);
    }
    get textContent() {
      return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text;
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') continue;
        n.parentNode = this;
        this.children.push(n);
      }
    }
    replaceWith(node) {
      const p = this.parentNode;
      if (!p) return;
      const idx = p.children.indexOf(this);
      if (idx >= 0) {
        this.parentNode = null;
        node.parentNode = p;
        p.children[idx] = node;
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      ev.target = ev.target || this;
      ev.preventDefault = ev.preventDefault || (() => {});
      ev.stopPropagation = ev.stopPropagation || (() => {});
      for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
    }
    focus() {
      const prev = doc.activeElement;
      if (prev && prev !== this) {
        doc.activeElement = this;
        prev.dispatchEvent({ type: 'blur' });
      }
      doc.activeElement = this;
    }
    select() { this.selectionStart = 0; this.selectionEnd = this.value.length; }
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    scrollIntoView() {}
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.startsWith('.') && cur.classList.contains(sel.slice(1))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const match = (n) => {
        if (sel === 'input.rename') return n.tagName === 'INPUT' && n.classList.contains('rename');
        if (sel === 'input') return n.tagName === 'INPUT';
        if (sel === '.ch') return n.classList.contains('ch');
        if (sel === '.list-group-head') return n.classList.contains('list-group-head');
        if (sel === '.title') return n.classList.contains('title');
        if (sel === '.group-title') return n.classList.contains('group-title');
        return false;
      };
      const walk = (n) => {
        for (const c of n.children) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const docRoot = new MiniNode('div');
  doc.createElement = (tag) => new MiniNode(tag);
  doc.body = docRoot;
  globalThis.document = doc;
  return { doc, docRoot, MiniNode };
}

test('createList: переименование закрывается по Enter/Esc/blur, не воссоздаёт input и переживает фоновый render()', async () => {
  const { doc, docRoot, MiniNode } = installMiniDom();
  const { createList } = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'lists.js')).href);

  const items = [{ id: 'n1', title: 'Новая заметка', group: null }];
  const listEl = new MiniNode('div');
  docRoot.append(listEl);

  let selected = 'n1';
  let afterRenamedId = null;
  const ctl = createList({
    el: listEl,
    getItems: () => items,
    getSelectedId: () => selected,
    onOpen: (id) => { selected = id; },
    onAdd: () => {},
    onDelete: () => {},
    onRename: async (id, title) => {
      const it = items.find((x) => x.id === id);
      if (it) it.title = title;
    },
    onAfterRename: (id) => { afterRenamedId = id; return true; },
    onReorder: async () => {},
    onContext: () => {},
    onSelectRelative: () => {},
    onError: (e) => { throw e; },
  });

  ctl.render();
  assert.equal(listEl.querySelectorAll('.ch').length, 1);
  assert.equal(listEl.querySelector('input.rename'), null);

  // 1. Фоновый render() во время набора текста в фокусе сохраняет ввод
  ctl.renameById('n1');
  let inp = listEl.querySelector('input.rename');
  assert.ok(inp, 'поле переименования открылось');
  assert.equal(doc.activeElement, inp);
  inp.value = 'юкка';
  inp.setSelectionRange(4, 4);
  ctl.render();
  inp = listEl.querySelector('input.rename');
  assert.ok(inp, 'поле сохранилось при фоновом render()');
  assert.equal(inp.value, 'юкка');
  assert.equal(doc.activeElement, inp);

  // 2. Нажатие Enter закрывает поле (больше не остаётся открытым), обновляет .title и вызывает onAfterRename
  inp.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(listEl.querySelector('input.rename'), null, 'после Enter поле переименования должно закрыться');
  assert.equal(items[0].title, 'юкка');
  assert.equal(listEl.querySelector('.title').textContent, 'юкка');
  assert.equal(afterRenamedId, 'n1', 'Enter вызывает onAfterRename для перехода фокуса в заметку');

  // 3. Клик в другое место (blur) тоже закрывает поле, сохраняет имя и не крадёт фокус у новой цели
  const outside = new MiniNode('div');
  docRoot.append(outside);
  ctl.renameById('n1');
  inp = listEl.querySelector('input.rename');
  inp.value = 'Юкка 2';
  outside.focus();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(listEl.querySelector('input.rename'), null, 'после blur поле переименования должно закрыться');
  assert.equal(items[0].title, 'Юкка 2');
  assert.equal(doc.activeElement, outside, 'blur не должен возвращать фокус обратно в список');

  // 4. Escape закрывает поле без переименования
  ctl.renameById('n1');
  inp = listEl.querySelector('input.rename');
  inp.value = 'Отменить';
  inp.dispatchEvent({ type: 'keydown', key: 'Escape' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(listEl.querySelector('input.rename'), null, 'после Esc поле переименования должно закрыться');
  assert.equal(items[0].title, 'Юкка 2');
});

test('createList: группы сворачиваются мгновенно, разворачиваются и переименовываются по dblclick', async () => {
  const { docRoot, MiniNode } = installMiniDom();
  const { createList } = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'lists.js')).href);

  const groups = ['Персонажи'];
  const items = [{ id: 'n1', title: 'Анна', group: 'Персонажи' }];
  const collapsed = new Set();
  const listEl = new MiniNode('div');
  docRoot.append(listEl);

  const ctl = createList({
    el: listEl,
    getItems: () => items,
    getGroups: () => groups,
    isGroupCollapsed: (g) => collapsed.has(g),
    onToggleGroup: (g, on) => { if (on) collapsed.add(g); else collapsed.delete(g); },
    onRenameGroup: async (oldName, newName) => {
      const i = groups.indexOf(oldName);
      if (i >= 0) groups[i] = newName;
      for (const it of items) if (it.group === oldName) it.group = newName;
    },
    getSelectedId: () => 'n1',
    onOpen: () => {},
    onAdd: () => {},
    onDelete: () => {},
    onRename: async () => {},
    onReorder: async () => {},
    onContext: () => {},
    onSelectRelative: () => {},
    onError: (e) => { throw e; },
  });

  ctl.render();
  const wrap = listEl.querySelectorAll('.list-group-head')[0].parentNode;
  const head = listEl.querySelectorAll('.list-group-head')[0];

  // Одиночный клик сворачивает мгновенно (без таймера)
  head.dispatchEvent({ type: 'click', detail: 1 });
  assert.equal(wrap.classList.contains('collapsed'), true);
  assert.equal(collapsed.has('Персонажи'), true);

  // Двойной клик разворачивает свёрнутую группу и открывает переименование
  head.dispatchEvent({ type: 'dblclick', detail: 2 });
  assert.equal(wrap.classList.contains('collapsed'), false);
  assert.equal(collapsed.has('Персонажи'), false);
  const inp = listEl.querySelector('input.rename');
  assert.ok(inp, 'поле переименования группы открылось');
  inp.value = 'Герои';
  inp.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(listEl.querySelector('input.rename'), null, 'поле переименования группы закрылось по Enter');
  assert.deepEqual(groups, ['Герои']);
  assert.equal(items[0].group, 'Герои');
});
