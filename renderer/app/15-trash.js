// ---------- корзина ----------

function trashEntry(tid) {
  return (project && project.trash ? project.trash : []).find((e) => e.tid === tid) || null;
}

async function restoreFromTrash(tid) {
  const e = trashEntry(tid);
  if (!e || busy) return;
  busy = true;
  try {
    await flush();
    const res = await api.restoreTrash(tid);
    project = res.project;
    trashSel = null;
    if (res.kind === 'chapter') { chapterWords.set(res.id, 0); chapterChars.set(res.id, 0); refreshTotals(); }
    else refreshIndex();
    expandSection(res.kind);
    refreshLists();
    setStatus('ok', t('«{0}» возвращено', e.title));
    if (res.kind === 'note') await openNote(res.id);
    else await openDoc(res.kind, res.id);
  } catch (err) {
    showError(err.message);
  } finally {
    busy = false;
  }
}

async function purgeFromTrash(tid) {
  const entry = trashEntry(tid);
  if (!tid || !entry || busy) return;
  if (typeof askConfirm === 'function' && !(typeof document !== 'undefined' && document.body && document.body.classList.contains('mob'))) {
    if (!(await askConfirm(t('Удалить «{0}» навсегда? Это нельзя отменить.', entry.title), t('Удалить навсегда')))) return;
  }
  busy = true;
  try {
    const updated = await api.purgeTrash(tid);
    if (!updated) return;
    project = updated;
    if (trashSel === tid) trashSel = null;
    refreshLists();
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
    refreshLists();
  } catch (err) {
    showError(err.message);
  } finally {
    busy = false;
  }
}

function trashMenu(item, x, y) {
  showMenu(x, y, [
    { label: 'Вернуть', onClick: () => restoreFromTrash(item.id) },
    { label: 'Удалить навсегда…', onClick: () => purgeFromTrash(item.id) },
    { separator: true },
    { label: 'Очистить корзину…', onClick: emptyTrashAll },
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

