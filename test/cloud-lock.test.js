'use strict';
// Замок «проект открыт на другом устройстве» (src/cloud.js): свой, устаревший и сбитые часы не тревожат.

const test = require('node:test');
const assert = require('node:assert');
const cloud = require('../src/cloud');

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const MIN = 60 * 1000;
const lock = (device, ago) => ({ device, time: NOW - ago });

test('чужой свежий замок возвращается', () => {
  const raw = lock('Pixel (A1B2)', MIN);
  assert.strictEqual(cloud.foreignLock(raw, 'Galaxy (C3D4)', NOW), raw);
});

test('свой замок не считается чужим', () => {
  assert.strictEqual(cloud.foreignLock(lock('Pixel (A1B2)', MIN), 'Pixel (A1B2)', NOW), null);
});

test('устаревший замок (3 минуты и больше) игнорируется', () => {
  assert.strictEqual(cloud.foreignLock(lock('X', cloud.LOCK_FRESH_MS), 'Y', NOW), null);
  assert.ok(cloud.foreignLock(lock('X', cloud.LOCK_FRESH_MS - 1), 'Y', NOW));
});

test('замок с часов, ушедших вперёд, игнорируется, небольшой допуск разрешён', () => {
  assert.strictEqual(cloud.foreignLock(lock('X', -(cloud.LOCK_SKEW_MS + MIN)), 'Y', NOW), null, 'час вперёд: сбитые часы');
  assert.ok(cloud.foreignLock(lock('X', -MIN), 'Y', NOW), 'минута вперёд: обычное расхождение');
});

test('битый замок игнорируется', () => {
  for (const raw of [null, undefined, {}, { device: 1, time: NOW }, { device: 'X' }, { device: 'X', time: 'вчера' }, { device: 'X', time: NaN }]) {
    assert.strictEqual(cloud.foreignLock(raw, 'Y', NOW), null);
  }
});
