// ---------- экраны ----------

function showScreen(name) {
  $('#start').hidden = name !== 'start';
  $('#workspace').hidden = name !== 'workspace';
  document.title = name === 'workspace' && project ? t('{0} — Кабинет', project.name) : t('Кабинет');
  syncWindowChrome();
}

async function showStart() {
  if (typeof exitChallengeQuiet === 'function') exitChallengeQuiet();
  if (typeof closeStreakPop === 'function') closeStreakPop();
  document.body.classList.remove('focus-mode');
  closeSettings();
  applyAmbient();
  refreshGoalUI();
  showScreen('start');
  await renderRecents();
}

// Строка «синхронизация» в списке недавних проектов (Android): куда проект уходит и как давно обновлялся.
function recentSyncLine(sync) {
  if (!sync) return null;
  const line = document.createElement('div');
  const failed = !!sync.error;
  line.className = `recent-sync ${failed ? 'err' : (sync.lastSync ? 'ok' : 'none')}`;
  const dot = document.createElement('i');
  const text = document.createElement('span');
  text.setAttribute('translate', 'no');
  const where = `${sync.cloud ? t('Облако') : t('Папка')}${sync.name ? `: ${sync.name}` : ''}`;
  let state;
  if (failed) state = t('ошибка синхронизации');
  else if (sync.lastSync) state = t('обновлено {0}', new Date(sync.lastSync).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
  else state = t('ещё не синхронизировался');
  text.textContent = `${where} · ${state}`;
  if (failed) line.title = sync.error;
  line.append(dot, text);
  return line;
}

async function renderRecents() {
  let items = [];
  try {
    items = await api.listRecents();
  } catch (err) {
    showError(err.message);
  }
  const ul = $('#recentList');
  ul.textContent = '';
  $('#noRecent').hidden = items.length > 0;
  if ($('#btnSampleProject')) $('#btnSampleProject').hidden = items.length > 0;

  for (const it of items) {
    const li = document.createElement('li');
    li.className = 'recent' + (it.exists ? '' : ' missing');

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'recent-main';
    const name = document.createElement('div');
    name.className = 'recent-name';
    name.setAttribute('translate', 'no');
    name.textContent = it.name || it.path;
    const where = document.createElement('div');
    where.className = 'recent-path';
    where.setAttribute('translate', 'no');
    where.textContent = it.exists ? it.path : `${it.path} (папка не найдена)`;
    const date = document.createElement('div');
    date.className = 'recent-date';
    date.textContent = it.lastOpened
      ? new Date(it.lastOpened).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' })
      : '';
    main.append(name, where, date);
    const sync = recentSyncLine(it.sync);
    if (sync) main.append(sync);
    main.addEventListener('click', () => openRecent(it));

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'recent-remove';
    rm.textContent = '×';
    rm.title = 'Убрать из списка (файлы проекта не удаляются)';
    rm.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await api.removeRecent(it.path);
      } catch (err) {
        showError(err.message);
      }
      renderRecents();
    });

    li.append(main, rm);
    ul.append(li);
  }
}

async function openRecent(it) {
  if (!it.exists) {
    showError(`Папка проекта не найдена:\n${it.path}\n\nВозможно, её переместили или отключён диск.`);
    return;
  }
  try {
    const proj = await api.openRecent(it.path);
    if (proj) enterProject(proj);
  } catch (err) {
    showError(err.message);
  }
}

async function openProjectFromDialog() {
  if (typeof confirmAbortChallengeIfActive === 'function' && !(await confirmAbortChallengeIfActive())) return;
  if (!(await flush())) return;
  try {
    const proj = await api.openProjectDialog();
    if (proj) enterProject(proj);
  } catch (err) {
    showError(err.message);
  }
}

function askNewProject(mode) {
  const dlg = $('#nameDialog');
  const input = $('#projectNameInput');
  dlg.dataset.mode = mode === 'stories' ? 'stories' : 'novel'; // тип проекта уже выбран карточкой
  input.value = '';
  dlg.returnValue = '';
  dlg.showModal();
  input.focus();
}

function askRenameProject() {
  if (!project) return;
  const dlg = $('#renameProjectDialog');
  const input = $('#renameProjectInput');
  input.value = project.name;
  dlg.returnValue = '';
  dlg.showModal();
  input.focus();
  input.select();
}

async function renameProjectTo(name) {
  if (!project || !name || name === project.name) return;
  if (!(await flush())) return;
  const old = project.name;
  try {
    const proj = await api.renameProject(name);
    // «слов за сегодня» ведётся по названию: переносим счётчик на новое имя
    try {
      const t = readToday();
      if (t.by[old] != null) { t.by[proj.name] = (Number(t.by[proj.name]) || 0) + Number(t.by[old]); delete t.by[old]; localStorage.setItem('kabinet.today', JSON.stringify(t)); }
    } catch { /* счётчик начнётся заново */ }
    try {
      const k = 'kabinet.noteGroupCollapsed';
      const ng = JSON.parse(localStorage.getItem(k) || '{}');
      if (ng && typeof ng === 'object') {
        const oldPre = `${old}::`;
        let moved = false;
        for (const key of Object.keys(ng)) {
          if (key.startsWith(oldPre)) {
            ng[`${proj.name}::${key.slice(oldPre.length)}`] = ng[key];
            delete ng[key];
            moved = true;
          }
        }
        if (moved) localStorage.setItem(k, JSON.stringify(ng));
      }
    } catch { /* ignore */ }
    try {
      const lc = JSON.parse(localStorage.getItem(LAST_CHAPTER_KEY) || '{}');
      if (lc && typeof lc === 'object' && typeof lc[old] === 'string') {
        const chId = lc[old];
        delete lc[old];
        localStorage.setItem(LAST_CHAPTER_KEY, JSON.stringify(rememberChapter(lc, proj.name, chId)));
      }
    } catch { /* ignore */ }
    if (typeof renameTrackedProject === 'function' && typeof wordTracker !== 'undefined') renameTrackedProject(wordTracker, old, proj.name);
    project = proj;
    $('#projectName').textContent = proj.name;
    document.title = t('{0} — Кабинет', proj.name);
    syncWindowChrome();
    setStatus('ok', t('Проект переименован.'));
  } catch (err) {
    showError(err.message);
  }
}

async function createProjectFromName(name, mode) {
  if (!(await flush())) return;
  try {
    const proj = await api.createProject(name, mode);
    if (proj) enterProject(proj);
  } catch (err) {
    showError(err.message);
  }
}

async function leaveProject() {
  if (typeof confirmAbortChallengeIfActive === 'function' && !(await confirmAbortChallengeIfActive())) return;
  if (!(await flush())) { setStatus('error', 'Не удалось сохранить главу. Проект не закрыт, текст остался на экране'); return; }
  if (typeof exitChallengeQuiet === 'function') exitChallengeQuiet();
  if (typeof closeStreakPop === 'function') closeStreakPop();
  try {
    await api.closeProject();
  } catch (err) {
    showError(err.message);
  }
  project = null;
  if (typeof imageCache !== 'undefined') imageCache.clear();
  if (typeof closeSearch === 'function') closeSearch(false);
  renderSkip();
  currentId = null;
  currentKind = null;
  applyMode('novel');
  resetNote();
  clearChapMeta();
  resetPane2();
  await showStart();
}

const LAST_CHAPTER_KEY = 'kabinet.lastChapter';
function lastChapterOf(name) {
  try {
    const map = JSON.parse(localStorage.getItem(LAST_CHAPTER_KEY) || '{}');
    return map && typeof map[name] === 'string' ? map[name] : null;
  } catch { return null; }
}
function rememberLastChapter(name, id) {
  try {
    const map = JSON.parse(localStorage.getItem(LAST_CHAPTER_KEY) || '{}');
    localStorage.setItem(LAST_CHAPTER_KEY, JSON.stringify(rememberChapter(map, name, id)));
  } catch { /* хранилище недоступно: просто не запомним */ }
}

function enterProject(proj) {
  project = proj;
  if (typeof imageCache !== 'undefined') imageCache.clear();
  renderSkip();
  applyMode(proj.mode);
  currentId = null;
  currentKind = null;
  dirty = false;
  dirtyId = null;
  dirtyKind = null;
  for (const k of Object.keys(lastSelected)) lastSelected[k] = null;
  trashSel = null;
  trashPicked.clear();
  closeMenu();
  closeSettings();
  applyAmbient();
  resetNote();
  clearChapMeta();
  resetPane2();
  chapterWords.clear();
  chapterChars.clear();
  projReached = false;
  closeBoard();
  closeProjPop();
  if (typeof closeStreakPop === 'function') closeStreakPop();
  if (typeof refreshStreakBadge === 'function') refreshStreakBadge();
  cardIdx = [];
  refreshIndex();
  refreshTotals();
  lastWords = null;
  $('#projectName').setAttribute('translate', 'no');
  $('#projectName').textContent = proj.name;
  showScreen('workspace');
  refreshSaveState();
  refreshLists();
  const lastId = lastChapterOf(proj.name);
  const target = startTarget(settings.startScreen, proj.chapters, lastId);
  const under = target && target.board ? startTarget('last', proj.chapters, lastId) : target;
  if (under && under.chapterId) {
    openDoc('chapter', under.chapterId);
  } else {
    showNothing();
  }
  if (target && target.board) openBoard();
  if (proj && proj.newerVersion) {
    setStatus('ok', t('Проект создан в более новой версии Кабинета. Новые поля будут бережно сохранены.'));
  }
  $('#chapterList').focus();
  layoutGoal();
}


// Заголовок окна — название проекта, а цвет под ним (полоса заголовка в macOS, в том числе при полном экране) — цвет листа.
function syncWindowChrome() {
  try {
    const w = window.__TAURI__ && window.__TAURI__.window && window.__TAURI__.window.getCurrentWindow();
    if (!w) return;
    w.setTitle(project && !$('#workspace').hidden ? project.name : t('Кабинет')).catch(() => {});
    const m = /rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)/.exec(getComputedStyle($('#stage')).backgroundColor || '');
    if (m && w.setBackgroundColor) w.setBackgroundColor([Number(m[1]), Number(m[2]), Number(m[3]), 255]).catch(() => {});
  } catch { /* вне Tauri заголовка окна нет */ }
}
