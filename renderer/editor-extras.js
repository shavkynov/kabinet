// Расширения редактора: подсветка совпадений поиска по главе и режим «Фокус на абзаце».

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { findInText } from '../src/chapter-search.js';
import { wordBoundsInDoc } from '../src/word-select.js';
import { isBig, lazyView } from './lazy.js';

export const searchHlKey = new PluginKey('searchHighlight');
export const paraFocusKey = new PluginKey('paraFocus');

const EMPTY_SEARCH = {
  query: '',
  matchCase: false,
  wholeWord: false,
  matches: [],
  index: -1,
  stale: false,
  decos: DecorationSet.empty,
};

const MAX_RENDERED_HITS = 2000;
const searchNodeCache = new WeakMap();

function nodeSearchHits(node, query, matchCase, wholeWord, sig) {
  const cached = searchNodeCache.get(node);
  if (cached && cached.sig === sig) return cached.hits;
  const raw = node.textBetween(0, node.content.size, undefined, '\ufffc');
  const hits = raw ? findInText(raw, query, { matchCase, wholeWord }) : [];
  searchNodeCache.set(node, { sig, hits });
  return hits;
}

function scanDoc(doc, query, matchCase, wholeWord) {
  if (!query) return [];
  const sig = `${matchCase ? 1 : 0}|${wholeWord ? 1 : 0}\n${query}`;
  const matches = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    for (const h of nodeSearchHits(node, query, matchCase, wholeWord, sig)) {
      matches.push({ from: pos + 1 + h.start, to: pos + 1 + h.end });
    }
    return false;
  });
  return matches;
}

function buildSearchDecos(doc, matches, index) {
  if (!matches.length) return DecorationSet.empty;
  const decos = [];
  const limit = Math.min(matches.length, MAX_RENDERED_HITS);
  for (let i = 0; i < limit; i += 1) {
    if (i === index) continue;
    const m = matches[i];
    decos.push(Decoration.inline(m.from, m.to, { class: 'sr-hit' }));
  }
  if (index >= 0 && index < matches.length) {
    const cur = matches[index];
    decos.push(Decoration.inline(cur.from, cur.to, { class: 'sr-cur' }));
  }
  return DecorationSet.create(doc, decos);
}

export const SearchHighlight = Extension.create({
  name: 'searchHighlight',
  addOptions() {
    return { onChange: () => {} };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      new Plugin({
        key: searchHlKey,
        state: {
          init: () => EMPTY_SEARCH,
          apply(tr, old, _oldState, state) {
            const meta = tr.getMeta(searchHlKey);
            if (meta && typeof meta === 'object' && meta.clear) return old.query ? EMPTY_SEARCH : old;
            if (!meta && !tr.docChanged) return old;
            if (!meta && !old.query) return old;

            const isRefresh = meta === true;
            if (!meta && tr.docChanged && old.query && isBig(state.doc)) {
              return {
                ...old,
                decos: old.decos.map(tr.mapping, state.doc),
                stale: true,
              };
            }

            const mObj = meta && typeof meta === 'object' ? meta : null;
            const query = mObj && 'query' in mObj ? String(mObj.query || '') : old.query;
            if (!query) return EMPTY_SEARCH;
            const matchCase = mObj && 'matchCase' in mObj ? !!mObj.matchCase : old.matchCase;
            const wholeWord = mObj && 'wholeWord' in mObj ? !!mObj.wholeWord : old.wholeWord;

            const needScan = isRefresh || old.stale || tr.docChanged || query !== old.query || matchCase !== old.matchCase || wholeWord !== old.wholeWord;
            const matches = needScan ? scanDoc(state.doc, query, matchCase, wholeWord) : old.matches;

            let index = mObj && typeof mObj.index === 'number' ? mObj.index : old.index;
            if (!matches.length) index = -1;
            else if (index < 0 || index >= matches.length) index = 0;

            return {
              query,
              matchCase,
              wholeWord,
              matches,
              index,
              stale: false,
              decos: buildSearchDecos(state.doc, matches, index),
            };
          },
        },
        props: {
          decorations(state) {
            return (searchHlKey.getState(state) || EMPTY_SEARCH).decos;
          },
        },
        view: (editorView) => {
          const lazy = lazyView(searchHlKey, (st) => !!(searchHlKey.getState(st) || EMPTY_SEARCH).stale)(editorView);
          return {
            update(view, prev) {
              const now = searchHlKey.getState(view.state);
              if (now !== searchHlKey.getState(prev) && now && !now.stale && typeof opts.onChange === 'function') {
                opts.onChange();
              }
              lazy.update(view);
            },
            destroy() { lazy.destroy(); },
          };
        },
      }),
    ];
  },
});

export function setSearchHighlight(editor, opts) {
  if (!editor || !editor.view) return;
  editor.view.dispatch(editor.state.tr.setMeta(searchHlKey, opts).setMeta('addToHistory', false));
}

export function clearSearchHighlight(editor) {
  if (!editor || !editor.view) return;
  const st = searchHlKey.getState(editor.state);
  if (!st || !st.query) return;
  editor.view.dispatch(editor.state.tr.setMeta(searchHlKey, { clear: true }).setMeta('addToHistory', false));
}

export function getSearchHighlightState(editor) {
  if (!editor || !editor.state) return EMPTY_SEARCH;
  return searchHlKey.getState(editor.state) || EMPTY_SEARCH;
}

function buildParaDeco(state) {
  const { $from, $to } = state.selection;
  if ($from.depth < 1) return DecorationSet.empty;
  const startIdx = $from.index(0);
  const endIdx = $to.depth >= 1 ? $to.index(0) : startIdx;
  if (startIdx === endIdx) {
    const pos = $from.before(1);
    const node = $from.node(1);
    return DecorationSet.create(state.doc, [Decoration.node(pos, pos + node.nodeSize, { class: 'pm-active' })]);
  }
  const decos = [];
  let pos = $from.before(1);
  for (let i = startIdx; i <= endIdx && i < state.doc.childCount; i += 1) {
    const child = state.doc.child(i);
    decos.push(Decoration.node(pos, pos + child.nodeSize, { class: 'pm-active' }));
    pos += child.nodeSize;
  }
  return DecorationSet.create(state.doc, decos);
}

export const ParaFocus = Extension.create({
  name: 'paraFocus',
  addOptions() {
    return { getEnabled: () => false };
  },
  addProseMirrorPlugins() {
    const getEnabled = this.options.getEnabled;
    return [
      new Plugin({
        key: paraFocusKey,
        state: {
          init: (_cfg, state) => (getEnabled() ? buildParaDeco(state) : DecorationSet.empty),
          apply(tr, old, _oldState, state) {
            if (!getEnabled()) return old === DecorationSet.empty ? old : DecorationSet.empty;
            if (tr.docChanged || tr.selectionSet || tr.getMeta(paraFocusKey) || old === DecorationSet.empty) {
              return buildParaDeco(state);
            }
            return old;
          },
        },
        props: {
          decorations(state) {
            return paraFocusKey.getState(state) || DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

export function refreshParaFocus(editor) {
  if (editor && editor.view) {
    editor.view.dispatch(editor.state.tr.setMeta(paraFocusKey, 1).setMeta('addToHistory', false));
  }
}

/** Выделяет слово при двойном клике, минуя сбой границ inline-декораций в WebKit. */
export function handleWordDoubleClick(view, pos, event, lang = 'ru') {
  if (!view || !event || event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  const coords = typeof event.clientX === 'number' && typeof event.clientY === 'number'
    ? { left: event.clientX, top: event.clientY }
    : null;
  const atCoords = coords && typeof view.posAtCoords === 'function' ? view.posAtCoords(coords) : null;
  const probePos = atCoords && typeof atCoords.pos === 'number' ? atCoords.pos : pos;
  let base = wordBoundsInDoc(view.state.doc, probePos, lang);
  if (!base && probePos !== pos && typeof pos === 'number') {
    base = wordBoundsInDoc(view.state.doc, pos, lang);
  }
  if (!base && event.target && event.target.closest && typeof view.posAtDOM === 'function') {
    const inlineEl = event.target.closest('.an, .cmt, .lt-issue, .name-link, .sr-hit, .sr-cur, [spellcheck="false"]');
    if (inlineEl && view.dom && view.dom.contains(inlineEl)) {
      try {
        base = wordBoundsInDoc(view.state.doc, view.posAtDOM(inlineEl, 0), lang);
      } catch { /* узел уже перерисован */ }
    }
  }
  if (!base) return false;

  const { doc } = view.state;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, base.from, base.to)));
  if (typeof view.hasFocus === 'function' && !view.hasFocus() && typeof view.focus === 'function') view.focus();

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && coords) {
    const startDoc = doc;
    const startX = coords.left;
    const startY = coords.top;
    let dragging = false;
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
    };
    const onMove = (ev) => {
      if (view.isDestroyed || !view.state.doc.eq(startDoc) || (typeof ev.buttons === 'number' && (ev.buttons & 1) === 0)) {
        cleanup();
        return;
      }
      if (!dragging && Math.abs(ev.clientX - startX) <= 3 && Math.abs(ev.clientY - startY) <= 3) return;
      dragging = true;
      ev.preventDefault();
      const cur = typeof view.posAtCoords === 'function' ? view.posAtCoords({ left: ev.clientX, top: ev.clientY }) : null;
      if (!cur) return;
      const w = wordBoundsInDoc(view.state.doc, cur.pos, lang);
      const tFrom = w ? w.from : cur.pos;
      const tTo = w ? w.to : cur.pos;
      const [anchor, head] = tFrom < base.from ? [base.to, tFrom] : [base.from, tTo];
      if (view.state.selection.anchor !== anchor || view.state.selection.head !== head) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head)));
      }
    };
    const onUp = () => cleanup();
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  }
  return true;
}
