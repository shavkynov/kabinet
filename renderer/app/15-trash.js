// ---------- корзина ----------

function trashEntry(tid) {
  return (project && project.trash ? project.trash : []).find((e) => e.tid === tid) || null;
}

const pickedSet = () => (typeof trashPicked !== 'undefined' ? trashPicked : null);

function trashTargetsFor(tid) {
  const all = (project && project.trash) || [];
  const picked = pickedSet();
  if (tid && picked && picked.has(tid) && picked.size > 1) {
    return all.map((e) => e.tid).filter((id) => picked.has(id));
  }
  if (tid) return [tid];
  if (picked && picked.size > 0) return all.map((e) => e.tid).filter((id) => picked.has(id));
  return trashSel ? [trashSel] : [];
}

async function restoreFromTrash(tidOrIds) {
  const ids = (Array.isArray(tidOrIds) ? tidOrIds : [tidOrIds]).filter(Boolean);
  const entries = ids.map((id) => trashEntry(id)).filter(Boolean);
  if (!entries.length || busy) return;
  busy = true;
  try {
    await flush();
    const picked = pickedSet();
    let last = null;
    for (const e of entries) {
      const res = await api.restoreTrash(e.tid);
      project = res.project;
      if (picked) picked.delete(e.tid);
      if (res.kind === 'chapter') { chapterWords.set(res.id, 0); chapterChars.set(res.id, 0); }
      expandSection(res.kind);
      last = res;
    }
    trashSel = null;
    refreshTotals();
    refreshIndex();
    refreshLists();
    if (!(project.trash || []).length && typeof setSection === 'function') setSection('trash', false);
    if (entries.length === 1) setStatus('ok', t('«{0}» возвращено', entries[0].title));
    else setStatus('ok', t('Восстановлено записей: {0}', entries.length));
    if (last) {
      if (last.kind === 'note') await openNote(last.id);
      else await openDoc(last.kind, last.id);
    }
  } catch (err) {
    showError(err.message);
  } finally {
    busy = false;
  }
}

async function purgeFromTrash(tidOrIds) {
  const ids = (Array.isArray(tidOrIds) ? tidOrIds : [tidOrIds]).filter(Boolean);
  const entries = ids.map((id) => trashEntry(id)).filter(Boolean);
  if (!entries.length || busy) return;
  if (typeof askConfirm === 'function' && !(typeof document !== 'undefined' && document.body && document.body.classList.contains('mob'))) {
    const msg = entries.length === 1
      ? t('Удалить «{0}» навсегда? Это нельзя отменить.', entries[0].title)
      : t('Удалить выбранные записи ({0}) навсегда? Это нельзя отменить.', entries.length);
    if (!(await askConfirm(msg, t('Удалить')))) return;
  }
  busy = true;
  try {
    const picked = pickedSet();
    for (const e of entries) {
      const updated = await api.purgeTrash(e.tid);
      if (updated) project = updated;
      if (picked) picked.delete(e.tid);
      if (trashSel === e.tid) trashSel = null;
    }
    refreshLists();
    if (!(project && project.trash && project.trash.length) && typeof setSection === 'function') setSection('trash', false);
  } catch (err) {
    showError(err.message);
  } finally {
    busy = false;
  }
}

async function emptyTrashAll() {
  if (busy || !project || !(project.trash || []).length) return;
  if (typeof askConfirm === 'function' && !(typeof document !== 'undefined' && document.body && document.body.classList.contains('mob'))) {
    if (!(await askConfirm(t('Очистить корзину? Всё, что в ней лежит, будет удалено навсегда. Это нельзя отменить.'), t('Очистить')))) return;
  }
  busy = true;
  try {
    const updated = await api.emptyTrash();
    if (!updated) return;
    project = updated;
    trashSel = null;
    const picked = pickedSet();
    if (picked) picked.clear();
    refreshLists();
    if (typeof setSection === 'function') setSection('trash', false);
  } catch (err) {
    showError(err.message);
  } finally {
    busy = false;
  }
}

function toggleTrashPick(tid) {
  if (!trashEntry(tid)) return;
  const picked = pickedSet();
  if (picked) {
    if (picked.has(tid)) picked.delete(tid);
    else picked.add(tid);
    trashSel = picked.has(tid) ? tid : ([...picked].at(-1) || null);
  } else {
    trashSel = tid;
  }
  trashListCtl.updateSelection();
  $('#trashList').focus();
}

function trashMenu(item, x, y) {
  const picked = pickedSet();
  const ids = trashTargetsFor(item.id);
  showMenu(x, y, [
    { label: 'Восстановить', onClick: () => restoreFromTrash(ids) },
    { label: 'Выбрать', checked: !!(picked && picked.has(item.id)), onClick: () => toggleTrashPick(item.id) },
    { label: 'Удалить', onClick: () => purgeFromTrash(ids) },
  ]);
}

function cardMenu(item, x, y, kind) {
  if (kind === 'trash') { trashMenu(item, x, y); return; }
  const ctl = listCtl(kind);
  const entries = [
    iconGridEntry(kind, item),
    { separator: true },
    ...reorderMenuEntries(kind, item),
  ];
  if (kind === 'note' && typeof noteGroupSubmenu === 'function') {
    entries.push({ label: 'Группа', submenu: noteGroupSubmenu(item) });
  }
  entries.push(
    { separator: true },
    { label: 'Переименовать', onClick: () => ctl.renameById(item.id) },
    { label: 'Переместить в Корзину', onClick: () => (kind === 'note' ? deleteNote(item.id) : deleteDoc(kind, item.id)) },
  );
  showMenu(x, y, entries);
}

