'use strict';
const test = require('node:test');
const assert = require('node:assert');
const H = require('../src/challenge-history');
const S = require('../src/streak');

const snap = (o) => ({ kind: 'sprint', presetLabel: '500 слов · 15 мин', status: 'won', words: 520, elapsedWorkMs: 600000, ...o });

test('история вызовов: добавление, пропуск пустых прерванных, предел', () => {
  let runs = H.addRun([], snap(), new Date('2026-12-18T10:00:00Z'));
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].words, 520);
  assert.strictEqual(H.addRun(runs, snap({ status: 'exited', words: 0 })).length, 1);
  assert.strictEqual(H.addRun(runs, snap({ status: 'exited', words: 40 })).length, 2);
  let many = [];
  for (let i = 0; i < 230; i++) many = H.addRun(many, snap({ words: i + 1 }), new Date(Date.UTC(2026, 0, 1, 0, i)));
  assert.strictEqual(many.length, H.MAX_RUNS);
  assert.strictEqual(many[many.length - 1].words, 230);
});

test('история вызовов: мусор отбрасывается, слияние без дублей, сводка', () => {
  assert.deepStrictEqual(H.loadRuns('не json'), []);
  assert.deepStrictEqual(H.loadRuns([{ kind: 'x' }, null, 5]), []);
  const a = H.addRun([], snap(), new Date('2026-12-18T10:00:00Z'));
  const b = H.addRun(a, snap({ status: 'failed', words: 100, elapsedWorkMs: 60000 }), new Date('2026-12-18T11:00:00Z'));
  assert.strictEqual(H.mergeRuns(a, b).length, 2);
  const sum = H.summarize(b);
  assert.deepStrictEqual([sum.total, sum.won, sum.words, sum.bestWords], [2, 1, 620, 520]);
});

test('серия: слияние двух сохранений берёт больший счёт за день и больший рекорд', () => {
  const a = { goal: 500, best: 3, days: { '2026-12-16': { words: 600, goal: 500 }, '2026-12-17': { words: 100, goal: 500 } } };
  const b = { goal: 1000, best: 7, days: { '2026-12-17': { words: 900, goal: 500 }, '2026-12-15': { words: 50, goal: 500 } } };
  const m = S.mergeStates(a, b);
  assert.strictEqual(m.best, 7);
  assert.strictEqual(m.days['2026-12-17'].words, 900);
  assert.strictEqual(m.days['2026-12-15'].words, 50);
  assert.strictEqual(m.days['2026-12-16'].words, 600);
  assert.strictEqual(S.mergeStates(null, null).best, 0);
});
