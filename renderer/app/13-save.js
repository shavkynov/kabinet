// ---------- сохранение ----------

// Состояние сохранения для строки внизу справа: что не записалось и когда записали в последний раз.
// Ключи: doc, note, meta, pane2, cmt. Записывает сначала устройство, облако догоняет позже (см. 38-dock.js).
const SAVE = { failed: new Set(), lastWriteAt: 0 };
const DOCK = { cloud: null, timer: null, project: null }; // облачная часть — в 38-dock.js
function noteSaved(key) {
  SAVE.failed.delete(key);
  SAVE.lastWriteAt = Date.now();
  refreshSaveState();
}
function noteSaveFailed(key) {
  SAVE.failed.add(key);
  refreshSaveState();
}

function setStatus(kind, text) {
  const el = $('#status');
  clearTimeout(statusTimer);
  el.textContent = text;
  el.className = kind === 'error' ? 'error' : 'show';
  if (kind !== 'error') {
    statusTimer = setTimeout(() => { el.className = ''; }, 1600);
  }
}

// Что записать в файл: текст редактора (главы, заметки) или JSON карточки.
function snapshot(kind) {
  return isTextKind(kind) ? getMarkdown() : cardView.toJSON();
}

let saveIdle = 0;
const cancelIdle = (id) => (typeof cancelIdleCallback === 'function' ? cancelIdleCallback(id) : clearTimeout(id));

function markDirty() {
  const alreadyDirty = dirty && dirtyId === currentId && dirtyKind === currentKind && SAVE.failed.size === 0 && !failedWrite;
  dirty = true;
  dirtyId = currentId;
  dirtyKind = currentKind;
  if (!alreadyDirty) refreshSaveState();
  clearTimeout(saveTimer);
  if (saveIdle) { cancelIdle(saveIdle); saveIdle = 0; }
  const huge = typeof editor !== 'undefined' && editor && editor.state && editor.state.doc && editor.state.doc.content.size > 80000;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (huge && typeof requestIdleCallback === 'function') {
      saveIdle = requestIdleCallback(() => { saveIdle = 0; flush(); }, { timeout: 1200 });
    } else {
      flush();
    }
  }, huge ? 2500 : SAVE_DELAY_MS);
}

// Возвращает false, если текст открытого документа записать не удалось: переходить к другому документу или закрывать проект нельзя.
async function flush() {
  refreshCommentAnchors();
  if (typeof flushKv === 'function') flushKv();
  const results = [];
  results.push(await flushDoc());
  results.push(await flushNote());
  results.push(await flushComments());
  results.push(await flushChapMeta());
  results.push(await flushPane2());
  return results.every((saved) => saved === true)
    && !dirty && !noteDirty && !cmtDirty && !cmDirty && !p2.dirty && !failedWrite;
}

// Запись, которая не удалась (диск, права, закрытая папка). Повторяется с тем же текстом и в тот же документ,
// даже если на экране уже другая глава: иначе её текст ушёл бы в файл прежней.
let failedWrite = null; // { id, kind, text }

async function writeDocJob(job) {
  try {
    const res = job.kind === 'chapter' ? await api.writeChapter(job.id, job.text) : await api.writeItem(job.kind, job.id, job.text);
    if (failedWrite === job) failedWrite = null;
    noteSaved('doc');
    noteSyncConflict(res);
    if (job.kind !== 'chapter') refreshIndex(); // имена и краткая справка могли измениться
    return true;
  } catch (err) {
    failedWrite = job;
    if (job.id === currentId && job.kind === currentKind) dirty = true; // на экране тот же документ: повторим уже с новым текстом
    noteSaveFailed('doc');
    setStatus('error', 'Не удалось сохранить! Повтор через 3 с…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 3000);
    console.error('save failed:', err);
    return false;
  }
}

async function flushDoc() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (saveIdle) { cancelIdle(saveIdle); saveIdle = 0; }
  if (failedWrite) {
    const newer = dirty && dirtyId === failedWrite.id && dirtyKind === failedWrite.kind;
    if (newer) failedWrite = null; // на экране тот же документ с более свежим текстом
    else if (!(await writeDocJob(failedWrite))) return false;
  }
  if (!dirty || !dirtyId) return true;
  const job = { id: dirtyId, kind: dirtyKind, text: snapshot(dirtyKind) };
  dirty = false;
  return writeDocJob(job);
}

// При закрытии окна ждать ответа нельзя, поэтому пишем синхронно.
window.addEventListener('beforeunload', () => {
  if (window.__TAURI__) return; // Tauri уже дождался подтверждённого асинхронного сохранения.
  if (p2.dirty && p2.id) {
    try {
      api.writeDocSync('chapter', p2.id, pane2Markdown());
      p2.dirty = false;
    } catch (err) {
      console.error('final pane2 save failed:', err);
    }
  }
  if (cmtDirty && cmtChapter) {
    try {
      refreshCommentAnchors();
      api.writeDocSync('chaptermeta', cmtChapter, JSON.stringify({ comments: cmtList }));
      cmtDirty = false;
    } catch (err) {
      console.error('final comments save failed:', err);
    }
  }
  if (cmDirty && cmId) {
    try {
      api.writeDocSync('chaptermeta', cmId, JSON.stringify(chapMetaValue()));
      cmDirty = false;
    } catch (err) {
      console.error('final chapter meta save failed:', err);
    }
  }
  if (noteDirty && noteId) {
    try {
      api.writeDocSync('note', noteId, noteMarkdown());
      noteDirty = false;
    } catch (err) {
      console.error('final note save failed:', err);
    }
  }
  if (failedWrite && !(dirty && dirtyId === failedWrite.id && dirtyKind === failedWrite.kind)) {
    try {
      api.writeDocSync(failedWrite.kind, failedWrite.id, failedWrite.text);
      failedWrite = null;
    } catch (err) {
      console.error('final save of failed write failed:', err);
    }
  }
  if (dirty && dirtyId) {
    try {
      api.writeDocSync(dirtyKind, dirtyId, snapshot(dirtyKind));
      dirty = false;
    } catch (err) {
      console.error('final save failed:', err);
    }
  }
});
window.addEventListener('blur', () => { flush(); });

let savingNow = false;
let saveFlashTimer = null;
async function saveNow() {
  if (!project || savingNow) return;
  savingNow = true;
  const btn = $('#btnSave');
  if (btn) btn.classList.add('saving');
  let ok = false;
  try {
    ok = await flush();
  } finally {
    savingNow = false;
    if (btn) btn.classList.remove('saving');
  }
  if (ok) {
    SAVE.lastWriteAt = Date.now();
    refreshSaveState();
    if (btn) {
      btn.classList.remove('saved');
      void btn.offsetWidth;
      btn.classList.add('saved');
      clearTimeout(saveFlashTimer);
      saveFlashTimer = setTimeout(() => btn.classList.remove('saved'), 800);
    }
    if (document.body.classList.contains('focus-mode') || document.body.classList.contains('mob')) {
      setStatus('ok', t('Сохранено'));
    }
  }
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyS' && project) {
      e.preventDefault();
      saveNow();
    }
  }, true);
}


// Последний обмен с облаком перед выходом. Раньше на выходе обмен просто останавливался: правка, сохранённая
// за секунды до закрытия, оставалась только на этом компьютере и до следующего запуска на нём не попадала на
// другие устройства. Теперь выход ждёт обмен (не дольше CLOUD_CLOSE_WAIT_MS), а если облако не ответило,
// закрытие отменяется с понятным сообщением; повторное закрытие в течение CLOUD_CLOSE_SKIP_MS выходит без отправки
// (нет сети, облако недоступно): текст при этом уже записан на компьютере и уйдёт при следующем запуске.
const CLOUD_CLOSE_WAIT_MS = 20000;
const CLOUD_CLOSE_SKIP_MS = 120000;
let cloudCloseSkipUntil = 0;

function cloudCloseText(source, ...args) {
  return typeof t === 'function' ? t(source, ...args) : source.replace(/\{(\d+)\}/g, (_, i) => args[Number(i)]);
}

function cloudCloseFailure(reason) {
  let why = String(reason || '').trim();
  if (typeof tdom === 'function') why = tdom(why);
  if (!/[.!?…]$/.test(why)) why += '.';
  const err = new Error(cloudCloseText('Текст сохранён на этом компьютере, но в облако не отправлен: {0} На других устройствах пока будет прежняя версия. Закройте окно ещё раз, чтобы выйти без отправки.', why));
  err.cloudPush = true;
  cloudCloseSkipUntil = Date.now() + CLOUD_CLOSE_SKIP_MS;
  return err;
}

async function pushToCloudBeforeClose() {
  if (typeof api.dav !== 'function') return true;
  if (Date.now() < cloudCloseSkipUntil) { cloudCloseSkipUntil = 0; return true; }
  let status;
  try { status = await api.dav('status'); } catch { return true; } // нет связи с облаком в настройках: нечего отправлять
  if (!status || !status.linked) return true;
  if (typeof setStatus === 'function') setStatus('ok', cloudCloseText('Отправляю правки в облако перед закрытием…'));
  const bar = typeof $ === 'function' ? $('#closeSyncBar') : null;
  const skipBtn = typeof $ === 'function' ? $('#closeSyncSkip') : null;
  const textEl = typeof $ === 'function' ? $('#closeSyncText') : null;
  if (textEl) textEl.textContent = cloudCloseText('Отправляю правки в облако перед закрытием…');
  if (bar) bar.hidden = false;
  let timer = 0;
  let onSkip = null;
  const racers = [
    api.dav('syncNow').then((value) => ({ value }), (error) => ({ error })),
    new Promise((resolve) => { timer = setTimeout(() => resolve({ timeout: true }), CLOUD_CLOSE_WAIT_MS); }),
  ];
  if (skipBtn) {
    racers.push(new Promise((resolve) => {
      onSkip = () => resolve({ skippedByUser: true });
      skipBtn.addEventListener('click', onSkip, { once: true });
    }));
  }
  let outcome;
  try {
    outcome = await Promise.race(racers);
  } finally {
    clearTimeout(timer);
    if (skipBtn && onSkip) skipBtn.removeEventListener('click', onSkip);
    if (bar) bar.hidden = true;
  }
  if (outcome.skippedByUser) {
    Promise.resolve(api.dav('stopPass')).catch(() => {});
    return true;
  }
  if (outcome.timeout) {
    Promise.resolve(api.dav('stopPass')).catch(() => {}); // остановить обмен: новых записей он уже не сделает
    throw cloudCloseFailure(cloudCloseText('облако отвечает слишком долго.'));
  }
  if (outcome.error) throw cloudCloseFailure(String(outcome.error.message || outcome.error));
  const result = outcome.value || {};
  if (!result.linked) return true; // связь отключили, пока шло закрытие
  if (result.error) throw cloudCloseFailure(String(result.error));
  if (result.status === 'skipped') throw cloudCloseFailure(cloudCloseText('в это время шёл другой обмен.'));
  if (result.status === 'stopped') throw cloudCloseFailure(cloudCloseText('обмен был остановлен.'));
  return true; // «Был конфликт» не мешает закрытию: чужая версия лежит в папке «Конфликты»
}

if (typeof window !== 'undefined') {
  window.kabinetFlushAll = () => flush();
}

if (window.__TAURI__) {
  api.prepareClose = async () => {
    openToken += 1;
    p2.token += 1;
    noteToken += 1;
    cmToken += 1;
    const saved = await flush();
    if (saved !== true) return saved;
    if (typeof saveActiveChallengeOnClose === 'function') saveActiveChallengeOnClose();
    return pushToCloudBeforeClose();
  };
}
