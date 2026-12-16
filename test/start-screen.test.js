'use strict';
// Что открывать при входе в проект (src/start-screen.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { isStart, startTarget, rememberChapter } = require('../src/start-screen');

const chapters = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

test('«последняя»: запомненная глава, а если её удалили или не было — первая', () => {
  assert.deepEqual(startTarget('last', chapters, 'b'), { chapterId: 'b' });
  assert.deepEqual(startTarget('last', chapters, 'zzz'), { chapterId: 'a' });
  assert.deepEqual(startTarget('last', chapters, null), { chapterId: 'a' });
});

test('«первая» не смотрит на запомненную главу', () => {
  assert.deepEqual(startTarget('first', chapters, 'c'), { chapterId: 'a' });
});

test('«доска» открывается и у проекта без глав', () => {
  assert.deepEqual(startTarget('board', chapters, 'b'), { board: true });
  assert.deepEqual(startTarget('board', [], null), { board: true });
});

test('без глав — ничего не открываем; неизвестная настройка работает как «последняя»', () => {
  assert.equal(startTarget('last', [], 'a'), null);
  assert.equal(startTarget('first', undefined, null), null);
  assert.deepEqual(startTarget('что-то', chapters, 'c'), { chapterId: 'c' });
});

test('isStart пропускает только три значения', () => {
  assert.ok(isStart('last') && isStart('board') && isStart('first'));
  assert.ok(!isStart('') && !isStart('Last') && !isStart(undefined));
});

test('rememberChapter: запоминает, обновляет, не портит чужое и ограничивает размер', () => {
  let m = rememberChapter({}, 'Роман', 'a');
  m = rememberChapter(m, 'Рассказы', 'x');
  m = rememberChapter(m, 'Роман', 'b');
  assert.deepEqual(m, { Рассказы: 'x', Роман: 'b' });
  assert.deepEqual(rememberChapter(null, 'P', 'a'), { P: 'a' });
  assert.deepEqual(rememberChapter({ P: 'a' }, '', 'b'), { P: 'a' });
  const original = { P: 'a' };
  rememberChapter(original, 'Q', 'b');
  assert.deepEqual(original, { P: 'a' }, 'исходный объект не меняется');
  let big = {};
  for (let i = 0; i < 80; i++) big = rememberChapter(big, `p${i}`, 'c');
  assert.equal(Object.keys(big).length, 50);
  assert.ok(big.p79 && !big.p0);
});
