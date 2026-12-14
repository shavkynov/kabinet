'use strict';

// Определение границ слова в абзаце для надёжного выделения двойным кликом поверх декораций (подсветка, комментарии, орфография).

const SEGMENTERS = new Map();
const FALLBACK_WORD = /[\p{L}\p{M}\p{N}_]+(?:['’][\p{L}\p{M}\p{N}_]+)*/gu;

function getSegmenter(lang = 'ru') {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') return null;
  const key = lang === 'en' ? 'en' : 'ru';
  let seg = SEGMENTERS.get(key);
  if (!seg) {
    seg = new Intl.Segmenter(key, { granularity: 'word' });
    SEGMENTERS.set(key, seg);
  }
  return seg;
}

function collectWords(text, lang) {
  const words = [];
  const seg = getSegmenter(lang);
  if (seg) {
    for (const part of seg.segment(text)) {
      if (!part.isWordLike || part.segment === '\ufffc') continue;
      words.push({ start: part.index, end: part.index + part.segment.length, word: part.segment });
    }
    return words;
  }
  FALLBACK_WORD.lastIndex = 0;
  let m;
  while ((m = FALLBACK_WORD.exec(text)) !== null) {
    words.push({ start: m.index, end: m.index + m[0].length, word: m[0] });
  }
  return words;
}

/** Границы слова в строке рядом со смещением offset: { start, end, word } или null. */
function wordRangeAtOffset(text, offset, lang = 'ru') {
  if (typeof text !== 'string' || !text.length) return null;
  const off = Math.max(0, Math.min(Number(offset) || 0, text.length));
  const words = collectWords(text, lang);
  for (const w of words) {
    if (off >= w.start && off < w.end) return w;
  }
  for (const w of words) {
    if (w.end === off) return w;
  }
  return null;
}

/** Границы слова в документе ProseMirror по позиции pos: { from, to, word } или null. */
function wordBoundsInDoc(doc, pos, lang = 'ru') {
  if (!doc || typeof doc.resolve !== 'function') return null;
  const size = doc.content && typeof doc.content.size === 'number' ? doc.content.size : 0;
  const p = Math.max(0, Math.min(Number(pos) || 0, size));
  const $pos = doc.resolve(p);
  if (!$pos.parent || !$pos.parent.isTextblock) return null;
  const blockText = $pos.parent.textBetween(0, $pos.parent.content.size, undefined, '\ufffc');
  const hit = wordRangeAtOffset(blockText, $pos.parentOffset, lang);
  if (!hit) return null;
  const start = $pos.start();
  return { from: start + hit.start, to: start + hit.end, word: hit.word };
}

module.exports = { wordRangeAtOffset, wordBoundsInDoc };
