// Показ скрытых символов (¶, неразрывные пробелы, табуляции…): метки рисуются поверх текста декорациями,
// документ, копирование и экспорт не меняются. По умолчанию выключено.

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { scanMarks } from '../src/marks.js';
import { isBig, lazyView } from './lazy.js';

export const marksKey = new PluginKey('hiddenMarks');

const WINDOW_PAD_PX = 1400;
const FALLBACK_WINDOW = 8000;
const WINDOW_SHIFT = 600;
const SCROLL_THROTTLE_MS = 100;

const marksNodeCache = new WeakMap();
const viewWindows = new WeakMap();

function textMarks(node, spaces) {
  let cached = marksNodeCache.get(node);
  if (cached && cached.spaces === spaces) return cached.hits;
  const hits = scanMarks(node.text, spaces);
  marksNodeCache.set(node, { spaces, hits });
  return hits;
}

function defaultWindow(doc, selection) {
  const size = doc.content.size;
  const center = selection && typeof selection.from === 'number' ? selection.from : 0;
  const from = Math.max(0, center - FALLBACK_WINDOW);
  const to = Math.min(size, Math.max(from + FALLBACK_WINDOW * 2, center + FALLBACK_WINDOW));
  return { from, to };
}

function computeVisibleWindow(view) {
  const { doc, selection } = view.state;
  if (!isBig(doc)) return null;
  const dom = view.dom;
  if (!dom || typeof dom.getBoundingClientRect !== 'function' || typeof view.posAtCoords !== 'function') {
    return defaultWindow(doc, selection);
  }
  const domRect = dom.getBoundingClientRect();
  if (!domRect || domRect.width <= 0 || domRect.height <= 0) {
    return defaultWindow(doc, selection);
  }
  const scroller = dom.closest ? dom.closest('#paper-area, #p2Scroll') : null;
  const viewRect = scroller && typeof scroller.getBoundingClientRect === 'function'
    ? scroller.getBoundingClientRect()
    : { top: 0, bottom: typeof window !== 'undefined' ? window.innerHeight : 900 };
  const topY = viewRect.top - WINDOW_PAD_PX;
  const botY = viewRect.bottom + WINDOW_PAD_PX;
  const left = domRect.left + Math.min(40, domRect.width / 2);
  const size = doc.content.size;
  let from = 0;
  if (domRect.top < topY) {
    const hitTop = view.posAtCoords({ left, top: topY });
    from = hitTop ? Math.max(0, hitTop.pos - 500) : defaultWindow(doc, selection).from;
  }
  let to = size;
  if (domRect.bottom > botY) {
    const hitBot = view.posAtCoords({ left, top: botY });
    to = hitBot ? Math.min(size, hitBot.pos + 500) : defaultWindow(doc, selection).to;
  }
  if (to < from) to = Math.min(size, from + FALLBACK_WINDOW * 2);
  return { from, to };
}

function build(doc, spaces, win = null) {
  const decos = [];
  const visit = (node, pos) => {
    if (node.isTextblock) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'mk-para' }));
    if (node.type.name === 'hardBreak') {
      const w = document.createElement('span');
      w.className = 'mk-br';
      w.contentEditable = 'false';
      decos.push(Decoration.widget(pos, w, { side: -1, key: 'br' }));
    }
    if (node.isText) {
      for (const m of textMarks(node, spaces)) decos.push(Decoration.inline(pos + m.at, pos + m.at + 1, { class: m.cls }));
    }
  };
  if (win && isBig(doc)) {
    const from = Math.max(0, Math.min(win.from, doc.content.size));
    const to = Math.max(from, Math.min(win.to, doc.content.size));
    doc.nodesBetween(from, to, visit);
  } else {
    doc.descendants(visit);
  }
  return DecorationSet.create(doc, decos);
}

export const HiddenMarks = Extension.create({
  name: 'hiddenMarks',
  addOptions() { return { getOptions: () => ({ on: false, spaces: false }) }; },
  addProseMirrorPlugins() {
    const getOptions = this.options.getOptions;
    return [new Plugin({
      key: marksKey,
      state: {
        init: (_cfg, state) => {
          const o = getOptions();
          const on = !!o.on;
          const spaces = !!o.spaces;
          if (!on) return { set: DecorationSet.empty, doc: null, on: false, spaces, stale: false, win: null };
          const doc = state.doc;
          const win = isBig(doc) ? defaultWindow(doc, state.selection) : null;
          return { set: build(doc, spaces, win), doc, on: true, spaces, stale: false, win };
        },
        apply(tr, old, _o, state) {
          const o = getOptions();
          const on = !!o.on;
          const spaces = !!o.spaces;
          if (!on) return old.on ? { set: DecorationSet.empty, doc: null, on: false, spaces, stale: false, win: null } : old;
          const doc = (state && state.doc) || tr.doc;
          const meta = tr.getMeta(marksKey);
          if (meta) {
            const win = isBig(doc)
              ? ((meta && typeof meta === 'object' && meta.window) || old.win || defaultWindow(doc, state && state.selection))
              : null;
            return { set: build(doc, spaces, win), doc, on: true, spaces, stale: false, win };
          }
          if (old.on && old.spaces === spaces && old.doc === doc && !old.stale) return old;
          if (old.on && old.spaces === spaces && tr.docChanged && isBig(doc)) {
            const nextWin = old.win
              ? { from: tr.mapping.map(old.win.from, -1), to: Math.min(doc.content.size, tr.mapping.map(old.win.to, 1)) }
              : defaultWindow(doc, state && state.selection);
            return { set: old.set.map(tr.mapping, doc), doc, on: true, spaces, stale: true, win: nextWin };
          }
          const win = isBig(doc) ? (old.win || defaultWindow(doc, state && state.selection)) : null;
          return { set: build(doc, spaces, win), doc, on: true, spaces, stale: false, win };
        },
      },
      props: { decorations(state) { return marksKey.getState(state).set; } },
      view: (editorView) => {
        const lazy = lazyView(marksKey, (st) => !!marksKey.getState(st).stale)(editorView);
        let scrollTimer = 0;
        const scroller = editorView.dom && editorView.dom.closest ? editorView.dom.closest('#paper-area, #p2Scroll') : null;
        const syncWindow = () => {
          if (editorView.isDestroyed || !getOptions().on || !isBig(editorView.state.doc)) return;
          const st = marksKey.getState(editorView.state);
          const nextWin = computeVisibleWindow(editorView);
          const curWin = viewWindows.get(editorView) || (st && st.win);
          if (!nextWin) return;
          if (!curWin || Math.abs(nextWin.from - curWin.from) >= WINDOW_SHIFT || Math.abs(nextWin.to - curWin.to) >= WINDOW_SHIFT) {
            viewWindows.set(editorView, nextWin);
            editorView.dispatch(editorView.state.tr.setMeta(marksKey, { window: nextWin }).setMeta('addToHistory', false));
          }
        };
        const onScroll = () => {
          if (scrollTimer || !getOptions().on || !isBig(editorView.state.doc)) return;
          scrollTimer = setTimeout(() => { scrollTimer = 0; syncWindow(); }, SCROLL_THROTTLE_MS);
        };
        if (scroller && typeof scroller.addEventListener === 'function') scroller.addEventListener('scroll', onScroll, { passive: true });
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('resize', onScroll, { passive: true });
        return {
          update(view, prev) {
            const cur = marksKey.getState(view.state);
            const old = marksKey.getState(prev);
            if (cur && cur.on && isBig(view.state.doc) && ((!old || !old.on) || !viewWindows.has(view))) {
              viewWindows.set(view, cur.win || defaultWindow(view.state.doc, view.state.selection));
              syncWindow();
            } else if (cur && !cur.on) {
              viewWindows.delete(view);
            }
            lazy.update(view);
          },
          destroy() {
            clearTimeout(scrollTimer);
            if (scroller && typeof scroller.removeEventListener === 'function') scroller.removeEventListener('scroll', onScroll);
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('resize', onScroll);
            lazy.destroy();
          },
        };
      },
    })];
  },
});

/** Перерисовать метки после смены настройки. */
export function refreshMarks(editor) {
  if (editor && editor.view) editor.view.dispatch(editor.state.tr.setMeta(marksKey, 1).setMeta('addToHistory', false));
}
