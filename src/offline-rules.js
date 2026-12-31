'use strict';

// Базовые офлайн-правила проверки текста для Android (повторы слова подряд,
// непарные скобки и кавычки, пробелы у знаков препинания и двойные знаки).
// Не требуют интернета и не отправляют текст наружу.

const WORD_RE = /[\p{L}\p{N}]+(?:[-–’'][\p{L}\p{N}]+)*/gu;
const SPACE_BEFORE_PUNCT_RE = /(\S)([ \t\u00a0]+)([.,!?;:])/g;
const SPACE_AFTER_OPEN_RE = /([(\u00ab])([ \t\u00a0]+)(?=\S)/g;
const SPACE_BEFORE_CLOSE_RE = /(?<=\S)([ \t\u00a0]+)([\u00bb)])/g;
const DOUBLE_PUNCT_RE = /([,;:!?])\1+(?!\.)|,{2,}/g;

function checkParagraphsOffline(paragraphs, { hiddenKinds = [], disabledRules = [] } = {}) {
  const hidden = new Set(Array.isArray(hiddenKinds) ? hiddenKinds : []);
  const disabled = new Set(Array.isArray(disabledRules) ? disabledRules : []);
  const issues = [];

  const push = (it) => {
    if (hidden.has(it.kind) || disabled.has(it.ruleId)) return;
    issues.push(it);
  };

  (Array.isArray(paragraphs) ? paragraphs : []).forEach((raw, para) => {
    const text = String(raw || '');
    if (!text.trim()) return;

    // 1. Повтор слова подряд («он он», «как как»)
    if (!hidden.has('style') && !disabled.has('WORD_REPEAT')) {
      WORD_RE.lastIndex = 0;
      let prev = null;
      let m;
      while ((m = WORD_RE.exec(text)) !== null) {
        const w = m[0];
        const low = w.toLowerCase();
        if (prev && prev.low === low && low.length >= 2) {
          const between = text.slice(prev.end, m.index);
          if (/^[ \t\u00a0]+$/.test(between)) {
            push({
              para,
              offset: prev.start,
              length: m.index + w.length - prev.start,
              text: text.slice(prev.start, m.index + w.length),
              ruleId: 'WORD_REPEAT',
              kind: 'style',
              short: 'Повтор слова',
              message: 'Повтор слова подряд.',
              replacements: [prev.word],
            });
          }
        }
        prev = { word: w, low, start: m.index, end: m.index + w.length };
      }
    }

    // 2. Пробел перед знаком препинания («слово ,»)
    SPACE_BEFORE_PUNCT_RE.lastIndex = 0;
    let m;
    while ((m = SPACE_BEFORE_PUNCT_RE.exec(text)) !== null) {
      const start = m.index + m[1].length;
      const len = m[2].length + m[3].length;
      push({
        para,
        offset: start,
        length: len,
        text: text.slice(start, start + len),
        ruleId: 'SPACE_BEFORE_PUNCT',
        kind: 'punctuation',
        short: 'Лишний пробел',
        message: 'Пробел перед знаком препинания не нужен.',
        replacements: [m[3]],
      });
    }

    // 3. Пробел после открывающей скобки/кавычки или перед закрывающей
    SPACE_AFTER_OPEN_RE.lastIndex = 0;
    while ((m = SPACE_AFTER_OPEN_RE.exec(text)) !== null) {
      const start = m.index;
      const len = m[1].length + m[2].length;
      push({
        para,
        offset: start,
        length: len,
        text: text.slice(start, start + len),
        ruleId: 'SPACE_INSIDE_PAIR',
        kind: 'typography',
        short: 'Пробел внутри',
        message: 'Лишний пробел внутри скобок или кавычек.',
        replacements: [m[1]],
      });
    }
    SPACE_BEFORE_CLOSE_RE.lastIndex = 0;
    while ((m = SPACE_BEFORE_CLOSE_RE.exec(text)) !== null) {
      const start = m.index;
      const len = m[1].length + m[2].length;
      push({
        para,
        offset: start,
        length: len,
        text: text.slice(start, start + len),
        ruleId: 'SPACE_INSIDE_PAIR',
        kind: 'typography',
        short: 'Пробел внутри',
        message: 'Лишний пробел внутри скобок или кавычек.',
        replacements: [m[2]],
      });
    }

    // 4. Двойные знаки препинания (кроме «?!» / «!?» / «...»)
    DOUBLE_PUNCT_RE.lastIndex = 0;
    while ((m = DOUBLE_PUNCT_RE.exec(text)) !== null) {
      const seq = m[0];
      if (seq === '!!' || seq === '??') continue; // допустимый экспрессивный знак
      push({
        para,
        offset: m.index,
        length: seq.length,
        text: seq,
        ruleId: 'DOUBLE_PUNCT',
        kind: 'punctuation',
        short: 'Двойной знак',
        message: 'Повтор знака препинания.',
        replacements: [seq[0]],
      });
    }

    // 5. Непарные скобки () и кавычки «» внутри абзаца
    for (const [open, close, ruleId, shortName, msgOpen, msgClose] of [
      ['(', ')', 'UNPAIRED_PAREN', 'Непарная скобка', 'Незакрытая скобка.', 'Лишняя закрывающая скобка.'],
      ['«', '»', 'UNPAIRED_QUOTE', 'Непарная кавычка', 'Незакрытая кавычка.', 'Лишняя закрывающая кавычка.'],
    ]) {
      const stack = [];
      for (let i = 0; i < text.length; i += 1) {
        if (text[i] === open) stack.push(i);
        else if (text[i] === close) {
          if (stack.length) stack.pop();
          else {
            push({
              para,
              offset: i,
              length: 1,
              text: close,
              ruleId,
              kind: 'punctuation',
              short: shortName,
              message: msgClose,
              replacements: [],
            });
          }
        }
      }
      for (const idx of stack) {
        push({
          para,
          offset: idx,
          length: 1,
          text: open,
          ruleId,
          kind: 'punctuation',
          short: shortName,
          message: msgOpen,
          replacements: [],
        });
      }
    }
  });

  issues.sort((a, b) => a.para - b.para || a.offset - b.offset);
  return issues.map((it, idx) => ({ ...it, id: idx + 1 }));
}

module.exports = { checkParagraphsOffline };
