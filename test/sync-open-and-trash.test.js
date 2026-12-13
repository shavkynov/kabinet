'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const davSource = fs.readFileSync(path.join(__dirname, '../renderer/app/36-dav.js'), 'utf8');
const trashSource = fs.readFileSync(path.join(__dirname, '../renderer/app/15-trash.js'), 'utf8');

function mkEl(tag, cls = '', text = '') {
  const attrs = new Map();
  const node = {
    tag, className: cls, textContent: text, hidden: false, disabled: false,
    dataset: {}, children: [], listeners: {},
    append(...items) {
      for (const it of items) {
        if (typeof it === 'string') node.children.push(mkEl('#text', '', it));
        else { it.parentNode = node; node.children.push(it); }
      }
      return node;
    },
    appendChild(it) { node.append(it); return it; },
    addEventListener(ev, fn) { node.listeners[ev] = fn; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    querySelector() { return { focus() {} }; },
    click() { return node.listeners.click ? node.listeners.click({ target: node }) : undefined; },
  };
  return node;
}

function setupDav(browseResp, { defaultTarget = { parent: '/Docs/Кабинет', target: '/Docs/Кабинет/Роман' } } = {}) {
  const body = mkEl('div');
  const dialog = mkEl('dialog');
  dialog.dataset = {};
  const shown = [];
  const calls = [];
  const entered = [];
  const ctx = {
    document: {
      createElement: (tag) => mkEl(tag),
      body: { classList: { contains: () => false } },
    },
    $: (sel) => (sel === '#syncBody' ? body : sel === '#syncDialog' ? dialog : null),
    DAV: { session: 'sess1', label: 'Яндекс Диск', mode: 'open', lastError: '' },
    project: null,
    t: (s, ...args) => s.replace(/\{(\d+)\}/g, (_, i) => args[Number(i)]),
    tdom: (s) => s,
    flush: async () => true,
    enterProject: (p) => entered.push(p),
    showError: (e) => { throw new Error(e); },
    api: {
      dav: async (op, ...args) => {
        calls.push([op, ...args]);
        if (op === 'browse') return browseResp;
        if (op === 'defaultTarget') return defaultTarget;
        if (op === 'open') return { name: 'Роман', chapters: [] };
        return true;
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(davSource, ctx);
  ctx.davShow = (...nodes) => { shown.push(nodes); body.children = []; body.append(...nodes); };
  return { ctx, body, calls, entered, shown };
}

function findButtons(node, out = []) {
  if (!node || !node.children) return out;
  for (const ch of node.children) {
    if (ch.tag === 'button') out.push(ch);
    findButtons(ch, out);
  }
  return out;
}

test('davStepFolder в режиме open не показывает «Открыть проект из этой папки» при hasProject=false', async () => {
  const x = setupDav({
    path: '/Кабинет',
    hasProject: false,
    folders: [{ name: 'Роман', path: '/Кабинет/Роман' }],
  });
  await x.ctx.davStepFolder('/Кабинет');
  const btns = findButtons(x.body).map((b) => b.textContent);
  assert.equal(btns.includes('Открыть проект из этой папки'), false);
  assert.equal(btns.some((t) => t.includes('Роман')), true);
});

test('davStepFolder в режиме open открывает проект в один клик и предлагает выбрать другое место', async () => {
  const x = setupDav({
    path: '/Кабинет/Роман',
    hasProject: true,
    folders: [],
  });
  await x.ctx.davStepFolder('/Кабинет/Роман');
  const btns = findButtons(x.body);
  const openBtn = btns.find((b) => b.textContent === 'Открыть проект из этой папки');
  const otherBtn = btns.find((b) => b.textContent === 'Выбрать другое место на компьютере…');
  assert.ok(openBtn, 'должна быть основная кнопка открытия');
  assert.ok(otherBtn, 'должна быть кнопка выбора другого места');

  await openBtn.click();
  assert.deepEqual(x.calls.at(-1), ['open', 'sess1', '/Кабинет/Роман']);
  assert.equal(x.entered.length, 1);

  await otherBtn.click();
  assert.deepEqual(x.calls.at(-1), ['open', 'sess1', '/Кабинет/Роман', true]);
  assert.equal(x.entered.length, 2);
});

test('удаление из корзины и очистка корзины на десктопе требуют подтверждения', async () => {
  const calls = [];
  let confirmAnswer = false;
  const confirms = [];
  const ctx = {
    project: { trash: [{ tid: 't1', kind: 'chapter', id: 'c1', title: 'Глава 1' }] },
    busy: false,
    trashSel: 't1',
    document: { body: { classList: { contains: () => false } } },
    t: (s, ...args) => s.replace(/\{(\d+)\}/g, (_, i) => args[Number(i)]),
    askConfirm: async (msg, ok) => { confirms.push({ msg, ok }); return confirmAnswer; },
    refreshLists() {},
    showError(e) { throw new Error(e); },
    api: {
      purgeTrash: async (tid) => { calls.push(['purge', tid]); return { trash: [] }; },
      emptyTrash: async () => { calls.push(['empty']); return { trash: [] }; },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(trashSource, ctx);

  await ctx.purgeFromTrash('t1');
  await ctx.emptyTrashAll();
  assert.equal(confirms.length, 2);
  assert.deepEqual(calls, [], 'при отказе удаление не выполняется');

  confirmAnswer = true;
  await ctx.purgeFromTrash('t1');
  ctx.project = { trash: [{ tid: 't2', kind: 'chapter', id: 'c2', title: 'Глава 2' }] };
  await ctx.emptyTrashAll();
  assert.deepEqual(calls, [['purge', 't1'], ['empty']]);
});
