'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { checkParagraphsOffline } = require('../src/offline-rules');

describe('офлайн-правила проверки текста (Android)', () => {
  it('находит повтор слова подряд, пробелы у знаков и внутри пар, двойные знаки и непарные скобки/кавычки', () => {
    const res = checkParagraphsOffline([
      'Он он пришёл домой , « привет » и сказал,, что (забыл ключ.',
      'А потом «незакрытая кавычка и лишняя скобка).',
      'Здесь всё хорошо!! И ещё вопрос??',
    ]);

    const rules = res.map((x) => [x.para, x.ruleId, x.text]);
    assert.deepEqual(rules, [
      [0, 'WORD_REPEAT', 'Он он'],
      [0, 'SPACE_BEFORE_PUNCT', ' ,'],
      [0, 'SPACE_INSIDE_PAIR', '« '],
      [0, 'SPACE_INSIDE_PAIR', ' »'],
      [0, 'DOUBLE_PUNCT', ',,'],
      [0, 'UNPAIRED_PAREN', '('],
      [1, 'UNPAIRED_QUOTE', '«'],
      [1, 'UNPAIRED_PAREN', ')'],
    ]);
    assert.deepEqual(res.map((x) => x.id), [1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('учитывает hiddenKinds и disabledRules', () => {
    const res = checkParagraphsOffline(['Он он пришёл , домой.'], {
      hiddenKinds: ['style'],
      disabledRules: ['SPACE_BEFORE_PUNCT'],
    });
    assert.deepEqual(res, []);
  });
});
