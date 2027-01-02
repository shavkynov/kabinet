const test = require('node:test');
const assert = require('node:assert');

test('nativesound: PCM16 и выбор записей', async () => {
  const { pcm16Base64, pickUserBuffers, isMac, isDesktopPlatform } = await import('../renderer/nativesound.js');
  const b = Buffer.from(pcm16Base64(new Float32Array([0, 1, -1, 2])), 'base64');
  assert.deepStrictEqual([b.readInt16LE(0), b.readInt16LE(2), b.readInt16LE(4), b.readInt16LE(6)], [0, 32767, -32767, 32767]);
  const list = [{ file: 'a' }, { file: 'b' }];
  assert.strictEqual(pickUserBuffers(list, 'default'), null);
  assert.strictEqual(pickUserBuffers([], '*'), null);
  assert.strictEqual(pickUserBuffers(list, '*').length, 2);
  assert.deepStrictEqual(pickUserBuffers(list, 'b'), [{ file: 'b' }]);
  assert.strictEqual(pickUserBuffers(list, 'zzz'), null);
  assert.strictEqual(isMac({ platform: 'MacIntel', userAgent: 'Mac' }), true);
  assert.strictEqual(isMac({ platform: 'Linux x86_64', userAgent: 'X11' }), false);
  assert.strictEqual(isDesktopPlatform({ platform: 'darwin' }), true);
  assert.strictEqual(isDesktopPlatform({ platform: 'win32' }), true);
  assert.strictEqual(isDesktopPlatform({ platform: 'linux' }), true);
  assert.strictEqual(isDesktopPlatform({ platform: 'android' }), false);
});
