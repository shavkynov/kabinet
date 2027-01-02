// ---------- автоссылки и картинки ----------

let checker = null; // проверка текста (textcheck.js)
let cardIdx = []; // сводка по карточкам: имена, краткая справка, картинка
let lastLinks = null;
let lastMarks = false;
let lastMarksSpaces = false;
const imageCache = new Map();

function getImageUrl(file) {
  if (!imageCache.has(file)) {
    imageCache.set(file, api.readImage(file).catch((err) => { imageCache.delete(file); throw err; }));
  }
  return imageCache.get(file);
}

// Словарь проекта для системной проверки орфографии: слова из него не подчёркиваются (renderer/spellskip.js).
async function reloadSpellSkip() {
  let words = [];
  try { words = project ? await api.getDictionary() : []; } catch { /* без словаря */ }
  for (const ed of [editor, editor2]) if (ed) setSpellSkipWords(ed, words);
  if (typeof editorNote !== 'undefined' && editorNote) setSpellSkipWords(editorNote, words);
}
window.addEventListener('kabinet:dict-changed', reloadSpellSkip);

function applyLinks() {
  reloadSpellSkip();
  for (const ed of [editor, editor2]) {
    if (ed) setNameLinks(ed, settings.links ? cardIdx.filter((c) => kindEnabled(c.kind)) : []);
  }
  if (typeof editorNote !== 'undefined' && editorNote) {
    setNameLinks(editorNote, settings.links ? cardIdx.filter((c) => kindEnabled(c.kind)) : []);
  }
}

async function refreshIndex() {
  if (!project) {
    cardIdx = [];
  } else {
    try {
      cardIdx = await api.cardIndex();
    } catch (err) {
      console.error('cards index:', err);
    }
  }
  applyLinks();
  try { listCtl('character').render(); } catch { /* списки ещё не созданы */ } // звёздочка у протагониста
}

function openCardById(kind, id) {
  if (kind !== 'character' && kind !== 'place' && kind !== 'item') return;
  expandSection(kind);
  openDoc(kind, id);
}

// Меняем карточку напрямую в файле: при редактировании главы карточка не открыта.
async function modifyCard(card, fn) {
  try {
    const raw = JSON.parse(await api.readItem(card.kind, card.id));
    fn(raw);
    await api.writeItem(card.kind, card.id, JSON.stringify(raw));
    await refreshIndex();
    return true;
  } catch (err) {
    showError(err.message);
    return false;
  }
}

async function bindWord(card, text) {
  const low = text.toLowerCase();
  const ok = await modifyCard(card, (raw) => {
    raw.ignore = (raw.ignore || []).filter((x) => x.toLowerCase() !== low);
    raw.aliases = raw.aliases || [];
    if (low !== card.title.toLowerCase() && !raw.aliases.some((a) => a.toLowerCase() === low)) raw.aliases.push(text);
  });
  if (ok) setStatus('ok', `«${text}» связано с карточкой «${card.title}»`);
}

async function unbindWord(card, word) {
  const low = word.toLowerCase();
  const ok = await modifyCard(card, (raw) => {
    raw.aliases = (raw.aliases || []).filter((a) => a.toLowerCase() !== low);
    raw.ignore = raw.ignore || [];
    if (!raw.ignore.some((x) => x.toLowerCase() === low)) raw.ignore.push(word);
  });
  if (ok) setStatus('ok', `«${word}» больше не считается ссылкой`);
}

function ignoreSpellWordAll(w) {
  for (const ed of [editor, editor2]) if (ed) ignoreSpellWord(ed, w);
  if (typeof editorNote !== 'undefined' && editorNote) ignoreSpellWord(editorNote, w);
}

// Правый клик в тексте: главный процесс присылает подсказки орфографии, а меню рисуем сами.
// Порядок: исправление слова, замечание проверки текста, ссылки на карточки, обычные команды правки.
function onNativeContext(p) {
  closeMenu();
  const target = document.elementFromPoint(p.x, p.y);
  const pm = target && target.closest && target.closest('.ProseMirror');
  const activeEd = pm && typeof editor2 !== 'undefined' && editor2 && editor2.view && editor2.view.dom === pm ? editor2
    : (pm && typeof editorNote !== 'undefined' && editorNote && editorNote.view && editorNote.view.dom === pm ? editorNote : editor);
  const inEditor = !!(pm && activeEd && activeEd.isEditable);
  const isMainEd = activeEd === editor;
  const groups = [];
  const wordTail = []; // нижний блок меню: связать с карточкой / создать карточку

  if (p.misspelledWord) {
    const w = p.misspelledWord;
    const g = p.suggestions.map((sg) => ({
      label: sg,
      raw: true,
      onClick: () => {
        window.__kabinetNonTypedUntil = Date.now() + 250;
        return api.replaceMisspelling(sg).catch((e) => showError(e.message));
      },
    }));
    if (!g.length) g.push({ label: t('Вариантов нет'), disabled: true });
    g.push({
      label: t('Добавить «{0}» в словарь', w),
      onClick: () => api.addCheckWord(w)
        .then(() => { if (api.spellLearn) api.spellLearn(w).catch(() => {}); window.dispatchEvent(new Event('kabinet:dict-changed')); setStatus('ok', t('«{0}» добавлено в словарь', w)); })
        .catch((e) => showError(e.message)),
    });
    if (inEditor) g.push({ label: t('Пропустить'), onClick: () => ignoreSpellWordAll(w) });
    groups.push(g);
  }

  // Системная красная волна: слово и подсказки от окна недоступны, поэтому слово под курсором
  // можно добавить в словарь проекта или пропустить (обе кнопки убирают волну).
  if (inEditor && settings.spellOn && !p.misspelledWord && !p.spellAvailable && !(isMainEd && checker && checker.issueAtPoint(p.x, p.y))) {
    const w = wordAtPoint(activeEd, p.x, p.y);
    if (w && w.length >= 2 && !isSpellSkipped(w)) {
      groups.push([
        { label: t('Добавить «{0}» в словарь', w), onClick: () => api.addCheckWord(w).then(() => { window.dispatchEvent(new Event('kabinet:dict-changed')); setStatus('ok', t('«{0}» добавлено в словарь', w)); }).catch((e) => showError(e.message)) },
        { label: t('Пропустить'), onClick: () => ignoreSpellWordAll(w) },
      ]);
    }
  }

  if (inEditor && isMainEd && checker) {
    const d = checker.issueAtPoint(p.x, p.y);
    if (d) {
      const sp = d.spec;
      const g = [{ label: tdom(sp.short || sp.message), disabled: true, raw: true }];
      for (const r of sp.replacements.slice(0, 5)) g.push({ label: r === '' ? t('(удалить)') : r, raw: true, onClick: () => checker.applyIssue(sp.id, r) });
      if (!sp.replacements.length && sp.kind === 'spelling' && sp.ruleId === 'OFFLINE_SPELL' && !sp.suggested && api.suggestCheckWord && checker.suggestIssue) {
        g.push({ label: t('Подобрать варианты'), onClick: () => checker.suggestIssue(sp.id) });
      }
      g.push({ label: t('Пропустить'), onClick: () => checker.skipIssue(sp.id) });
      if (sp.kind === 'spelling') g.push({ label: t('В словарь'), onClick: () => checker.addWord(sp.id) });
      else g.push({ label: t('Не проверять такое'), onClick: () => checker.ignoreRule(sp.id) });
      groups.push(g);
    }
  }

  if (inEditor && isMainEd && project) {
    const hits = analysisAt(editor.view, p.x, p.y);
    if (hits.length) {
      groups.push(hits.map((h) => ({
        label: hits.length > 1 ? t('Не отмечать здесь: {0}', t(NAV_NAMES[h.cat])) : t('Не отмечать здесь'),
        onClick: () => addAnalysisSkip(h.cat, h.text),
      })));
    }
  }

  if (inEditor) {
    const g = [];
    const el = settings.links ? target.closest('.name-link') : null;
    if (el) {
      const card = cardIdx.find((c) => c.kind === el.dataset.kind && c.id === el.dataset.card);
      if (card) {
        const word = el.textContent.trim();
        g.push(
          { label: t('Открыть карточку «{0}»', card.title), onClick: () => openCardById(card.kind, card.id) },
          { label: t('Не считать «{0}» ссылкой', word), onClick: () => unbindWord(card, word) },
        );
      }
    }
    // Про выделенное слово: «Связать с…» и «Создать…» собираются в самом низу меню (см. ниже).
    const { from, to, empty } = activeEd.state.selection;
    const sel = empty ? '' : activeEd.state.doc.textBetween(from, to, ' ').replace(/\s+/g, ' ').trim();
    if (sel && sel.length <= 80) {
      if (settings.links) {
        for (const [kind, title] of [['character', 'Связать с персонажем'], ['place', 'Связать с местом'], ['item', 'Связать с предметом']].filter(([k]) => kindEnabled(k))) {
          const list = cardIdx.filter((c) => c.kind === kind).slice(0, 60);
          if (!list.length) {
            wordTail.push({ label: t(title), disabled: true });
            continue;
          }
          const sub = list.map((c) => ({ label: c.title, icon: c.icon, renderIcon: renderIconEl, raw: true, onClick: () => bindWord(c, sel) }));
          wordTail.push({ label: t(title), submenu: sub });
        }
      }
      const name = cardNameFromSelection(sel);
      if (name) {
        if (wordTail.length && (kindEnabled('character') || kindEnabled('place') || kindEnabled('item'))) wordTail.push({ separator: true });
        if (kindEnabled('character')) wordTail.push({ label: t('Создать персонажа'), onClick: () => createCardFromText('character', name) });
        if (kindEnabled('place')) wordTail.push({ label: t('Создать место'), onClick: () => createCardFromText('place', name) });
        if (kindEnabled('item')) wordTail.push({ label: t('Создать предмет'), onClick: () => createCardFromText('item', name) });
      }
    }
    if (g.length) groups.push(g);
  }

  if (inEditor) {
    const { from, to, empty } = activeEd.state.selection;
    const w = empty ? '' : cleanFiller(activeEd.state.doc.textBetween(from, to, ' '));
    if (w && w.split(' ').length <= 4 && !settings.fillers.includes(w)) {
      const shown = w.length > 28 ? `${w.slice(0, 28)}…` : w;
      groups.push([{ label: t('Добавить «{0}» в слова-паразиты', shown), raw: true, onClick: () => {
        addFiller(w);
        setStatus('ok', t('«{0}» добавлено в слова-паразиты', w));
      } }]);
    }
  }

  const picked = String(p.selectionText || '').replace(/\s+/g, ' ').trim();
  if (picked && picked.length <= 100) {
    const shown = picked.length > 28 ? `${picked.slice(0, 28)}…` : picked;
    groups.push([{ label: t('Искать в интернете: «{0}»', shown), raw: true, onClick: () => api.webSearch(picked, settings.searchEngine).catch((e) => showError(e.message)) }]);
  }

  const f = p.editFlags || {};
  const edit = [];
  if (p.isEditable) edit.push({ label: t('Вырезать'), disabled: !f.canCut, onClick: () => api.editCommand('cut') });
  if (p.isEditable || p.selectionText) edit.push({ label: t('Копировать'), disabled: !f.canCopy, onClick: () => api.editCommand('copy') });
  if (p.isEditable) {
    edit.push({
      label: t('Вставить'),
      disabled: !f.canPaste,
      onClick: () => {
        window.__kabinetNonTypedUntil = Date.now() + 250;
        return api.editCommand('paste');
      },
    });
    edit.push({ label: t('Выделить всё'), onClick: () => api.editCommand('selectAll') });
  }
  if (edit.length) groups.push(edit);
  if (wordTail.length) groups.push(wordTail);

  const entries = [];
  groups.forEach((g, i) => { if (i) entries.push({ separator: true }); entries.push(...g); });
  if (entries.length) showMenu(p.x, p.y, entries);
}

// Название карточки из выделенного куска: без пробелов и знаков по краям, не длиннее 80 знаков.
function cardNameFromSelection(raw) {
  const w = String(raw || '').replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim();
  return w.length >= 1 && w.length <= 80 ? w : '';
}

// Создаёт карточку персонажа или места прямо из текста. Файл появляется в «Персонажи» или «Места» проекта.
async function createCardFromText(kind, name) {
  if (busy || !project) return;
  const dup = cardIdx.find((c) => c.kind === kind && c.title.toLowerCase() === name.toLowerCase());
  if (dup) {
    setStatus('error', t('Карточка «{0}» уже есть', dup.title));
    return;
  }
  busy = true;
  try {
    await flush();
    const after = indexIn(kind, lastSelected[kind]) >= 0 ? lastSelected[kind] : null;
    const res = await api.addItem(kind, after);
    project = await api.renameItem(kind, res.id, name);
    expandSection(kind);
    refreshLists();
    await refreshIndex();
    setStatus('ok', t(kind === 'place' ? 'Создано место «{0}»' : kind === 'item' ? 'Создан предмет «{0}»' : 'Создан персонаж «{0}»', name));
  } catch (err) {
    showError(err.message);
  } finally {
    busy = false;
  }
}

// Какой звук соответствует клавише. Сочетания с Cmd/Ctrl/Option и стрелки звука не дают.
function playKeySound(e, force) {
  if (document.body.classList.contains('mob') && !MOB.kbd) return; // Android: клавиши звучат только при подключённой клавиатуре
  if ((!force && !editor.isEditable) || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if (e.key === 'Enter') sounds.play('enter');
  else if (e.key === 'Backspace' || e.key === 'Delete') sounds.play('backspace');
  else if (e.key === ' ') sounds.play('space');
  else if (e.key.length === 1) sounds.play('key');
}

function getMarkdown() {
  const doc = editor && editor.state && editor.state.doc;
  if (doc) {
    const cached = mdDocCache.get(doc);
    if (cached !== undefined) return cached;
  }
  const md = editor.storage.markdown.getMarkdown();
  if (doc) mdDocCache.set(doc, md);
  return md;
}

// Подставляет текст главы так, чтобы он не считался правкой и не попадал в историю отмены.
// keepView: тот же документ перечитан с диска (синхронизация, замена по проекту): положение листа и курсор остаются на месте,
// иначе каждое такое обновление выбрасывало бы читателя в начало главы.
/**
 * Только что открыли документ: у «Машинки» сверху пустая половина окна, и начало текста стояло бы посреди листа.
 * Прокручиваем эту пустоту, чтобы текст начинался сверху; по центру строка встанет, когда начнут печатать.
 * Вызывать, когда лист уже показан: у скрытого листа прокручивать нечего.
 */
function startPaperAtTop() {
  if (typeof twOn !== 'function' || !twOn()) return;
  const area = $('#paper-area');
  followCaret = false;
  updateTwPad(); // отступ сверху считается от высоты окна; пока лист был скрыт, он остался нулевым
  twTarget = Math.max(0, (parseFloat(getComputedStyle(area).paddingTop) || 0) - 18);
  area.scrollTop = twTarget;
}

function setEditorContent(markdown, editable, keepView) {
  const area = $('#paper-area');
  const top = area.scrollTop;
  const sel = keepView ? editor.state.selection : null;
  loading = true;
  try {
    editor
      .chain()
      .command(({ tr }) => {
        tr.setMeta('addToHistory', false);
        return true;
      })
      .setContent(markdown, false)
      .run();
    editor.setEditable(editable, false);
    if (sel) editor.commands.setTextSelection({ from: sel.from, to: sel.to }); // за пределы нового текста не выйдет
  } finally {
    loading = false;
  }
  // setContent(…, false) не вызывает onUpdate: без этого смена главы не отменяла бы запрос прежней главы
  // и не запускала бы разбор новой (состояние тени оставалось бы от предыдущего документа).
  if (window.__styleShadowReady) scheduleStyleShadow();
  if (!keepView && typeof hideAnalysisPop === 'function') hideAnalysisPop();
  if (!keepView && typeof checker !== 'undefined' && checker && typeof checker.clear === 'function') checker.clear();
  if (typeof renderTense === 'function') renderTense();
  if (typeof renderRhythm === 'function') renderRhythm();
  area.scrollTop = keepView ? top : 0;
  if (keepView) twTarget = area.scrollTop; // «Машинка» не должна потом доезжать до старой цели

  updateToolbar();
  updateCounts(false); // новый текст: пересчёт без сигнала о цели
}

