// ---------- «Синхронизация…»: проект в облаке или сетевой папке (WebDAV) ----------
// Окно ведёт по шагам: сервис → логин и пароль → папка → готово. Запросы к серверу выполняет главный процесс
// (api.dav('…')), пароль окну не отдаётся: после входа остаётся только номер сеанса.

function davEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function davBtn(text, onClick, cls = 'secondary') {
  const b = davEl('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function davShow(...nodes) {
  const body = $('#syncBody');
  delete $('#syncDialog').dataset.home; // «закрыть щелчком снаружи» включает только главная страница (davHome)
  body.textContent = '';
  body.append(...nodes);
  const first = body.querySelector('input, button.primary');
  if (first) first.focus();
}

function davClose() {
  const dlg = $('#syncDialog');
  if (dlg.open) dlg.close();
}

let conflictsWired = false;
let conflictsSelected = null;
let conflictsCurrentText = '';

async function renderConflictsList(selectName = null) {
  const listEl = $('#conflictsList');
  const emptyEl = $('#conflictsEmpty');
  const layoutEl = $('#conflictsLayout');
  const previewEl = $('#conflictsPreview');
  const metaEl = $('#conflictsMeta');
  const btnCopy = $('#conflictsCopy');
  const btnDel = $('#conflictsDelete');
  const btnRestore = $('#conflictsRestore');
  const btnOpenFolder = $('#conflictsOpenFolder');
  const isMob = !!(typeof document !== 'undefined' && document.body && document.body.classList.contains('mob'));
  if (btnOpenFolder) btnOpenFolder.hidden = isMob || !api.dav;

  let files = [];
  try { files = await api.listConflicts(); } catch (e) { showError(e.message); return; }
  listEl.textContent = '';
  conflictsSelected = null;
  conflictsCurrentText = '';
  previewEl.value = '';
  metaEl.textContent = '';

  const has = Array.isArray(files) && files.length > 0;
  emptyEl.hidden = has;
  layoutEl.hidden = !has;
  btnCopy.disabled = true;
  btnDel.disabled = true;
  btnRestore.disabled = true;
  if (!has) return;

  const pick = async (name) => {
    conflictsSelected = name;
    for (const b of listEl.querySelectorAll('.conflict-item')) {
      b.classList.toggle('active', b.dataset.name === name);
    }
    metaEl.textContent = name;
    previewEl.value = '';
    btnCopy.disabled = true;
    btnDel.disabled = false;
    btnRestore.disabled = true;
    try {
      const data = await api.readConflict(name);
      if (conflictsSelected !== name) return;
      conflictsCurrentText = (data && data.text) || '';
      previewEl.value = conflictsCurrentText;
      btnCopy.disabled = !conflictsCurrentText;
      btnRestore.disabled = !(data && data.isMarkdown);
    } catch (e) {
      if (conflictsSelected === name) showError(e.message);
    }
  };

  for (const f of files) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'conflict-item';
    b.dataset.name = f;
    b.setAttribute('translate', 'no');
    b.textContent = f;
    b.addEventListener('click', () => { pick(f); });
    listEl.append(b);
  }
  const initial = (selectName && files.includes(selectName)) ? selectName : files[0];
  await pick(initial);
}

async function openConflictsDialog() {
  if (!project || typeof api.listConflicts !== 'function') return;
  const dlg = $('#conflictsDialog');
  if (!dlg) return;
  if (!conflictsWired) {
    conflictsWired = true;
    $('#conflictsClose').addEventListener('click', () => { if (dlg.open) dlg.close(); });
    $('#conflictsOpenFolder').addEventListener('click', () => {
      api.dav('openConflicts').catch((e) => showError(e.message));
    });
    $('#conflictsCopy').addEventListener('click', async () => {
      if (!conflictsCurrentText) return;
      try {
        await navigator.clipboard.writeText(conflictsCurrentText);
        setStatus('ok', t('Текст скопирован.'));
      } catch (e) { showError(e.message); }
    });
    $('#conflictsDelete').addEventListener('click', async () => {
      if (!conflictsSelected) return;
      const target = conflictsSelected;
      if (!(await askConfirm(t('Удалить копию «{0}»?', target), t('Удалить')))) return;
      try {
        await api.deleteConflict(target);
        await renderConflictsList();
      } catch (e) { showError(e.message); }
    });
    $('#conflictsRestore').addEventListener('click', async () => {
      if (!conflictsSelected) return;
      const target = conflictsSelected;
      try {
        await flush();
        const res = await api.restoreConflict(target);
        if (dlg.open) dlg.close();
        if (res && res.project) {
          enterProject(res.project);
          if (res.id) await openDoc('chapter', res.id);
          setStatus('ok', t('Версия добавлена отдельной главой в конец проекта.'));
        }
      } catch (e) { showError(e.message); }
    });
  }
  if (!dlg.open) dlg.showModal();
  await renderConflictsList();
}

function davFail(box, err) {
  box.textContent = tdom(String((err && err.message) || err));
  box.hidden = false;
}

async function openSyncDialog(mode) {
  const dlg = $('#syncDialog');
  if (!dlg.open) dlg.showModal();
  if (mode === 'open') { DAV.mode = 'open'; await davStepService(); return; }
  await davHome();
}

// ----- главная страница -----
async function davHome() {
  let st = { linked: false };
  try { st = await api.dav('status'); } catch { /* покажем как «не подключено» */ }
  const head = davEl('div', 'sync-head');
  const x = davBtn('×', davClose, 'sync-x');
  x.setAttribute('aria-label', t('Закрыть'));
  x.title = t('Закрыть');
  head.append(davEl('h2', '', t('Синхронизация')), x);
  const nodes = [head];
  const actions = davEl('div', 'dialog-actions');
  if (st.linked) {
    nodes.push(davEl('p', 'sync-line', t('Проект синхронизируется с «{0}», папка {1}.', st.label, st.root)));
    let line = t('Ещё не обновлялось.');
    if (st.error) line = t('Ошибка: {0}', tdom(st.error));
    else if (st.busy) line = t('Идёт обмен…');
    else if (st.lastSync) line = t('Обновлено: {0}', new Date(st.lastSync).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }));
    const status = davEl('p', st.error ? 'sync-line err' : 'sync-line muted', line);
    nodes.push(status);
    if (st.conflict) nodes.push(davEl('p', 'hint', t('Был конфликт: чужая версия текста лежит в папке «Конфликты» проекта.')));
    if (st.foreignLock && st.foreignLock.device) {
      nodes.push(davEl('p', 'sync-line err', t('Проект, похоже, открыт на другом устройстве: {0}', st.foreignLock.device)));
    }
    nodes.push(davEl('p', 'hint', t('Правки уходят в облако сами через несколько секунд после изменения. Чужие подтягиваются раз в полминуты.')));
    if (project && typeof api.listConflicts === 'function') {
      actions.append(davBtn(t('Конфликты синхронизации…'), () => { davClose(); openConflictsDialog(); }));
    }
    actions.append(
      davBtn(t('Как это работает'), () => api.dav('info').catch((e) => showError(e.message))),
      davBtn(t('Отключить'), async () => {
        if (!(await askConfirm(t('Отключить синхронизацию? Файлы в облаке и на компьютере останутся, они просто перестанут обновляться.'), t('Отключить')))) return;
        try { await flush(); await api.dav('detach'); setStatus('ok', t('Синхронизация отключена')); davClose(); } catch (e) { showError(e.message); }
      }),
      davBtn(t('Синхронизировать сейчас'), async (ev) => {
        ev.target.disabled = true;
        try { await flush(); await api.dav('syncNow'); } catch (e) { showError(e.message); }
        await davHome();
      }, 'primary'),
    );
  } else {
    nodes.push(davEl('p', 'sync-line', project
      ? t('Проект лежит только на этом компьютере. Его копию можно хранить в облаке (Яндекс Диск, Mail.ru, Nextcloud и другие) и открывать на телефоне и других компьютерах.')
      : t('Проект, который лежит в облаке, можно открыть здесь: он скопируется на этот компьютер и будет синхронизироваться.')));
    nodes.push(davEl('p', 'hint', t('Нужны логин и пароль приложения от облака: подсказка появится на следующем шаге.')));
    if (project && typeof api.listConflicts === 'function') {
      actions.append(davBtn(t('Конфликты синхронизации…'), () => { davClose(); openConflictsDialog(); }));
    }
    actions.append(
      davBtn(t('Как это работает'), () => api.dav('info').catch((e) => showError(e.message))),
      davBtn(t('Закрыть'), davClose),
      davBtn(t('Открыть из облака…'), () => { DAV.mode = 'open'; davStepService(); }),
    );
    if (project) actions.append(davBtn(t('Подключить облако…'), () => { DAV.mode = 'link'; davStepService(); }, 'primary'));
  }
  nodes.push(actions);
  davShow(...nodes);
  $('#syncDialog').dataset.home = '1';
}

// Щелчок за пределами окна закрывает только главную страницу (статус): на шагах с логином и паролем окно
// не закрывается случайным щелчком, чтобы не потерять набранное.
function davBackdropClose(ev) {
  const dlg = $('#syncDialog');
  if (ev.target !== dlg || !dlg.dataset.home) return;
  const r = dlg.getBoundingClientRect();
  const outside = ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
  if (outside) davClose();
}

// F5 и пункт меню: проверяем состояние обмена, а не только успешный ответ IPC.
let davQuickBusy = false;
function davHasUnsavedChanges() {
  return dirty || !!failedWrite || noteDirty || cmtDirty || cmDirty || p2.dirty;
}
async function davQuickSync() {
  if (davQuickBusy) return;
  davQuickBusy = true;
  const activeProject = project;
  try {
    const st = await api.dav('status');
    if (project !== activeProject) return;
    if (!st || !st.linked) { await openSyncDialog(); return; }
    await flush();
    if (project !== activeProject) return;
    if (davHasUnsavedChanges()) {
      setStatus('error', t('Не удалось сохранить! Повтор через 3 с…'));
      return;
    }
    if (st.busy) { setStatus('ok', t('Идёт обмен…')); return; }
    const result = await api.dav('syncNow');
    if (project !== activeProject) return;
    if (!result || !result.linked) {
      setStatus('error', t('Проект не связан с сетевой папкой.'));
    } else if (result.status === 'stopped') {
      setStatus('ok', t('Обмен остановлен.'));
    } else if (result.status === 'skipped') {
      setStatus('ok', t('Обмен отложен: сейчас идёт другой обмен.'));
    } else if (result.error) {
      setStatus('error', t('Синхронизация: {0}', tdom(result.error)));
    } else if (result.busy) {
      setStatus('ok', t('Идёт обмен…'));
    } else if (result.conflict) {
      setStatus('error', t('Был конфликт: чужая версия текста лежит в папке «Конфликты» проекта.'));
    } else if (result.lastSync > 0 && !davHasUnsavedChanges()) {
      setStatus('ok', t('Синхронизировано'));
    } else if (!result.lastSync) {
      setStatus('error', t('Ещё не обновлялось.'));
    }
  } catch (e) {
    if (project === activeProject) showError(e.message);
  } finally {
    davQuickBusy = false;
  }
}

// ----- шаг 1: сервис -----
async function davStepService() {
  let presets = [];
  let saved = [];
  try {
    presets = await api.dav('presets');
    saved = await api.dav('saved');
  } catch (e) { showError(e.message); return; }
  const list = davEl('div', 'sync-list');
  for (const s of saved) {
    list.append(davBtn(`${s.label}: ${s.user}`, async () => {
      try {
        const r = await api.dav('useSaved', s.index);
        DAV.session = r.session;
        DAV.label = r.label;
        await davStepFolder('/');
      } catch (e) { showError(e.message); }
    }, 'sync-row primary'));
  }
  for (const p of presets) list.append(davBtn(saved.length ? `+ ${t(p.name)}` : t(p.name), () => davStepLogin(p), 'sync-row secondary'));
  davShow(
    davEl('h2', '', DAV.mode === 'open' ? t('Открыть проект из облака') : t('Где хранить проект?')),
    davEl('p', 'hint', saved.length ? t('Можно войти заново или выбрать уже сохранённый вход.') : t('Выберите облако или сервер.')),
    list,
    davEl('div', 'dialog-actions').appendChild(davBtn(t('Назад'), davHome)).parentNode,
  );
}

// ----- шаг 2: логин и пароль -----
function davStepLogin(preset) {
  const form = davEl('form', 'sync-form');
  const fields = {};
  const add = (key, label, type, ph) => {
    const wrap = davEl('label', '', label);
    const input = davEl('input');
    input.type = type;
    input.autocomplete = key === 'pass' ? 'current-password' : 'off';
    if (ph) input.placeholder = ph;
    wrap.append(input);
    form.append(wrap);
    fields[key] = input;
  };
  if (!preset.url) add('url', t('Адрес сервера'), 'text', 'https://…');
  add('user', t('Логин'), 'text');
  add('pass', t('Пароль приложения'), 'password');
  const err = davEl('p', 'sync-line err');
  err.hidden = true;
  const submit = davEl('button', 'primary', t('Войти'));
  submit.type = 'submit';
  const actions = davEl('div', 'dialog-actions');
  actions.append(davBtn(t('Назад'), davStepService), submit);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.hidden = true;
    if (!fields.user.value.trim() || !fields.pass.value) { davFail(err, new Error(t('Введите логин и пароль.'))); return; }
    submit.disabled = true;
    submit.textContent = t('Проверяю…');
    try {
      const r = await api.dav('login', { preset: preset.id, url: fields.url ? fields.url.value : '', user: fields.user.value.trim(), pass: fields.pass.value });
      DAV.session = r.session;
      DAV.label = r.label;
      await davStepFolder('/');
    } catch (e) {
      davFail(err, e);
      submit.disabled = false;
      submit.textContent = t('Войти');
    }
  });
  davShow(davEl('h2', '', t(preset.name)), davEl('p', 'hint', t(preset.hint)), form, err, actions);
  $('#syncBody').querySelector('input').focus();
  // кнопка «Войти» вне формы: связываем через form=
  const id = 'davForm';
  form.id = id;
  submit.setAttribute('form', id);
}

// ----- шаг 3: папка -----
async function davStepFolder(at) {
  let res;
  try {
    res = await api.dav('browse', DAV.session, at);
  } catch (e) {
    showError(e.message);
    await davStepService();
    return;
  }
  const here = res.path || '/';
  const nodes = [
    davEl('h2', '', DAV.mode === 'open' ? t('Где лежит проект?') : t('Выберите папку')),
    davEl('p', 'sync-line muted', t('{0}: {1}', DAV.label, here)),
  ];
  const err = davEl('p', 'sync-line err');
  err.hidden = true;
  const main = davEl('div', 'sync-main');
  if (DAV.mode === 'link' && here === '/') {
    const name = String((project && project.name) || t('Проект')).replace(/[\\/:*?"<>|]/g, '-');
    main.append(davBtn(t('Создать «Кабинет/{0}» (рекомендуется)', name), async () => {
      try {
        const root = await api.dav('mkdir', DAV.session, '/Кабинет', name);
        await davAttach(root, 'ask');
      } catch (e) { davFail(err, e); }
    }, 'sync-row primary'));
  }
  if (here !== '/') {
    if (DAV.mode === 'open') {
      if (res.hasProject === false) {
        if (res.folders && res.folders.length) {
          main.append(davEl('p', 'hint', t('Выберите папку нужного проекта ниже.')));
        } else {
          main.append(davEl('p', 'sync-line err', t('В этой облачной папке нет файла project.json. Если проект создан на телефоне, откройте его на телефоне, включите синхронизацию в меню и дождитесь окончания выгрузки.')));
        }
      } else {
        let targetInfo = null;
        try { targetInfo = await api.dav('defaultTarget', DAV.session, here); } catch { /* в тестах или старом окружении defaultTarget может отсутствовать */ }
        main.append(davBtn(t('Открыть проект из этой папки'), async () => {
          try { await davOpen(here, false); } catch (e) { davFail(err, e); }
        }, 'sync-row primary'));
        if (targetInfo && targetInfo.target) {
          main.append(davEl('p', 'hint', targetInfo.existing
            ? t('Уже скачано на этот компьютер: {0}', targetInfo.target)
            : t('Папка на этом компьютере создастся сама: {0}', targetInfo.target)));
          main.append(davBtn(t('Выбрать другое место на компьютере…'), async () => {
            try { await davOpen(here, true); } catch (e) { davFail(err, e); }
          }, 'sync-row secondary'));
        }
      }
    } else {
      main.append(davBtn(t('Сохранять проект в этой папке'), async () => {
        try { await davAttach(here, 'ask'); } catch (e) { davFail(err, e); }
      }, 'sync-row primary'));
    }
  }
  nodes.push(main);
  const list = davEl('div', 'sync-list');
  if (here !== '/') list.append(davBtn(`↑ ${t('На уровень выше')}`, () => davStepFolder(`/${here.split('/').filter(Boolean).slice(0, -1).join('/')}`), 'sync-row secondary'));
  for (const f of res.folders) list.append(davBtn(`📁 ${f.name}`, () => davStepFolder(f.path), 'sync-row secondary'));
  if (!res.folders.length) list.append(davEl('p', 'hint', t('Вложенных папок нет.')));
  nodes.push(list, err);
  const actions = davEl('div', 'dialog-actions');
  actions.append(davBtn(t('Назад'), davStepService));
  if (DAV.mode === 'link') {
    actions.append(davBtn(t('Новая папка…'), async () => {
      const name = await askText(t('Название папки'), 'Кабинет');
      if (!name) return;
      try { await davStepFolder(await api.dav('mkdir', DAV.session, here, name)); } catch (e) { davFail(err, e); }
    }));
  }
  nodes.push(actions);
  davShow(...nodes);
}

async function davAttach(root, mode) {
  await flush();
  const res = await api.dav('attach', DAV.session, root, mode);
  if (res.exists && !res.status) {
    davShow(
      davEl('h2', '', t('В этой папке уже есть проект')),
      davEl('p', 'sync-line', t('«Взять облако»: проект из папки станет основным, ваши локальные версии сохранятся в «Конфликты». «Выгрузить моё»: в папку уйдёт проект с этого компьютера, а то, что там лежало, сохранится в «Конфликты».')),
      (() => {
        const actions = davEl('div', 'dialog-actions');
        actions.append(
          davBtn(t('Назад'), () => davStepFolder('/')),
          davBtn(t('Выгрузить моё'), () => davAttach(root, 'replace').catch((e) => showError(e.message))),
          davBtn(t('Взять облако'), () => davAttach(root, 'cloud').catch((e) => showError(e.message)), 'primary'),
        );
        return actions;
      })(),
    );
    return;
  }
  davClose();
  setStatus('ok', t('Синхронизация включена'));
}

async function davOpen(root, pickCustom = false) {
  await flush();
  const proj = pickCustom
    ? await api.dav('open', DAV.session, root, true)
    : await api.dav('open', DAV.session, root);
  if (!proj) return; // отказались выбирать место на компьютере
  davClose();
  enterProject(proj);
}

function wireDav() {
  api.onOpenSync(() => openSyncDialog());
  if (api.onSyncNow) api.onSyncNow(() => davQuickSync()); // в Android-оболочке события нет
  $('#syncDialog').addEventListener('click', davBackdropClose);
  api.onDavEvent((e) => {
    if (!e) return;
    if (e.type === 'progress') {
      DOCK.progress = e.total > 0 ? { phase: e.phase, done: e.done, total: e.total } : null;
      if (DOCK.cloud && !DOCK.cloud.busy && e.total > 0) DOCK.cloud = { ...DOCK.cloud, busy: true };
      refreshCloudState();
      return;
    }
    if (e.type === 'conflict') setStatus('ok', t('Этот текст изменили на другом устройстве. Чужая версия сохранена в папке «Конфликты».'));
    else if (e.type === 'error' && e.message !== DAV.lastError) {
      DAV.lastError = e.message;
      setStatus('error', t('Синхронизация: {0}', tdom(e.message)));
    } else if (e.type === 'error') DAV.lastError = e.message;
  });
  $('#btnOpenCloud').addEventListener('click', () => {
    if (document.body.classList.contains('mob')) openCloudOnPhone();
    else openSyncDialog('open');
  });
}

// Android: проект из облака открывается мастером главного процесса (mobile/backend.js, канал folder:open): вход в Яндекс через
// браузер, выбор папки, копия на телефон. Окно «Синхронизация» с компьютера здесь не работает, поэтому свой путь.
let phoneCloudOpening = false;
async function openCloudOnPhone() {
  if (phoneCloudOpening) return;
  phoneCloudOpening = true;
  const button = $('#btnOpenCloud');
  const previous = button ? { text: button.textContent, disabled: button.disabled, busy: button.getAttribute('aria-busy') } : null;
  if (button) {
    button.disabled = true;
    button.textContent = t('Проверяю…');
    button.setAttribute('aria-busy', 'true');
  }
  try {
    // Даём браузеру отрисовать состояние до сохранения и сетевых обращений.
    await new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
      else setTimeout(resolve, 0);
    });
    await flush();
    const proj = await window.kabinetBackend.call('folder:open');
    if (proj) enterProject(proj); // null: отказались на любом шаге
  } catch (err) {
    showError(err.message);
  } finally {
    phoneCloudOpening = false;
    if (button) {
      button.textContent = previous.text;
      button.disabled = previous.disabled;
      if (previous.busy === null) button.removeAttribute('aria-busy');
      else button.setAttribute('aria-busy', previous.busy);
    }
  }
}
