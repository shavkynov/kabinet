// ---------- заметки: список слева, текст в правой панели ----------

let noteId = null;
let noteDirty = false;
let noteTimer = null;
let noteToken = 0;
let editorNote = null;
let noteLoading = false;
const noteMdCache = new WeakMap();

const NOTE_TOOLBAR = {
  bold: { active: () => editorNote.isActive('bold'), run: (c) => c.toggleBold() },
  italic: { active: () => editorNote.isActive('italic'), run: (c) => c.toggleItalic() },
  h1: { active: () => editorNote.isActive('heading', { level: 1 }), run: (c) => c.toggleHeading({ level: 1 }) },
  h2: { active: () => editorNote.isActive('heading', { level: 2 }), run: (c) => c.toggleHeading({ level: 2 }) },
  bullet: { active: () => editorNote.isActive('bulletList'), run: (c) => c.toggleBulletList() },
  ordered: { active: () => editorNote.isActive('orderedList'), run: (c) => c.toggleOrderedList() },
  quote: { active: () => editorNote.isActive('blockquote'), run: (c) => c.toggleBlockquote() },
  rule: { active: () => false, run: (c) => c.setHorizontalRule() },
};

function noteMarkdown() {
  if (!editorNote) return '';
  const doc = editorNote.state && editorNote.state.doc;
  if (doc) {
    const cached = noteMdCache.get(doc);
    if (cached !== undefined) return cached;
  }
  const md = editorNote.storage.markdown.getMarkdown();
  if (doc) noteMdCache.set(doc, md);
  return md;
}

function updateNoteToolbar() {
  const bar = $('#noteFmtBar');
  const box = $('#noteEditor');
  if (box && editorNote) box.classList.toggle('is-empty', editorNote.isEmpty);
  if (!bar || !editorNote) return;
  bar.classList.toggle('disabled', !editorNote.isEditable);
  bar.querySelectorAll('button[data-ncmd]').forEach((b) => {
    const def = NOTE_TOOLBAR[b.dataset.ncmd];
    b.classList.toggle('active', !!def && editorNote.isEditable && def.active());
  });
}

function initNoteEditor() {
  const box = $('#noteEditor');
  if (!box) return;
  box.dataset.placeholder = t('Начните писать заметку…');
  editorNote = new Editor({
    element: box,
    extensions: [
      StarterKit.configure({ paragraph: false, horizontalRule: false }),
      AlignParagraph,
      KabinetRule,
      NameLinks,
      SpellSkip,
      TypeAnim.configure({ isEnabled: () => settings.typeAnim }),
      HiddenMarks.configure({ getOptions: () => ({ on: settings.marks, spaces: settings.marksSpaces }) }),
      Typography.configure({ getOptions: () => ({ enabled: settings.typo, quotes: true, dashes: true, nbsp: settings.typoNbsp, autoCap: settings.autoCap, lang: LANG }) }),
      Markdown.configure({ html: false, tightLists: true, breaks: false, transformPastedText: true }),
    ],
    content: '',
    editable: false,
    editorProps: { handlePaste: handleOfficePaste, clipboardTextSerializer: clipboardText, handleDoubleClick: handleEditorDoubleClick },
    onUpdate: () => {
      updateNoteToolbar();
      if (noteLoading || !noteId) return;
      noteDirty = true;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(flushNote, SAVE_DELAY_MS);
    },
    onSelectionUpdate: updateNoteToolbar,
    onTransaction: ({ transaction: tr }) => {
      if (!tr || tr.docChanged || tr.selectionSet || tr.storedMarksSet) updateNoteToolbar();
    },
  });
  editorNote.view.dom.addEventListener('keydown', (e) => playKeySound(e, true));
  box.addEventListener('mousedown', (e) => {
    if (!noteId || !editorNote || !editorNote.isEditable) return;
    if (e.target.closest('.ProseMirror')) return;
    e.preventDefault();
    editorNote.commands.focus('end');
  });
  wireLinkHover({
    dom: editorNote.view.dom,
    pop: $('#linkPop'),
    scroller: box,
    getCard: (kind, id) => cardIdx.find((c) => c.kind === kind && c.id === id),
    getImageUrl,
    isEnabled: () => settings.links,
    onOpen: (kind, id) => openCardById(kind, id),
  });
  updateNoteToolbar();
  updateNoteTitle();
}

async function flushNote() {
  clearTimeout(noteTimer);
  noteTimer = null;
  if (!noteDirty || !noteId) return true;
  const id = noteId;
  const text = noteMarkdown();
  noteDirty = false;
  try {
    const res = await api.writeItem('note', id, text);
    noteSaved('note');
    noteSyncConflict(res);
    return true;
  } catch (err) {
    noteDirty = true;
    noteSaveFailed('note');
    setStatus('error', 'Не удалось сохранить заметку! Повтор через 3 с…');
    clearTimeout(noteTimer);
    noteTimer = setTimeout(flushNote, 3000);
    console.error('note save failed:', err);
    return false;
  }
}

function resetNote() {
  noteId = null;
  noteDirty = false;
  clearTimeout(noteTimer);
  const box = $('#noteEditor');
  if (editorNote) {
    noteLoading = true;
    try {
      editorNote.chain().command(({ tr }) => { tr.setMeta('addToHistory', false); return true; }).setContent('', false).run();
      editorNote.setEditable(false, false);
    } finally {
      noteLoading = false;
    }
  }
  if (box) box.classList.add('is-disabled');
  const styleBox = $('#noteStyleBox');
  if (styleBox) styleBox.hidden = true;
  if ($('#btnNoteFont')) $('#btnNoteFont').classList.remove('on');
  updateNoteToolbar();
  updateNoteTitle();
}

function updateNoteTitle() {
  const sec = document.querySelector('[data-sec="notetext"]');
  if (sec) sec.classList.toggle('has-note', !!noteId);
  const el = $('#noteTitle');
  if (!el) return;
  const it = noteId ? itemsOf('note').find((c) => c.id === noteId) : null;
  el.textContent = '';
  el.removeAttribute('title');
  if (!it) return;
  el.title = t('Двойной клик — переименовать заметку');
  el.append('· ');
  if (it.icon) {
    const ic = document.createElement('span');
    ic.className = 'ic-inline';
    renderIconEl(ic, it.icon);
    el.append(ic, ' ');
  }
  el.append(document.createTextNode(it.title));
}

async function openNote(id, { reveal = true } = {}) {
  if (id === noteId) {
    if (reveal) {
      if (!notesShown()) applyNotesHidden(false);
      expandSection('notetext');
    }
    return;
  }
  const token = ++noteToken;
  await flushNote();
  if (token !== noteToken) return;
  try {
    const text = await api.readItem('note', id);
    if (token !== noteToken) return;
    if (noteDirty) {
      await flushNote(); // пока читали, в прежней заметке успели напечатать
      if (token !== noteToken) return;
    }
    noteId = id;
    lastSelected.note = id;
    const it = itemsOf('note').find((c) => c.id === id);
    if (it && it.group && isNoteGroupCollapsed(it.group)) {
      setNoteGroupCollapsed(it.group, false);
      const grpEl = [...$('#noteList').querySelectorAll('.list-group')].find((g) => g.dataset.group === it.group);
      if (grpEl) grpEl.classList.remove('collapsed');
    }
    const box = $('#noteEditor');
    if (editorNote) {
      noteLoading = true;
      try {
        editorNote.chain().command(({ tr }) => { tr.setMeta('addToHistory', false); return true; }).setContent(text, false).run();
        editorNote.setEditable(true, false);
        if (typeof refreshMarks === 'function') refreshMarks(editorNote);
        if (typeof setNameLinks === 'function') setNameLinks(editorNote, settings.links ? cardIdx.filter((c) => kindEnabled(c.kind)) : []);
      } finally {
        noteLoading = false;
      }
    }
    if (box) {
      box.classList.remove('is-disabled');
      box.scrollTop = 0;
    }
    if (reveal) {
      if (!notesShown()) applyNotesHidden(false);
      expandSection('notetext');
    }
    updateNoteToolbar();
    updateNoteTitle();
    noteListCtl.updateSelection();
  } catch (err) {
    showError(err.message);
  }
}

const NOTE_GROUP_COLLAPSE_KEY = 'kabinet.noteGroupCollapsed';
function readNoteGroupCollapsed() {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTE_GROUP_COLLAPSE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function noteGroupKey(name) {
  return `${project ? project.name : ''}::${name}`;
}
function isNoteGroupCollapsed(name) {
  const map = readNoteGroupCollapsed();
  const k = noteGroupKey(name);
  return k in map ? !!map[k] : !!map[name];
}
function setNoteGroupCollapsed(name, collapsed) {
  const map = readNoteGroupCollapsed();
  const k = noteGroupKey(name);
  if (collapsed) map[k] = true;
  else { delete map[k]; delete map[name]; }
  try { localStorage.setItem(NOTE_GROUP_COLLAPSE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
}

function allNoteGroups() {
  const list = [...((project && project.noteGroups) || [])];
  for (const n of itemsOf('note')) {
    if (n.group && !list.includes(n.group)) list.push(n.group);
  }
  return list;
}

async function moveNoteToGroup(id, group) {
  try {
    project = await api.setItemGroup('note', id, group || null);
    if (group) setNoteGroupCollapsed(group, false);
    noteListCtl.render();
  } catch (err) {
    showError(err.message);
  }
}

async function createNoteGroupPrompt(assignNoteId = null) {
  const existing = new Set(allNoteGroups());
  let name = t('Новая группа');
  if (existing.has(name)) {
    let k = 2;
    while (existing.has(t('Новая группа {0}', k))) k += 1;
    name = t('Новая группа {0}', k);
  }
  try {
    project = await api.addNoteGroup(name);
    if (assignNoteId) project = await api.setItemGroup('note', assignNoteId, name);
    expandSection('note');
    setNoteGroupCollapsed(name, false);
    noteListCtl.render();
    noteListCtl.renameGroup(name);
  } catch (err) {
    showError(err.message);
  }
}

async function renameNoteGroupTo(oldName, newName) {
  const wasCollapsed = isNoteGroupCollapsed(oldName);
  project = await api.renameNoteGroup(oldName, newName);
  if (wasCollapsed) {
    setNoteGroupCollapsed(oldName, false);
    setNoteGroupCollapsed(newName, true);
  }
  noteListCtl.render();
}

async function deleteNoteGroupByName(name) {
  try {
    project = await api.deleteNoteGroup(name);
    setNoteGroupCollapsed(name, false);
    noteListCtl.render();
  } catch (err) {
    showError(err.message);
  }
}

function noteGroupMenu(groupName, x, y) {
  showMenu(x, y, [
    { label: 'Новая заметка в группе', onClick: () => addNote(groupName) },
    { label: 'Переименовать группу', onClick: () => noteListCtl.renameGroup(groupName) },
    { label: 'Расформировать группу', onClick: () => deleteNoteGroupByName(groupName) },
  ]);
}

function noteGroupSubmenu(item) {
  const groups = allNoteGroups();
  const entries = [
    { label: 'Без группы', checked: !item.group, onClick: () => moveNoteToGroup(item.id, null) },
  ];
  if (groups.length) entries.push({ separator: true });
  for (const g of groups) {
    entries.push({ label: g, raw: true, checked: item.group === g, onClick: () => moveNoteToGroup(item.id, g) });
  }
  entries.push({ separator: true }, { label: 'Новая группа…', onClick: () => createNoteGroupPrompt(item.id) });
  return entries;
}

async function addNote(group = undefined) {
  if (busy || !project) return;
  busy = true;
  try {
    await flushNote();
    const after = group !== undefined ? null : (indexIn('note', lastSelected.note) >= 0 ? lastSelected.note : null);
    const res = await api.addItem('note', after, group);
    project = res.project;
    expandSection('note');
    if (group) setNoteGroupCollapsed(group, false);
    noteListCtl.render();
    await openNote(res.id, { reveal: !document.body.classList.contains('m-dl') });
    noteListCtl.renameById(res.id);
  } catch (err) {
    showError(err.message);
  } finally {
    busy = false;
  }
}

async function deleteNote(id) {
  if (!id || busy || !project) return;
  busy = true;
  try {
    const idx = indexIn('note', id);
    await flushNote();
    const updated = await api.deleteItem('note', id);
    if (!updated) return;
    project = updated;
    if (lastSelected.note === id) lastSelected.note = null;
    const wasOpen = noteId === id;
    if (wasOpen) resetNote();
    noteListCtl.render();
    if (wasOpen) {
      const list = itemsOf('note');
      const next = list[Math.min(idx, list.length - 1)];
      if (next) await openNote(next.id);
    }
  } catch (err) {
    showError(err.message);
  } finally {
    busy = false;
  }
}

function selectNoteRelative(delta) {
  const listEl = $('#noteList');
  const visibleIds = listEl
    ? [...listEl.querySelectorAll('.ch')].filter((r) => !r.closest('.list-group.collapsed')).map((r) => r.dataset.id)
    : itemsOf('note').map((n) => n.id);
  const ids = visibleIds.length ? visibleIds : itemsOf('note').map((n) => n.id);
  if (!ids.length) return;
  const base = noteId || lastSelected.note;
  const i = base ? ids.indexOf(base) : -1;
  const nextId = ids[Math.max(0, Math.min(ids.length - 1, i + delta))];
  if (nextId) openNote(nextId);
}

function wireNotes() {
  const noteBar = $('#noteFmtBar');
  if (noteBar) {
    noteBar.addEventListener('mousedown', (e) => e.preventDefault());
    noteBar.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-ncmd]');
      if (!btn || !editorNote || !editorNote.isEditable) return;
      const def = NOTE_TOOLBAR[btn.dataset.ncmd];
      if (def) def.run(editorNote.chain().focus()).run();
    });
  }
  const btnNoteFont = $('#btnNoteFont');
  if (btnNoteFont) {
    btnNoteFont.addEventListener('click', (e) => {
      e.stopPropagation();
      const styleBox = $('#noteStyleBox');
      if (!styleBox) return;
      const open = styleBox.hidden;
      styleBox.hidden = !open;
      btnNoteFont.classList.toggle('on', open);
      if (open) updateNoteToolbar();
    });
  }
  const btnCloseNote = $('#btnCloseNote');
  if (btnCloseNote) {
    btnCloseNote.addEventListener('click', async (e) => {
      e.stopPropagation();
      await flushNote();
      resetNote();
      noteListCtl.updateSelection();
    });
  }
  const titleEl = $('#noteTitle');
  if (titleEl) {
    titleEl.addEventListener('contextmenu', (e) => {
      if (!noteId) return;
      const it = itemsOf('note').find((c) => c.id === noteId);
      if (!it) return;
      e.preventDefault();
      e.stopPropagation();
      cardMenu(it, e.clientX, e.clientY, 'note');
    });
  }
  bindDoubleActivate(titleEl, () => {
    if (!noteId) return;
    const it = itemsOf('note').find((c) => c.id === noteId);
    if (!it) return;
    startInlineEdit(titleEl, {
      value: it.title,
      maxLength: 200,
      onCommit: async (val, viaEnter) => {
        if (val && val !== it.title) {
          try {
            await renameDoc('note', it.id, val);
            noteListCtl.render();
          } catch (err) {
            showError(err.message);
          }
        }
        updateNoteTitle();
        if (viaEnter && editorNote && editorNote.isEditable) editorNote.commands.focus('end');
      },
    });
  }, () => !!noteId);

  // ширина правой панели
  const root = document.documentElement;
  try {
    const w = Number(localStorage.getItem('kabinet.notesW'));
    if (w) root.style.setProperty('--notes-w', `${Math.max(200, Math.min(560, w))}px`);
  } catch { /* ignore */ }
  const notesResizer = $('#notesResizer');
  notesResizer.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // Панель скрыта: полоска у края возвращает её; пока курсор не ушёл левее порога скрытия, панель не прячется снова.
    const edge = () => window.innerWidth - 110;
    let armed = !document.body.classList.contains('notes-hidden');
    if (!armed) applyNotesHidden(false);
    document.body.classList.add('resizing');
    const bar = $('#notesbar');
    const startW = root.style.getPropertyValue('--notes-w'); // ширина до перетаскивания: к ней панель вернётся, если её скрыли
    let w = 0;
    let collapse = false; // потянули почти до правого края: на отпускании панель скроется
    const onMove = (ev) => {
      if (!armed) { if (ev.clientX > edge()) return; armed = true; }
      collapse = ev.clientX > edge();
      if (collapse) {
        bar.style.opacity = '.45'; // подсказка: сейчас панель скроется
      } else {
        bar.style.opacity = '';
        w = Math.max(200, Math.min(560, Math.round(window.innerWidth - ev.clientX)));
        root.style.setProperty('--notes-w', `${w}px`);
      }
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('resizing');
      bar.style.opacity = '';
      if (collapse) {
        if (startW) root.style.setProperty('--notes-w', startW); else root.style.removeProperty('--notes-w');
        applyNotesHidden(true);
      } else if (w) { try { localStorage.setItem('kabinet.notesW', String(w)); } catch { /* ignore */ } }
      setTimeout(updateTwPad, 0);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
  // двойной клик по границе скрывает панель
  notesResizer.addEventListener('dblclick', () => applyNotesHidden(true));
}

function applyNotesHidden(hidden) {
  if (document.body.classList.contains('m-dr')) { setDrawer('r', !hidden); return; } // Android: панель выезжает поверх листа
  document.body.classList.toggle('notes-hidden', hidden);
  if (!document.body.classList.contains('narrow')) {
    try { localStorage.setItem('kabinet.notesHidden', hidden ? '1' : '0'); } catch { /* ignore */ }
  }
  refreshBar();
  setTimeout(() => { updateTwPad(); layoutGoal(); }, 0);
}

function focusDocFrom(kind) {
  if (currentKind !== kind || !currentId) return false;
  if (isTextKind(kind)) editor.commands.focus('start');
  else cardView.focusFirst();
  return true;
}

function makeCardList(kind, selector) {
  return createList({
    el: $(selector),
    numbered: false,
    getItems: () => itemsOf(kind),
    getSelectedId: () => (currentKind === kind ? currentId : null),
    renderIcon: renderIconEl,
    onOpen: (id) => openDoc(kind, id),
    onAdd: () => addDoc(kind),
    onDelete: () => deleteDoc(kind, currentKind === kind ? currentId : null),
    onRename: (id, title) => renameDoc(kind, id, title),
    onReorder: (id, to) => reorderDoc(kind, id, to),
    onContext: (item, x, y) => cardMenu(item, x, y, kind),
    badge: (item) => kind === 'character' && cardIdx.some((c) => c.kind === kind && c.id === item.id && c.protagonist),
    badgeTitle: t('Протагонист'),
    onSelectRelative: (d) => selectRelative(kind, d),
    onTab: () => focusDocFrom(kind),
    onError: (err) => showError(err.message),
  });
}

function wireLists() {
  chapterListCtl = createList({
    el: $('#chapterList'),
    numbered: true,
    showNumbers: () => !project || project.mode !== 'stories', // у рассказов нумерация не нужна
    getItems: () => itemsOf('chapter'),
    getSelectedId: () => (currentKind === 'chapter' ? currentId : null),
    markerColor: (m) => MARKER_COLORS[m] || '',
    onOpen: (id) => openDoc('chapter', id),
    onAdd: () => addDoc('chapter'),
    onDelete: () => deleteDoc('chapter', currentKind === 'chapter' ? currentId : null),
    onRename: (id, title) => renameDoc('chapter', id, title),
    onReorder: (id, to) => reorderDoc('chapter', id, to),
    onContext: chapterMenu,
    onSelectRelative: (d) => selectRelative('chapter', d),
    onTab: () => focusDocFrom('chapter'),
    onError: (err) => showError(err.message),
  });

  characterListCtl = makeCardList('character', '#characterList');
  placeListCtl = makeCardList('place', '#placeList');
  itemListCtl = makeCardList('item', '#itemList');

  trashListCtl = createList({
    el: $('#trashList'),
    numbered: false,
    reorderable: false,
    renameable: false,
    getItems: () => itemsOf('trash'),
    getSelectedId: () => trashSel,
    isSelected: (id) => trashPicked.has(id) || id === trashSel,
    isPicked: (id) => trashPicked.has(id),
    onOpen: (id) => {
      if (trashPicked.size > 0) {
        toggleTrashPick(id);
        return;
      }
      trashSel = id;
      trashListCtl.updateSelection();
      if (document.body.classList.contains('mob')) {
        const item = itemsOf('trash').find((x) => x.id === id);
        const row = [...$('#trashList').querySelectorAll('.ch')].find((r) => r.dataset.id === id);
        if (item && row) {
          const r = row.getBoundingClientRect();
          trashMenu(item, r.left + 16, r.bottom);
        }
      }
    },
    onAdd: () => restoreFromTrash(trashTargetsFor(null)),
    onDelete: () => purgeFromTrash(trashTargetsFor(null)),
    onRename: () => Promise.resolve(),
    onReorder: () => Promise.resolve(),
    onContext: trashMenu,
    onEscape: () => {
      if (!trashPicked.size && !trashSel) return false;
      trashPicked.clear();
      trashSel = null;
      trashListCtl.updateSelection();
      return true;
    },
    onSelectRelative: (d) => {
      const list = itemsOf('trash');
      if (!list.length) return;
      const i = list.findIndex((c) => c.id === trashSel);
      trashSel = list[Math.max(0, Math.min(list.length - 1, i + d))].id;
      trashListCtl.updateSelection();
    },
    onTab: () => false,
    onError: (err) => showError(err.message),
  });

  noteListCtl = createList({
    el: $('#noteList'),
    numbered: false,
    getItems: () => itemsOf('note'),
    getSelectedId: () => noteId,
    renderIcon: renderIconEl,
    getGroups: allNoteGroups,
    isGroupCollapsed: isNoteGroupCollapsed,
    onToggleGroup: setNoteGroupCollapsed,
    onAddInGroup: (groupName) => addNote(groupName),
    addInGroupTitle: t('Новая заметка в группе'),
    emptyGroupText: t('Пусто — перетащите заметку или нажмите «+»'),
    onRenameGroup: renameNoteGroupTo,
    onGroupContext: noteGroupMenu,
    onMoveToGroup: moveNoteToGroup,
    ungroupedLabel: t('Без группы'),
    onOpen: (id) => openNote(id),
    onAdd: () => addNote(),
    onDelete: () => deleteNote(noteId),
    onRename: (id, title) => renameDoc('note', id, title),
    onAfterRename: (id) => {
      if (noteId === id && editorNote && editorNote.isEditable) {
        if (!notesShown()) applyNotesHidden(false);
        expandSection('notetext');
        editorNote.commands.focus('end');
        return true;
      }
      return false;
    },
    onReorder: (id, to) => reorderDoc('note', id, to),
    onContext: (item, x, y) => cardMenu(item, x, y, 'note'),
    onSelectRelative: (d) => selectNoteRelative(d),
    onTab: () => {
      if (!noteId || !editorNote) return false;
      editorNote.commands.focus('start');
      return true;
    },
    onError: (err) => showError(err.message),
  });

  cardView = createCardView({
    root: $('#cardView'),
    onChange: () => {
      if (loading || !currentId || isTextKind(currentKind)) return;
      markDirty();
    },
    onTitle: async (title) => {
      try {
        await renameDoc(currentKind, currentId, title);
        listCtl(currentKind).render();
      } catch (err) {
        showError(err.message);
        const item = itemsOf(currentKind).find((c) => c.id === currentId);
        if (item) cardView.setTitle(item.title);
      }
    },
    onAddField: (rect) => {
      const tpl = (project.templates && project.templates[currentKind]) || [];
      const have = new Set(cardView.fieldNames().map((n) => n.toLowerCase()));
      const missing = tpl.filter((n) => !have.has(n.toLowerCase()));
      const entries = missing.map((n) => ({ label: n, onClick: () => cardView.addField(n) }));
      if (entries.length) entries.push({ separator: true });
      entries.push({
        label: 'Своё поле…',
        onClick: async () => {
          const name = await askText('Название поля');
          if (name) cardView.addField(name);
        },
      });
      showMenu(rect.left, rect.bottom + 4, entries);
    },
    onKey: (e) => playKeySound(e, true),
    onOpenChapter: (id) => openDoc('chapter', id),
    onProtagonist: async () => { await flush(); loadMentions(); },
    onCommit: async () => { await flush(); loadMentions(); },
    getImageUrl,
    onPickImage: async () => {
      try {
        return await api.pickImage();
      } catch (err) {
        showError(err.message);
        return null;
      }
    },
  });

  $('#addChapter').addEventListener('click', () => addDoc('chapter'));
  $('#addNoteGroup').addEventListener('click', () => createNoteGroupPrompt());
  $('#addNote').addEventListener('click', () => addNote());
  wireNotes();
  // правый клик по заголовку «Заметки»: создать группу
  document.querySelector('[data-sec="note"] .sec-head').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      { label: 'Новая заметка', onClick: () => addNote() },
      { label: 'Новая группа…', onClick: () => createNoteGroupPrompt() },
    ]);
  });
  // На компьютере кнопки нет: правая панель прячется и возвращается границей. Кнопка осталась только на Android.
  if (document.body.classList.contains('mob')) $('#btnNotes').addEventListener('click', () => applyNotesHidden(notesShown()));
  else $('#btnNotes').remove();
  try {
    if (localStorage.getItem('kabinet.notesHidden') === '1') document.body.classList.add('notes-hidden');
  } catch { /* ignore */ }
  $('#addCharacter').addEventListener('click', () => addDoc('character'));
  $('#addPlace').addEventListener('click', () => addDoc('place'));
  $('#addItem').addEventListener('click', () => addDoc('item'));
  $('#btnEmptyTrash').addEventListener('click', emptyTrashAll);
  document.querySelector('[data-sec="trash"] .sec-head').addEventListener('contextmenu', (e) => {
    if (!project || !(project.trash || []).length) return;
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [{ label: 'Очистить корзину…', onClick: emptyTrashAll }]);
  });
  // правый клик по заголовку «Персонажи» / «Места»: шаблон карточки
  for (const kind of ['character', 'place']) {
    document.querySelector(`[data-sec="${kind}"] .sec-head`).addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showMenu(e.clientX, e.clientY, [{ label: 'Шаблон карточки…', onClick: () => openTemplates(kind) }]);
    });
  }
  wireTemplates();
  wireSections();
}
