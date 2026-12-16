'use strict';
// «Печатная машинка»: при открытии документа начало текста стоит сверху, а не посреди листа.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function runStart({ typewriter, clientHeight }) {
  const src = read('renderer/app/12-links.js');
  const body = src.slice(src.indexOf('function startPaperAtTop()'), src.indexOf('function setEditorContent('));
  const style = {};
  const area = { clientHeight, scrollTop: 0 };
  const context = {
    twOn: () => typewriter, followCaret: true, twTarget: 99, area,
    $: () => area,
    updateTwPad: () => { style.pad = Math.floor(area.clientHeight / 2); },
    getComputedStyle: () => ({ paddingTop: `${style.pad || 0}px` }),
  };
  vm.createContext(context);
  vm.runInContext(`${body}\nstartPaperAtTop();`, context);
  return { area, context };
}

test('с «Машинкой» лист прокручивается за пустую верхнюю половину, курсор не тянет лист к центру', () => {
  const { area, context } = runStart({ typewriter: true, clientHeight: 800 });
  assert.equal(area.scrollTop, 400 - 18);
  assert.equal(context.twTarget, 400 - 18);
  assert.equal(context.followCaret, false);
});

test('без «Машинки» ничего не меняется', () => {
  const { area, context } = runStart({ typewriter: false, clientHeight: 800 });
  assert.equal(area.scrollTop, 0);
  assert.equal(context.twTarget, 99);
  assert.equal(context.followCaret, true);
});

test('openDoc вызывает startPaperAtTop после показа листа и только при открытии с начала', () => {
  const src = read('renderer/app/14-lists.js');
  const i = src.indexOf('updateCenter();\n    if (!keepView && isTextKind(kind)) startPaperAtTop();');
  assert.ok(i > 0, 'вызов после updateCenter() и только без keepView');
  assert.ok(src.indexOf('setEditorContent(text, true, keepView)') < i);
});
