'use strict';
// «Главный процесс» Кабинета для Android. Повторяет обработчики main.js (те же каналы и те же ответы),
// но работает внутри окна: файлы лежат в виртуальной ФС (mobile/shim/fs.js), диалоги и выдача файлов — через host.
//
// host (задаёт boot.js; в тестах подставляется заглушка):
//   confirm({ message, detail, buttons, cancelId })  → номер нажатой кнопки
//   choose({ title, message, options:[{label,value}], cancel }) → value или null
//   pickFiles({ accept, multiple })                  → [{ name, data: Uint8Array }]
//   deliver({ name, mime, data })                    → сохранить или отправить файл
//   openUrl(url)
//   zip(entries:[{path,data}]) → Uint8Array;  unzip(bytes) → [{path,data}]   (необязательно)
//   version, platform

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const project = require('../src/project');
const { createSampleProject } = require('../src/sample-project');
const recents = require('../src/recents');
const backup = require('../src/backup');
const searcher = require('../src/search');
const replacer = require('../src/replace');
const mentions = require('../src/mentions');
const stats = require('../src/stats');
const exporter = require('../src/export');
const importer = require('../src/import');
const { writeFileAtomic } = require('../src/fsutil');
const { safeName } = require('../src/syncguard');
const { withTimeout } = require('../src/net-retry');
const folderSync = require('../src/folder');
const cloud = require('../src/cloud');
const langcheck = require('../src/langcheck');
const offlineRules = require('../src/offline-rules');
const dict = require('../src/dict');
const i18n = require('../src/i18n');
const themes = require('../src/themes');
const searchEngines = require('../src/searchengines');

const { t, tdom } = i18n;

const ROOT = '/Кабинет';
const PROJECTS = `${ROOT}/Проекты`;
const APP = `${ROOT}/_app`;
const COPIES = `${ROOT}/Копии`;

const FONT_EXT = /\.(ttf|otf|ttc|woff2?)$/i;
const MAX_FONT_BYTES = 40 * 1024 * 1024;
const SOUND_SLOTS = [
  'ambient/rain', 'ambient/fire', 'ambient/wind', 'ambient/sea', 'ambient/hum',
  'keys/key', 'keys/space', 'keys/backspace', 'keys/enter',
];
const AUDIO_EXT = /\.(wav|mp3|ogg|m4a|aac)$/i;
const CHECK_DEFAULT = { consent: false, server: '', lang: 'ru', disabledRules: [], hiddenKinds: [], words: [] };
const strList = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 5000) : []);

function safeFolderName(name) {
  const n = String(name ?? '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/^\.+/, '')
    .trim()
    .replace(/[. ]+$/, '');
  if (!n) throw new Error('Введите название проекта.');
  return n.slice(0, 80);
}

function createBackend(host, { session } = {}) {
  const sess = session || { get: () => null, set: () => {} };
  let currentDir = sess.get('currentDir');
  if (currentDir && !fs.existsSync(path.join(currentDir, 'project.json'))) currentDir = null;
  const listeners = new Map();
  let checkCtl = null;

  fs.mkdirSync(PROJECTS, { recursive: true });
  fs.mkdirSync(APP, { recursive: true });

  const recentsFile = () => path.join(APP, 'recent-projects.json');
  const uiFile = () => path.join(APP, 'ui.json');
  const checkFile = () => path.join(APP, 'check.json');
  const fontsDir = () => path.join(APP, 'fonts');
  const userSoundsDir = () => path.join(APP, 'sounds');

  function loadUi() {
    try {
      const raw = JSON.parse(fs.readFileSync(uiFile(), 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch { return {}; }
  }
  const saveUi = (obj) => writeFileAtomic(uiFile(), JSON.stringify(obj, null, 2));
  i18n.setLang(loadUi().lang === 'en' ? 'en' : 'ru');

  function loadCheck() {
    const lang = loadUi().lang === 'en' ? 'en' : 'ru';
    try {
      const raw = JSON.parse(fs.readFileSync(checkFile(), 'utf8'));
      return { ...CHECK_DEFAULT, lang, ...(raw && typeof raw === 'object' ? raw : {}) };
    } catch { return { ...CHECK_DEFAULT, lang }; }
  }
  const saveCheck = (cfg) => writeFileAtomic(checkFile(), JSON.stringify(cfg, null, 2));

  function backupRoot(dir) {
    const key = crypto.createHash('sha1').update(dir).digest('hex').slice(0, 8);
    const name = path.basename(dir).replace(/[\\/:*?"<>|]/g, '-') || 'project';
    return path.join(COPIES, `${name}-${key}`);
  }

  // Копии лежат вне проекта; лимит общий для всех платформ — не более 30 копий на проект (src/backup.js).

  function autoBackup() {
    if (!currentDir) return null;
    // На Android не дублируем тяжёлые картинки/иконки в каждую из 30 копий внутри IndexedDB/RAM.
    try { return backup.makeBackup(currentDir, { root: backupRoot(currentDir), skipMedia: true }); } catch (err) {
      console.error('backup failed:', err);
      return null;
    }
  }

  const requireDir = () => {
    if (!currentDir) throw new Error('Проект не открыт.');
    return currentDir;
  };

  function setCurrent(dir) {
    currentDir = dir;
    sess.set('currentDir', dir);
  }

  async function leaveCurrentFolder() {
    if (currentDir) autoBackup();
    if (!folder.sync) return;
    try { await pushChanged(); } catch (err) { console.error('leave push:', err); }
    await releaseFolderLock();
    stopFolder();
  }

  async function openAt(dir, link) {
    if (typeof fs.hydratePrefix === 'function') await fs.hydratePrefix(dir);
    const proj = project.openProject(dir);
    if (currentDir) await leaveCurrentFolder();
    setCurrent(dir);
    await flushFs();
    if (typeof fs.evictExternalExcept === 'function') fs.evictExternalExcept(dir);
    recents.add(recentsFile(), { path: dir, name: proj.name });
    autoBackup();
    startFolder(dir, link || linkOf(dir));
    return proj;
  }

  // ---------- обычная папка (своя или облачная) ----------
  // Проект можно вести в папке, выбранной пользователем через системное окно: тогда его же можно
  // открыть на компьютере (и наоборот). Правила те же, что у компьютерной синхронизации:
  // правки с другого устройства подтягиваются, при спорной правке чужая версия уходит в «Конфликты».
  const PULL_MS = 15_000;
  const PUSH_MS = 1_500;
  const LOCK_MS = 60_000;
  const deviceId = () => host.device || 'Android';

  const linksFile = () => path.join(APP, 'folder-links.json');
  function loadLinks() {
    try {
      const raw = JSON.parse(fs.readFileSync(linksFile(), 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch { return {}; }
  }
  const saveLinks = (map) => { try { writeFileAtomic(linksFile(), JSON.stringify(map, null, 2)); } catch (err) { console.error('folder links:', err); } };

  const folder = { uri: null, name: '', sync: null, pending: new Set(), pushTimer: null, pullTimer: null, lockTimer: null, unwatch: null, lastSync: 0, lastError: '', busy: 0, conflict: false, retryTimer: null, soonTimer: null, failures: 0, savedAt: 0 };

  function linkOf(dir) { return dir ? loadLinks()[dir] || null : null; }
  function setLink(dir, link) {
    const map = loadLinks();
    if (link) map[dir] = link; else delete map[dir];
    saveLinks(map);
  }

  function stopFolder() {
    clearTimeout(folder.pushTimer);
    clearTimeout(folder.retryTimer);
    clearTimeout(folder.soonTimer);
    clearInterval(folder.pullTimer);
    clearInterval(folder.lockTimer);
    folder.pushTimer = folder.pullTimer = folder.lockTimer = folder.retryTimer = folder.soonTimer = null;
    folder.failures = 0;
    folder.lockPaused = false;
    if (folder.unwatch) { try { folder.unwatch(); } catch { /* подписка уже снята */ } folder.unwatch = null; }
    folder.pending.clear();
    folder.sync = null;
    folder.uri = null;
    folder.name = '';
    folder.lastError = '';
    folder.conflict = false;
  }

  const stateFileFor = (dir, uri) => path.join(APP,
    `folder-state-${crypto.createHash('sha1').update(`${dir}|${uri}`).digest('hex').slice(0, 12)}.json`);

  function startFolder(dir, link, { pull = true } = {}) {
    stopFolder();
    if (!link || !host.folder) return;
    folder.uri = link.uri;
    folder.name = link.name || '';
    folder.sync = folderSync.createFolderSync(dir, host.folder.adapter(link.uri), { stateFile: stateFileFor(dir, link.uri) });
    // любое изменение в проекте — повод выгрузить его в папку (в тестах Node такой подписки нет)
    if (typeof fs.onNodeChange === 'function') {
      folder.unwatch = fs.onNodeChange((rel) => {
        if (!folder.sync || !currentDir) return;
        const abs = String(rel);
        if (!abs.startsWith(`${currentDir}/`)) return;
        const relToProject = abs.slice(currentDir.length + 1);
        if (!folderSync.isSyncable(relToProject)) return;
        folder.pending.add(relToProject);
        clearTimeout(folder.pushTimer);
        folder.pushTimer = setTimeout(pushChanged, PUSH_MS);
      });
    }
    folder.pullTimer = setInterval(pullChanges, String(link.uri).startsWith('dav:') ? PULL_MS * 3 : PULL_MS); // по сети вычитка тяжелее: каждый обход — десяток запросов
    folder.pullTimer.unref?.();
    folder.lockTimer = setInterval(writeFolderLock, LOCK_MS);
    folder.lockTimer.unref?.();
    writeFolderLock();
    // «Заменить папку» сначала выгружает проект, а вычитка перед этим успела бы влить чужие главы.
    if (pull) pullChanges();
  }

  // Замок «проект открыт на другом устройстве» пишем сразу в внешнюю папку: на компьютере
  // его читает main.js. В локальном проекте замок не нужен, а в папке он и должен лежать.
  async function writeFolderLock() {
    if (!folder.uri || !host.folder || folder.lockPaused) return;
    try {
      const data = new TextEncoder().encode(JSON.stringify({ device: deviceId(), time: Date.now() }));
      await host.folder.adapter(folder.uri).write(cloud.LOCK_FILE, data);
    } catch (err) { console.error('folder lock:', err); }
  }

  /** Приложение ушло в фон: замок снимаем, чтобы закрытый телефон не выглядел «открытым» ещё три минуты. */
  async function pauseFolderLock() {
    folder.lockPaused = true;
    await releaseFolderLock();
  }
  /** Вернулись в приложение: замок снова пишется. */
  function resumeFolderLock() {
    folder.lockPaused = false;
    writeFolderLock();
  }

  async function releaseFolderLock() {
    if (!folder.uri || !host.folder) return;
    const adapter = host.folder.adapter(folder.uri);
    try {
      const bytes = await adapter.read(cloud.LOCK_FILE);
      if (!bytes) return;
      const raw = JSON.parse(new TextDecoder().decode(bytes));
      if (raw && raw.device === deviceId()) await adapter.remove(cloud.LOCK_FILE);
    } catch (err) { console.error('folder lock release:', err); }
  }

  // Результат обхода. Успех сбрасывает ошибку; сбой запоминается и повторяется чаще обычного (15 с, 30 с, 60 с, дальше раз в 2 минуты),
  // чтобы после временного обрыва связь восстанавливалась сама, не дожидаясь следующего обычного обхода.
  const PASS_MAX_MS = 4 * 60 * 1000;
  function passOk() {
    folder.lastSync = Date.now();
    folder.lastError = '';
    folder.failures = 0;
    clearTimeout(folder.retryTimer);
    folder.retryTimer = null;
    rememberSync();
  }
  function passFailed(err) {
    folder.lastError = String((err && err.message) || err);
    folder.failures += 1;
    rememberSync();
    clearTimeout(folder.retryTimer);
    const wait = Math.min(120_000, 15_000 * 2 ** Math.min(folder.failures - 1, 3));
    folder.retryTimer = setTimeout(() => { folder.retryTimer = null; pushChanged().then(() => pullChanges(true)); }, wait);
    folder.retryTimer.unref?.();
  }
  /** Сведения о последней синхронизации хранятся в связи проекта с папкой: их видно на стартовой странице. */
  function rememberSync() {
    const dir = currentDir;
    if (!dir) return;
    const link = linkOf(dir);
    if (!link) return;
    const now = Date.now();
    if (!folder.lastError && link.lastSync && now - folder.savedAt < 30_000 && !link.lastError) return;
    folder.savedAt = now;
    setLink(dir, { ...link, lastSync: folder.lastSync || link.lastSync || 0, lastError: folder.lastError || '' });
  }

  const flushFs = async () => {
    if (typeof fs.flush === 'function') {
      try { await fs.flush(); } catch { /* сохранится позже */ }
    }
  };

  /** Выгружаем то, что изменилось у нас. Конфликты и пришедшие правки — в интерфейс. */
  async function pushChanged() {
    folder.pushTimer = null;
    if (!folder.sync || !currentDir || !folder.pending.size) return;
    const rels = [...folder.pending];
    folder.pending.clear();
    folder.busy += 1;
    try {
      const res = await withTimeout(folder.sync.push(rels), PASS_MAX_MS, 'Синхронизация не отвечает.');
      passOk();
      if (res.conflicts.length) folder.conflict = true;
      if (res.conflicts.length) {
        notify(t('Этот текст изменили на другом устройстве. Чужая версия сохранена в папке «Конфликты».'));
      }
    } catch (err) {
      // выгрузка не удалась: файлы возвращаются в очередь, их заберёт следующий проход
      for (const r of rels) folder.pending.add(r);
      passFailed(err);
      console.error('folder push:', err);
      if (folder.failures === 1) notify(t('Не удалось сохранить в папку: {0}', folder.lastError));
    } finally {
      await flushFs();
      folder.busy -= 1;
    }
  }

  /** Вычитываем правки с другого устройства. Пришедшие файлы не считаем своими. */
  async function pullChanges(force) {
    if (!folder.sync || !currentDir) return;
    // Медленная связь: прошлый обход ещё идёт, новый не копим в очередь (иначе обходы накапливаются и «зависают»).
    if (folder.busy > 0 && !force) return;
    folder.busy += 1;
    try {
      const run = () => folder.sync.sync();
      const res = await withTimeout(fs.unmute ? fs.unmute(run) : run(), PASS_MAX_MS, 'Синхронизация не отвечает.');
      passOk();
      if (res.conflicts.length) folder.conflict = true;
      if (res.conflicts.length) {
        notify(t('Этот текст изменили на другом устройстве. Ваша версия сохранится, чужая уйдёт в папку «Конфликты».'));
      }
      const touched = [...new Set([...res.pulled, ...res.conflicts])];
      if (touched.length) emit('sync:changed', touched);
    } catch (err) {
      passFailed(err);
      console.error('folder pull:', err);
    } finally {
      await flushFs();
      folder.busy -= 1;
    }
  }

  /** Скоро выполнить обмен: приложение вернулось на экран или появилась сеть. */
  function syncSoon() {
    if (!folder.sync) return;
    clearTimeout(folder.soonTimer);
    folder.soonTimer = setTimeout(async () => {
      folder.soonTimer = null;
      await pushChanged();
      await pullChanges(true);
    }, 1500);
  }

  /** Немедленно выгрузить накопленное (уход приложения в фон). */
  function flushFolder() {
    clearTimeout(folder.pushTimer);
    return pushChanged();
  }

  /** Название проекта в выбранной папке; null — если проекта там нет. */
  async function remoteName(adapter, link) {
    let bytes = null;
    try { bytes = await adapter.read('project.json'); } catch { /* папка недоступна */ }
    if (!bytes) return null;
    try {
      const raw = JSON.parse(new TextDecoder().decode(bytes));
      if (raw && raw.name) return String(raw.name);
    } catch { /* читаем дальше */ }
    // project.json есть, но не читается: всё равно считаем, что проект там есть
    return link.name || 'Проект';
  }

  const notify = (message) => { if (host.notify) { try { host.notify(message); } catch { /* тост не критичен */ } } };

  function folderStatus() {
    return {
      linked: !!folder.sync,
      name: folder.name,
      uri: folder.uri,
      lastSync: folder.lastSync,
      error: folder.lastError,
      busy: folder.busy > 0 || folder.pending.size > 0,
      conflict: folder.conflict,
      available: !!host.folder,
    };
  }

  // ---------- каналы ----------

  const handlers = {};
  const handle = (channel, fn) => { handlers[channel] = fn; };

  const uniqueDir = (base) => {
    let dir = path.join(PROJECTS, base);
    for (let i = 2; fs.existsSync(dir); i += 1) dir = path.join(PROJECTS, `${base} ${i}`);
    return dir;
  };

  const projectList = () => {
    const out = [];
    for (const e of fs.readdirSync(PROJECTS, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const dir = path.join(PROJECTS, e.name);
      if (!fs.existsSync(path.join(dir, 'project.json'))) continue;
      let name = e.name;
      try { name = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')).name || name; } catch { /* имя папки */ }
      out.push({ dir, name });
    }
    return out;
  };

  // Проект из ZIP-копии: в архиве папка проекта или сразу файлы (project.json в корне).
  function importZipProject(bytes, fallbackName) {
    if (!host.unzip) throw new Error('Чтение ZIP здесь недоступно.');
    const entries = host.unzip(bytes).filter((e) => e.data && !e.path.endsWith('/'));
    const meta = entries.find((e) => /(^|\/)project\.json$/.test(e.path));
    if (!meta) throw new Error('В архиве нет файла project.json: это не копия проекта.');
    const prefix = meta.path.slice(0, meta.path.length - 'project.json'.length);
    let label = fallbackName;
    try { label = JSON.parse(Buffer.from(meta.data).toString('utf8')).name || label; } catch { /* имя файла */ }
    const dir = uniqueDir(safeFolderName(label || 'Проект'));
    for (const e of entries) {
      if (!e.path.startsWith(prefix)) continue;
      const rel = e.path.slice(prefix.length);
      if (!rel || rel.split('/').includes('..')) continue;
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), Buffer.from(e.data));
    }
    return dir;
  }

  // Для проектов, связанных с папкой или облаком, стартовая страница показывает, куда они синхронизируются и как давно.
  handle('recents:list', () => {
    const links = loadLinks();
    return recents.list(recentsFile()).map((it) => {
      const link = links[it.path];
      if (!link) return it;
      const live = !!folder.sync && currentDir === it.path;
      return { ...it, sync: {
        name: link.name || '',
        cloud: String(link.uri).startsWith('dav:'),
        lastSync: (live && folder.lastSync) || link.lastSync || 0,
        error: live ? folder.lastError : (link.lastError || ''),
      } };
    });
  });
  handle('recents:remove', (p) => { recents.remove(recentsFile(), String(p)); return true; });

  handle('project:create', async (name, mode) => {
    const dir = uniqueDir(safeFolderName(name));
    const proj = project.createProject(dir, String(name), { mode });
    await leaveCurrentFolder();
    setCurrent(dir);
    recents.add(recentsFile(), { path: dir, name: proj.name });
    return proj;
  });

  handle('project:createSample', async () => {
    const { dir, project: proj } = createSampleProject(PROJECTS, { lang: i18n.getLang() });
    await leaveCurrentFolder();
    setCurrent(dir);
    recents.add(recentsFile(), { path: dir, name: proj.name });
    return proj;
  });

  handle('project:openDialog', async () => {
    const list = projectList();
    const options = list.map((p) => ({ label: p.name, value: p.dir }));
    if (host.unzip) options.push({ label: t('Из ZIP-копии…'), value: '\0zip' });
    if (!options.length) throw new Error('Проектов пока нет. Создайте новый на стартовой странице.');
    const pick = await host.choose({ title: t('Открыть проект'), message: t('Выберите проект'), options, cancel: t('Отмена') });
    if (!pick) return null;
    if (pick === '\0zip') {
      const files = await host.pickFiles({ accept: '.zip,application/zip', multiple: false });
      if (!files.length) return null;
      return await openAt(importZipProject(files[0].data, files[0].name.replace(/\.zip$/i, '')));
    }
    return await openAt(pick);
  });

  handle('project:openRecent', async (p) => {
    const dir = String(p);
    if (!recents.has(recentsFile(), dir)) throw new Error('Этого проекта нет в списке недавних.');
    return await openAt(dir);
  });

  /** Автоматические копии открытого проекта, новые первыми. */
  const listCopies = () => (currentDir ? backup.listBackups(currentDir, backupRoot(currentDir)).reverse() : []);

  /** Копия становится новым отдельным проектом: открытый проект и сама копия не меняются. */
  function restoreCopy(stamp) {
    const dir = requireDir();
    const src = path.join(backupRoot(dir), String(stamp));
    if (!listCopies().includes(String(stamp))) throw new Error(t('Такой копии нет.'));
    const label = `${path.basename(dir)} (${t('копия')} ${String(stamp).slice(0, 16).replace(/-(\d\d)$/, ':$1')})`;
    const out = uniqueDir(safeFolderName(label));
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(src, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) { walk(r); continue; }
        if (e.name === '.sig') continue;
        fs.mkdirSync(path.dirname(path.join(out, r)), { recursive: true });
        fs.writeFileSync(path.join(out, r), fs.readFileSync(path.join(src, r)));
      }
    };
    walk('');
    let name = path.basename(out);
    try {
      const pj = path.join(out, 'project.json');
      const raw = JSON.parse(fs.readFileSync(pj, 'utf8'));
      raw.name = name;
      fs.writeFileSync(pj, JSON.stringify(raw, null, 2));
    } catch { /* название останется прежним */ }
    recents.add(recentsFile(), { path: out, name });
    return name;
  }

  handle('backup:now', () => autoBackup());
  // Папки копий на телефоне не видно, поэтому вместо «открыть папку» отдаём ZIP со всем проектом.
  handle('backup:openFolder', () => exportZip());
  handle('chapter:readMeta', (id) => project.readChapterMeta(requireDir(), id));
  handle('chapter:writeMeta', (id, data) => project.writeChapterMeta(requireDir(), id, data));
  handle('project:search', (query) => searcher.searchProject(requireDir(), query));
  handle('project:replace', (find, repl, dry) => {
    const dir = requireDir();
    if (!dry) backup.makeBackup(dir, { root: backupRoot(dir), skipMedia: true });
    return replacer.replaceProject(dir, find, repl, { dry: !!dry });
  });

  const EXPORT_FORMATS = [
    { label: 'Word (DOCX)', value: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    { label: 'RTF', value: 'rtf', mime: 'application/rtf' },
    { label: 'Markdown', value: 'md', mime: 'text/markdown' },
    { label: 'Обычный текст (TXT)', value: 'txt', mime: 'text/plain' },
    { label: 'HTML (в браузере: «Печать» → PDF)', value: 'html', mime: 'text/html' },
  ];

  handle('project:export', async (opts) => {
    const dir = requireDir();
    const exportOpts = { indent: !!(opts && opts.indent), chapterNumbers: !!(opts && opts.chapterNumbers === true) };
    const fmt = await host.choose({
      title: t('Экспорт проекта'),
      message: t('Формат файла'),
      options: EXPORT_FORMATS.map((f) => ({ label: f.label.startsWith('Обычный') || f.label.startsWith('HTML') ? t(f.label) : f.label, value: f.value })),
      cancel: t('Отмена'),
    });
    if (!fmt) return null;
    const def = EXPORT_FORMATS.find((f) => f.value === fmt);
    const out = exporter.buildExport(dir, fmt, i18n.getLang(), exportOpts);
    const data = typeof out === 'string' ? new TextEncoder().encode(out) : new Uint8Array(out);
    const name = `${path.basename(dir)}.${fmt}`;
    await host.deliver({ name, mime: def.mime, data });
    return name;
  });

  handle('project:import', async () => {
    const dir = requireDir();
    const picked = await host.pickFiles({ accept: '.docx,.rtf,.md,.markdown,.txt', multiple: true });
    if (!picked.length) return null;
    const items = [];
    const skipped = [];
    for (const f of picked.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      try {
        if (f.data.length > importer.MAX_FILE) throw new Error(t('Файл слишком большой для импорта (больше 30 МБ).'));
        items.push(...importer.parseFile(f.name, Buffer.from(f.data)));
      } catch (err) {
        skipped.push(`${f.name}: ${tdom(String(err.message)) || err.message}`);
      }
    }
    if (!items.length) throw new Error(skipped.join('\n') || t('В файлах нет текста.'));
    backup.makeBackup(dir, { root: backupRoot(dir), skipMedia: true });
    const out = project.importChapters(dir, items);
    return { project: out.project, ids: out.ids, skipped };
  });

  handle('chapter:export', async (chapterId, opts) => {
    const dir = requireDir();
    const view = project.openProject(dir);
    const chap = view.chapters.find((c) => c.id === chapterId);
    if (!chap) throw new Error(t('Глава не найдена в проекте.'));
    const exportOpts = { indent: !!(opts && opts.indent), chapterNumbers: !!(opts && opts.chapterNumbers === true) };
    const fmt = await host.choose({
      title: t('Экспорт главы'),
      message: t('Формат файла'),
      options: EXPORT_FORMATS.map((f) => ({ label: f.label.startsWith('Обычный') || f.label.startsWith('HTML') ? t(f.label) : f.label, value: f.value })),
      cancel: t('Отмена'),
    });
    if (!fmt) return null;
    const def = EXPORT_FORMATS.find((f) => f.value === fmt);
    const out = exporter.buildChapterExport(dir, chapterId, fmt, i18n.getLang(), exportOpts);
    const data = typeof out === 'string' ? new TextEncoder().encode(out) : new Uint8Array(out);
    const name = `${safeName(chap.title)}.${fmt}`;
    await host.deliver({ name, mime: def.mime, data });
    return name;
  });

  // Весь проект одним ZIP-файлом: надёжный способ сохранить или перенести работу.
  async function exportZip() {
    const dir = requireDir();
    if (!host.zip) throw new Error('Создание ZIP здесь недоступно.');
    const entries = [];
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r);
        else if (!e.name.endsWith('.tmp')) entries.push({ path: `${path.basename(dir)}/${r}`, data: new Uint8Array(fs.readFileSync(path.join(dir, r))) });
      }
    };
    walk('');
    const name = `${path.basename(dir)}.zip`;
    await host.deliver({ name, mime: 'application/zip', data: host.zip(entries) });
    return name;
  }

  handle('project:stats', () => project.projectStats(requireDir()));
  handle('project:setProjectGoal', (goal) => project.setProjectGoal(requireDir(), goal));
  handle('project:setAnalysisSkip', (skip) => project.setAnalysisSkip(requireDir(), skip));
  handle('project:setDeadline', (date) => project.setProjectDeadline(requireDir(), date));
  handle('stats:setDay', (date, words) => { stats.setDayWords(requireDir(), date, words); return true; });
  handle('stats:summary', (today, todayWords) => {
    const dir = requireDir();
    const v = project.openProject(dir);
    return stats.summary(dir, {
      today,
      todayWords,
      goal: v.projectGoal,
      deadline: v.deadline,
      total: (() => { const st = project.projectStats(dir); return v.mode === 'stories' && v.goalUnit === 'chars' ? st.totalChars : st.total; })(),
    });
  });
  handle('project:board', () => project.boardData(requireDir()));
  handle('project:reload', () => project.openProject(requireDir()));
  handle('project:setGoalUnit', (unit) => project.setGoalUnit(requireDir(), unit));
  handle('project:setCharLimit', (limit) => project.setCharLimit(requireDir(), limit));
  handle('project:setMode', (mode) => project.setProjectMode(requireDir(), mode));
  handle('project:close', async () => {
    autoBackup();
    await pushChanged();
    await releaseFolderLock();
    stopFolder();
    setCurrent(null);
    await flushFs();
    if (typeof fs.evictExternalExcept === 'function') fs.evictExternalExcept(null);
    return true;
  });

  // ----- работа с обычной папкой -----

  async function runInitialUpload(fn) {
    folder.busy += 1;
    try {
      const res = await withTimeout(fn(), PASS_MAX_MS, 'Синхронизация не отвечает.');
      passOk();
      return res;
    } catch (err) {
      passFailed(err);
      throw err;
    } finally {
      await flushFs();
      folder.busy -= 1;
    }
  }

  /** Пользователь выбрал папку: связываем с ней открытый проект. */
  handle('folder:choose', async () => {
    if (!host.folder) throw new Error('Выбор папки здесь недоступен.');
    const dir = requireDir();
    const link = await host.folder.choose({ mode: 'link', name: project.openProject(dir).name });
    if (!link) return null;
    const adapter = host.folder.adapter(link.uri);
    const sync = folderSync.createFolderSync(dir, adapter, { stateFile: stateFileFor(dir, link.uri) });
    if (await sync.hasProject().catch(() => false)) {
      const res = await host.confirm({
        message: t('В выбранной папке уже есть проект.'),
        detail: t('«Соединить» — правки с обеих сторон останутся, спорные тексты уйдут в папку «Конфликты».\n\n«Заменить папку» — в папку запишется открытый здесь проект; то, что в папке лежало, тоже не удалится, а попадёт в «Конфликты».'),
        buttons: [t('Соединить'), t('Заменить папку'), t('Отмена')],
        cancelId: 2,
      });
      if (res === 2) return null;
      setLink(dir, link);
      if (res === 1) {
        startFolder(dir, link, { pull: false });
        await runInitialUpload(() => folder.sync.replaceAll());
        notify(t('Проект выгружен в папку «{0}».', link.name || ''));
      } else {
        startFolder(dir, link, { pull: false });
        await pullChanges(true);
      }
      return project.openProject(dir);
    }
    setLink(dir, link);
    startFolder(dir, link, { pull: false });
    await runInitialUpload(() => folder.sync.exportAll());
    notify(t('Проект выгружен в папку «{0}».', link.name || ''));
    return project.openProject(dir);
  });

  /** Открыть проект, который лежит в выбранной папке (например, начатый на компьютере). */
  handle('folder:open', async () => {
    if (!host.folder) throw new Error('Выбор папки здесь недоступен.');
    const link = await host.folder.choose({ mode: 'open' });
    if (!link) return null;
    const adapter = host.folder.adapter(link.uri);
    const name = await remoteName(adapter, link);
    if (!name) throw new Error(t('В выбранной папке нет проекта Кабинета. Создайте проект и свяжите его с папкой.'));
    if (currentDir) {
      const res = await host.confirm({
        message: t('Сейчас открыт другой проект.'),
        detail: t('Открыть проект из папки? Текущий проект останется на этом устройстве.'),
        buttons: [t('Открыть из папки'), t('Отмена')],
        cancelId: 1,
      });
      if (res !== 0) return null;
      await leaveCurrentFolder();
      setCurrent(null);
    }
    const dir = uniqueDir(safeFolderName(name));
    const sync = folderSync.createFolderSync(dir, adapter, { stateFile: stateFileFor(dir, link.uri) });
    await sync.importAll();
    setLink(dir, link);
    const proj = await openAt(dir, link);
    notify(t('Открыто из папки «{0}».', link.name || ''));
    return proj;
  });

  handle('conflicts:list', () => {
    const dir = requireDir();
    const cdir = path.join(dir, 'Конфликты');
    if (!fs.existsSync(cdir)) return [];
    return fs.readdirSync(cdir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.') && !e.name.endsWith('.tmp'))
      .map((e) => e.name)
      .sort()
      .reverse();
  });

  function conflictFilePath(dir, fileName) {
    const raw = String(fileName || '');
    const base = path.basename(raw);
    if (!base || base !== raw || base.startsWith('.') || base.endsWith('.tmp') || raw.includes('/') || raw.includes('\\') || base === '..') {
      throw new Error('Неверное имя файла конфликта.');
    }
    return { base, full: path.join(dir, 'Конфликты', base) };
  }

  handle('conflicts:read', (fileName) => {
    const dir = requireDir();
    const { base, full } = conflictFilePath(dir, fileName);
    if (!fs.existsSync(full)) throw new Error('Файл конфликта не найден.');
    const text = fs.readFileSync(full, 'utf8');
    return { name: base, text, isMarkdown: /\.md$/i.test(base) };
  });

  handle('conflicts:delete', (fileName) => {
    const dir = requireDir();
    const { full } = conflictFilePath(dir, fileName);
    if (fs.existsSync(full)) fs.unlinkSync(full);
    return true;
  });

  handle('conflicts:restore', async (fileName) => {
    const dir = requireDir();
    const { base, full } = conflictFilePath(dir, fileName);
    if (!fs.existsSync(full)) throw new Error('Файл конфликта не найден.');
    const buf = fs.readFileSync(full);
    if (/\.md$/i.test(base)) {
      const text = buf.toString('utf8');
      const added = project.addChapter(dir, null);
      const title = `Конфликт: ${base.replace(/\.md$/i, '')}`.slice(0, 80);
      project.renameChapter(dir, added.id, title);
      project.writeChapter(dir, added.id, text);
      return { kind: 'chapter', id: added.id, project: project.openProject(dir) };
    }
    await host.deliver({ name: base, mime: 'application/json', data: new Uint8Array(buf) });
    return { delivered: true };
  });

  /** Разорвать связь с папкой (файлы в папке остаются). */
  handle('folder:detach', async () => {
    const dir = currentDir;
    if (!dir || !folder.sync) return false;
    await pushChanged();
    await releaseFolderLock();
    setLink(dir, null);
    stopFolder();
    return true;
  });

  handle('folder:status', () => folderStatus());
  handle('folder:syncNow', async () => {
    if (!folder.sync) throw new Error(t('Проект не связан с папкой.'));
    folder.conflict = false;
    await pushChanged();
    await pullChanges(true);
    return folderStatus();
  });

  /** После запуска: если открытый проект был связан с папкой, возобновляем связь. */
  async function resume() {
    if (!currentDir) return null;
    const link = linkOf(currentDir);
    if (!link || !host.folder) return null;
    const foreign = await foreignFolderLock(link.uri).catch(() => null);
    if (foreign) {
      const mins = Math.max(1, Math.round((Date.now() - foreign.time) / 60000));
      const choice = await host.confirm({
        message: t('Проект, похоже, открыт на другом устройстве: {0}', foreign.device),
        detail: t('Последний сигнал оттуда был {0} мин. назад. Если работать в обоих местах сразу, правки одной главы могут столкнуться: ничего не пропадёт, но чужая версия уйдёт в папку «Конфликты». Лучше закрыть проект на другом устройстве.', mins),
        buttons: [t('Всё равно открыть'), t('Отмена')],
        defaultId: 1,
        cancelId: 1,
      });
      if (choice !== 0) {
        setCurrent(null);
        return folderStatus();
      }
    }
    if (typeof fs.hydratePrefix === 'function') await fs.hydratePrefix(currentDir);
    startFolder(currentDir, link, { pull: false });
    await pullChanges(true);
    return folderStatus();
  }

  /** Замок в внешней папке: недавно ли проект открывали не на этом устройстве. */
  async function foreignFolderLock(uri = folder.uri) {
    const targetUri = uri || folder.uri;
    if (!host.folder || !targetUri) return null;
    try {
      const bytes = await host.folder.adapter(targetUri).read(cloud.LOCK_FILE);
      if (!bytes) return null;
      const raw = JSON.parse(new TextDecoder().decode(bytes));
      return cloud.foreignLock(raw, deviceId(), Date.now());
    } catch { return null; }
  }

  handle('chapter:add', (afterId) => project.addChapter(requireDir(), afterId || null));
  handle('project:rename', (name) => {
    const proj = project.renameProject(requireDir(), name);
    recents.add(recentsFile(), { path: currentDir, name: proj.name });
    return proj;
  });
  handle('chapter:rename', (id, title) => project.renameChapter(requireDir(), id, title));
  handle('chapter:move', (id, index) => project.moveChapter(requireDir(), id, index));
  handle('chapter:setGoal', (id, goal) => project.setChapterGoal(requireDir(), id, goal));
  handle('chapter:setMarker', (id, marker) => project.setChapterMarker(requireDir(), id, marker));
  handle('chapter:read', (id) => project.readChapter(requireDir(), id));
  handle('chapter:write', (id, text) => project.writeChapter(requireDir(), id, text));
  handle('chapter:delete', (id) => project.deleteChapter(requireDir(), id));
  handle('project:setDefaultGoal', (goal) => project.setDefaultGoal(requireDir(), goal));

  handle('item:add', (kind, afterId, group) => project.addItem(requireDir(), kind, afterId || null, group));
  handle('item:rename', (kind, id, title) => project.renameItem(requireDir(), kind, id, title));
  handle('item:move', (kind, id, index) => project.moveItem(requireDir(), kind, id, index));
  handle('item:setIcon', (kind, id, icon) => project.setItemIcon(requireDir(), kind, id, icon));
  handle('item:setGroup', (kind, id, group) => project.setItemGroup(requireDir(), kind, id, group));
  handle('noteGroups:add', (name) => project.addNoteGroup(requireDir(), name));
  handle('noteGroups:rename', (oldName, newName) => project.renameNoteGroup(requireDir(), oldName, newName));
  handle('noteGroups:delete', (name) => project.deleteNoteGroup(requireDir(), name));
  handle('project:setCustomIcons', (list) => project.setCustomIcons(requireDir(), list));
  handle('item:read', (kind, id) => project.readItem(requireDir(), kind, id));
  handle('item:write', (kind, id, text) => project.writeItem(requireDir(), kind, id, text));
  handle('item:delete', (kind, id) => project.deleteItem(requireDir(), kind, id));
  handle('cards:index', () => project.cardIndex(requireDir()));
  handle('cards:mentions', (kind, id) => mentions.cardMentions(requireDir(), kind, id));
  handle('image:read', (file) => project.readImage(requireDir(), file));
  handle('image:pick', async () => {
    const dir = requireDir();
    const picked = await host.pickFiles({ accept: 'image/png,image/jpeg,image/webp,image/gif', multiple: false });
    if (!picked.length) return null;
    const tmp = path.join('/tmp', `pick-${Date.now()}-${path.basename(picked[0].name)}`);
    fs.writeFileSync(tmp, Buffer.from(picked[0].data));
    try { return project.addImage(dir, tmp); } finally { try { fs.unlinkSync(tmp); } catch { /* временный файл */ } }
  });
  handle('icon:pick', async () => {
    const dir = requireDir();
    const picked = await host.pickFiles({ accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml', multiple: true });
    if (!picked.length) return [];
    const out = [];
    for (const f of picked.slice(0, 20)) {
      const tmp = path.join('/tmp', `pick-ic-${Date.now()}-${out.length}-${path.basename(f.name)}`);
      fs.writeFileSync(tmp, Buffer.from(f.data));
      try { out.push(`img:${project.addImage(dir, tmp, { allowSvg: true, maxBytes: 2 * 1024 * 1024 })}`); }
      finally { try { fs.unlinkSync(tmp); } catch { /* временный файл */ } }
    }
    return out;
  });
  handle('project:setTemplate', (kind, names) => project.setTemplate(requireDir(), kind, names));

  handle('trash:restore', (tid) => project.restoreTrash(requireDir(), String(tid)));
  handle('trash:purge', async (tid) => {
    const dir = requireDir();
    const title = project.trashTitle(dir, String(tid));
    const res = await host.confirm({
      message: t('Удалить «{0}» навсегда?', title),
      detail: t('Это нельзя отменить.'),
      buttons: [t('Удалить навсегда'), t('Отмена')],
      cancelId: 1,
    });
    if (res !== 0) return null;
    return project.purgeTrash(dir, String(tid));
  });
  handle('trash:empty', async () => {
    const dir = requireDir();
    const res = await host.confirm({
      message: t('Очистить корзину?'),
      detail: t('Всё, что в ней лежит, будет удалено навсегда. Это нельзя отменить.'),
      buttons: [t('Очистить'), t('Отмена')],
      cancelId: 1,
    });
    if (res !== 0) return null;
    return project.emptyTrash(dir);
  });

  handle('ui:setTheme', (theme) => {
    if (!themes.isTheme(theme)) throw new Error('Неизвестная тема.');
    return true;
  });

  // ----- шрифты -----
  const familyFromFile = (file) => path.basename(file).replace(FONT_EXT, '').replace(/["'\\]/g, '').trim() || 'Шрифт';
  handle('fonts:list', async () => {
    if (host.mediaStore) {
      const names = (await host.mediaStore.list('fonts')).filter((f) => FONT_EXT.test(f)).sort();
      const out = [];
      for (const f of names) {
        const data = await host.mediaStore.read(`fonts/${f}`);
        if (data) out.push({ file: f, family: familyFromFile(f), data: new Uint8Array(data) });
      }
      return out;
    }
    const dir = fontsDir();
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => FONT_EXT.test(f)).sort()
      .map((f) => ({ file: f, family: familyFromFile(f), data: new Uint8Array(fs.readFileSync(path.join(dir, f))) }));
  });
  handle('fonts:add', async () => {
    const picked = await host.pickFiles({ accept: '.ttf,.otf,.woff,.woff2,font/*', multiple: true });
    if (!picked.length) return [];
    const added = [];
    if (host.mediaStore) {
      for (const f of picked) {
        const name = path.basename(f.name);
        if (!FONT_EXT.test(name)) continue;
        if (f.data.length > MAX_FONT_BYTES) throw new Error(`Файл слишком большой: ${name}`);
        await host.mediaStore.write(`fonts/${name}`, new Uint8Array(f.data));
        added.push(name);
      }
      if (!added.length) throw new Error('Выберите файл шрифта (.ttf, .otf, .woff, .woff2).');
      return added;
    }
    fs.mkdirSync(fontsDir(), { recursive: true });
    for (const f of picked) {
      const name = path.basename(f.name);
      if (!FONT_EXT.test(name)) continue;
      if (f.data.length > MAX_FONT_BYTES) throw new Error(`Файл слишком большой: ${name}`);
      fs.writeFileSync(path.join(fontsDir(), name), Buffer.from(f.data));
      added.push(name);
    }
    if (!added.length) throw new Error('Выберите файл шрифта (.ttf, .otf, .woff, .woff2).');
    return added;
  });
  handle('fonts:remove', async (file) => {
    const name = path.basename(String(file));
    if (!FONT_EXT.test(name)) return true;
    if (host.mediaStore) {
      await host.mediaStore.remove(`fonts/${name}`);
      return true;
    }
    const target = path.join(fontsDir(), name);
    if (fs.existsSync(target)) fs.unlinkSync(target);
    return true;
  });

  // ----- свои звуки -----
  function slotDir(slot) {
    if (!SOUND_SLOTS.includes(slot)) throw new Error('Неизвестный вариант звука.');
    return path.join(userSoundsDir(), ...slot.split('/'));
  }
  handle('sounds:list', async () => {
    const out = {};
    if (host.mediaStore) {
      for (const slot of SOUND_SLOTS) {
        out[slot] = (await host.mediaStore.list(`sounds/${slot}`)).filter((f) => AUDIO_EXT.test(f)).sort();
      }
      return out;
    }
    for (const slot of SOUND_SLOTS) {
      const dir = slotDir(slot);
      out[slot] = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => AUDIO_EXT.test(f)).sort() : [];
    }
    return out;
  });
  handle('sounds:read', async (slot, file) => {
    if (!SOUND_SLOTS.includes(slot)) throw new Error('Неизвестный вариант звука.');
    const name = path.basename(String(file));
    if (!AUDIO_EXT.test(name)) throw new Error('Это не звуковой файл.');
    if (host.mediaStore) {
      const data = await host.mediaStore.read(`sounds/${slot}/${name}`);
      if (!data) throw new Error('Файл звука не найден.');
      return new Uint8Array(data);
    }
    return new Uint8Array(fs.readFileSync(path.join(slotDir(slot), name)));
  });
  handle('sounds:add', async (slot) => {
    if (!SOUND_SLOTS.includes(slot)) throw new Error('Неизвестный вариант звука.');
    const picked = await host.pickFiles({ accept: '.wav,.mp3,.ogg,.m4a,.aac,audio/*', multiple: true });
    if (!picked.length) return [];
    const limit = slot.startsWith('ambient/') ? 60 : 10;
    const added = [];
    if (host.mediaStore) {
      const existing = new Set(await host.mediaStore.list(`sounds/${slot}`));
      for (const f of picked) {
        const base = path.basename(f.name);
        if (!AUDIO_EXT.test(base)) continue;
        if (f.data.length > limit * 1024 * 1024) throw new Error(`Файл слишком большой (больше ${limit} МБ): ${base}`);
        let name = base;
        for (let i = 2; existing.has(name); i += 1) name = base.replace(/(\.[^.]+)$/, ` ${i}$1`);
        await host.mediaStore.write(`sounds/${slot}/${name}`, new Uint8Array(f.data));
        existing.add(name);
        added.push(name);
      }
      return added;
    }
    const dir = slotDir(slot);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of picked) {
      const base = path.basename(f.name);
      if (!AUDIO_EXT.test(base)) continue;
      if (f.data.length > limit * 1024 * 1024) throw new Error(`Файл слишком большой (больше ${limit} МБ): ${base}`);
      let name = base;
      for (let i = 2; fs.existsSync(path.join(dir, name)); i += 1) name = base.replace(/(\.[^.]+)$/, ` ${i}$1`);
      fs.writeFileSync(path.join(dir, name), Buffer.from(f.data));
      added.push(name);
    }
    return added;
  });
  handle('sounds:remove', async (slot, file) => {
    if (!SOUND_SLOTS.includes(slot)) throw new Error('Неизвестный вариант звука.');
    const name = path.basename(String(file));
    if (!AUDIO_EXT.test(name)) return true;
    if (host.mediaStore) {
      await host.mediaStore.remove(`sounds/${slot}/${name}`);
      return true;
    }
    const target = path.join(slotDir(slot), name);
    if (fs.existsSync(target)) fs.unlinkSync(target);
    return true;
  });
  handle('sounds:openFolder', () => { throw new Error('На телефоне свои звуки добавляют кнопкой «Добавить» у нужного варианта.'); });

  // ----- язык, версия -----
  handle('app:setLang', (lang) => {
    const next = lang === 'en' ? 'en' : 'ru';
    saveUi({ ...loadUi(), lang: next });
    i18n.setLang(next);
    try {
      const cfg = loadCheck();
      if (cfg.lang !== 'auto' && cfg.lang !== next) saveCheck({ ...cfg, lang: next });
    } catch (err) { console.error('check lang:', err.message); }
    return next;
  });
  const kvFile = (name) => {
    const key = String(name || '');
    if (!/^[a-z-]{1,32}$/.test(key)) throw new Error('Недопустимое имя данных.');
    return path.join(APP, 'kv', `${key}.json`);
  };
  handle('kv:get', (name) => {
    const file = kvFile(name);
    try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
  });
  handle('kv:set', async (name, text) => {
    const file = kvFile(name);
    const value = typeof text === 'string' ? text : '';
    if (value.length > 2_000_000) throw new Error('Слишком большой объём данных.');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, value);
    await flushFs();
    return true;
  });

  handle('app:about', async () => {
    await host.confirm({ message: t('Кабинет {0}', host.version), detail: t('Редактор Александра Шавкунова'), buttons: ['OK'], cancelId: 0 });
    return true;
  });
  handle('app:version', () => host.version);
  handle('app:checkUpdates', async () => {
    const parseSemver = (s) => {
      const clean = String(s || '').trim().replace(/^[vV]/, '').split(/[-+]/)[0];
      const parts = clean.split('.');
      if (parts.length === 0 || !/^\d+$/.test(parts[0])) return null;
      const major = Number(parts[0]);
      const minor = parts[1] !== undefined ? Number(parts[1]) : 0;
      const patch = parts[2] !== undefined ? Number(parts[2]) : 0;
      return Number.isInteger(minor) && Number.isInteger(patch) ? [major, minor, patch] : null;
    };
    const isNewer = (cur, lat) => {
      const a = parseSemver(cur);
      const b = parseSemver(lat);
      if (!a || !b) return false;
      for (let i = 0; i < 3; i += 1) {
        if (b[i] !== a[i]) return b[i] > a[i];
      }
      return false;
    };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    let resp;
    try {
      resp = await fetch('https://api.github.com/repos/shavkynov/kabinet/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' },
        signal: ctl.signal,
      });
    } catch (e) {
      throw new Error(`Не удалось связаться с GitHub: ${(e && e.message) || e}`);
    } finally {
      clearTimeout(timer);
    }
    if (resp.status === 403 || resp.status === 429) {
      throw new Error('GitHub временно ограничил число запросов. Попробуйте чуть позже или откройте страницу релизов.');
    }
    if (resp.status === 404) throw new Error('На GitHub пока нет опубликованных релизов.');
    if (!resp.ok) throw new Error(`GitHub вернул ошибку HTTP ${resp.status}.`);
    const body = await resp.json();
    const tag = String((body && body.tag_name) || '').trim();
    if (!tag) throw new Error('В ответе GitHub не указана версия релиза.');
    const latest = tag.replace(/^[vV]/, '');
    const rawUrl = String((body && body.html_url) || '').trim();
    const url = rawUrl.startsWith('https://github.com/shavkynov/kabinet/')
      ? rawUrl
      : 'https://github.com/shavkynov/kabinet/releases';
    const notes = String((body && body.body) || '').trim().slice(0, 1800);
    return {
      current: String(host.version || ''),
      latest,
      hasUpdate: isNewer(host.version, latest),
      url,
      notes,
      publishedAt: String((body && body.published_at) || ''),
    };
  });
  handle('app:openReleaseUrl', (url) => {
    const u = String(url || '').trim();
    if (!u.startsWith('https://github.com/shavkynov/kabinet/')) return false;
    host.openUrl(u);
    return true;
  });
  handle('project:current', async () => {
    if (!currentDir) return null;
    if (typeof fs.hydratePrefix === 'function') await fs.hydratePrefix(currentDir);
    return project.openProject(currentDir);
  });
  handle('app:popupMenu', (x, y) => { if (host.popupMenu) host.popupMenu(x, y); return true; });

  // ----- проверка текста (LanguageTool) -----
  function withCheckFlags(cfg) {
    const hasCustomServer = !!String(cfg.server || '').trim();
    const mode = cfg.mode === 'online' ? 'online' : (cfg.mode === 'offline' ? 'offline' : (!hasCustomServer && !cfg.consent ? 'offline' : 'online'));
    return { ...cfg, mode, offlineAvailable: true, offlineSpell: false };
  }
  handle('check:getConfig', () => withCheckFlags(loadCheck()));
  handle('check:setConfig', (patch) => {
    const cur = loadCheck();
    const p = patch && typeof patch === 'object' ? patch : {};
    if ('consent' in p) cur.consent = !!p.consent;
    if ('mode' in p) cur.mode = p.mode === 'online' ? 'online' : 'offline';
    if ('lang' in p) cur.lang = ['ru', 'en', 'auto'].includes(p.lang) ? p.lang : 'ru';
    if ('server' in p) {
      const v = String(p.server || '').trim();
      if (v) {
        const u = new URL(langcheck.normalizeServer(v));
        if (!/^https?:$/.test(u.protocol)) throw new Error('Адрес сервера должен начинаться с http:// или https://');
      }
      cur.server = v;
    }
    if ('disabledRules' in p) cur.disabledRules = strList(p.disabledRules);
    if ('hiddenKinds' in p) cur.hiddenKinds = langcheck.cleanKinds(p.hiddenKinds);
    if ('words' in p) cur.words = strList(p.words);
    saveCheck(cur);
    return withCheckFlags(cur);
  });
  handle('check:run', async (paragraphs, extraWords) => {
    const cfg = withCheckFlags(loadCheck());
    if (!Array.isArray(paragraphs)) throw new Error('Нет текста для проверки.');
    if (cfg.mode === 'offline') {
      const list = paragraphs.map(String);
      emit('check:progress', { done: list.length, total: list.length });
      return offlineRules.checkParagraphsOffline(list, {
        hiddenKinds: langcheck.cleanKinds(cfg.hiddenKinds),
        disabledRules: cfg.disabledRules,
      });
    }
    if (!cfg.consent && !langcheck.isLocalServer(cfg.server)) throw new Error('Сначала нужно разрешить отправку текста службе проверки.');
    if (checkCtl) checkCtl.abort();
    const ctl = new AbortController();
    checkCtl = ctl;
    try {
      return await langcheck.checkParagraphs(paragraphs.map(String), {
        server: cfg.server,
        lang: cfg.lang,
        disabledRules: cfg.disabledRules,
        hiddenKinds: langcheck.cleanKinds(cfg.hiddenKinds),
        words: [...dict.expandWords(dict.effective(projectWordsNow(), cfg.words)), ...strList(extraWords)],
        fetchImpl: (u, init) => fetch(u, init),
        signal: ctl.signal,
        onProgress: (done, total) => emit('check:progress', { done, total }),
      });
    } finally {
      if (checkCtl === ctl) checkCtl = null;
    }
  });
  handle('check:cancel', () => { if (checkCtl) checkCtl.abort(); return true; });
  handle('check:suggest', () => []);
  // Словарь: у проекта свой список в project.json (переезжает вместе с проектом), общий список остаётся запасным.
  function projectWordsNow() {
    try { return currentDir ? project.projectWords(currentDir) : null; } catch { return null; }
  }
  handle('check:addWord', (word) => {
    const w = String(word || '').trim();
    if (!w || w.length > dict.MAX_LEN) return false;
    const cfg = loadCheck();
    if (!cfg.words.includes(w)) { cfg.words.push(w); saveCheck(cfg); }
    if (currentDir) project.setProjectWords(currentDir, dict.withWord(projectWordsNow(), cfg.words, w));
    return true;
  });
  handle('check:getDictionary', () => dict.effective(projectWordsNow(), loadCheck().words));
  handle('check:setDictionary', (list) => {
    const cfg = loadCheck();
    const before = dict.effective(projectWordsNow(), cfg.words);
    const next = dict.cleanWords(list);
    if (currentDir) project.setProjectWords(currentDir, next);
    cfg.words = dict.mergeShared(cfg.words, before, next);
    saveCheck(cfg);
    return next;
  });
  handle('check:ignoreRule', (ruleId) => {
    const id = String(ruleId || '').trim();
    if (!id) return false;
    const cfg = loadCheck();
    if (!cfg.disabledRules.includes(id)) { cfg.disabledRules.push(id); saveCheck(cfg); }
    return cfg.disabledRules;
  });

  // ----- правка и поиск в интернете -----
  handle('ctx:edit', async (cmd) => {
    if (!['cut', 'copy', 'paste', 'selectAll', 'undo', 'redo'].includes(cmd)) throw new Error('Неизвестная команда.');
    if (cmd === 'paste') {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          if (typeof window !== 'undefined') window.__kabinetNonTypedUntil = Date.now() + 250;
          document.execCommand('insertText', false, text);
        }
      } catch { /* буфер недоступен */ }
      return true;
    }
    if (typeof document === 'undefined') return true;
    if (cmd === 'copy' || cmd === 'cut') {
      const text = String(window.getSelection() || '');
      let done = false;
      try { done = document.execCommand(cmd); } catch { /* ниже запасной путь */ }
      if (!done && text) {
        // В Android WebView execCommand('copy') иногда ничего не делает: пишем в буфер напрямую.
        try { await navigator.clipboard.writeText(text); done = true; } catch { /* буфер недоступен */ }
        if (done && cmd === 'cut') document.execCommand('delete');
      }
      return true;
    }
    document.execCommand(cmd);
    return true;
  });
  handle('ctx:replaceMisspelling', () => true);
  // Обратная связь: на телефоне отчёт без журнала (журнал ведёт версия для компьютера).
  handle('log:report', (kind, text) => t('Тип: {0}\nВерсия: {1}\nСистема: {2} {3}\n\nСообщение:\n{4}', String(kind || 'Ошибка'), String(host.version || ''), 'android', '', String(text || '').trim()));
  handle('feedback:open', (kind, text) => {
    const first = String(text || '').trim().slice(0, 600);
    const title = `[${String(kind || 'Ошибка')}] ${first.split('\n')[0].slice(0, 70)}`;
    host.openUrl(`https://github.com/shavkynov/kabinet/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(first)}`);
    return true;
  });
  handle('ctx:webSearch', (text, engine) => {
    const url = searchEngines.searchUrl(engine, text, i18n.getLang());
    if (!url) return false;
    host.openUrl(url);
    return true;
  });

  // Синхронная запись при закрытии окна.
  function writeDocSync(kind, id, text) {
    if (kind === 'chapter') project.writeChapter(requireDir(), id, text);
    else if (kind === 'chaptermeta') project.writeChapterMeta(requireDir(), id, JSON.parse(text));
    else project.writeItem(requireDir(), kind, id, text);
    fs.flush();
  }

  // ---------- события ----------
  function emit(channel, payload) {
    for (const cb of listeners.get(channel) || []) {
      try { cb(payload); } catch (err) { console.error(channel, err); }
    }
  }
  const on = (channel) => (cb) => {
    if (!listeners.has(channel)) listeners.set(channel, []);
    listeners.get(channel).push(cb);
  };

  async function call(channel, ...args) {
    const fn = handlers[channel];
    if (!fn) throw new Error(`Нет такого канала: ${channel}`);
    try {
      return await fn(...args);
    } catch (err) {
      const msg = String((err && err.message) || err);
      throw new Error(tdom(msg) || msg);
    }
  }

  const api = {
    lang: i18n.getLang(),
    platform: host.platform || 'android',
    setLang: (l) => call('app:setLang', l),
    showAbout: () => call('app:about'),
    currentProject: () => call('project:current'),
    onSetLang: on('ui:setLang'),
    onOpenCheck: on('ui:openCheck'),
    onToggleSpell: on('ui:toggleSpell'),
    getCheckConfig: () => call('check:getConfig'),
    setCheckConfig: (patch) => call('check:setConfig', patch),
    runCheck: (paragraphs, extraWords) => call('check:run', paragraphs, extraWords),
    cancelCheck: () => call('check:cancel'),
    suggestCheckWord: (w) => call('check:suggest', w),
    addCheckWord: (w) => call('check:addWord', w),
    getDictionary: () => call('check:getDictionary'),
    setDictionary: (words) => call('check:setDictionary', words),
    ignoreCheckRule: (id) => call('check:ignoreRule', id),
    onCheckProgress: on('check:progress'),
    onContextMenu: on('ui:contextMenu'),
    onSyncNow: on('ui:syncNow'),
    editCommand: (cmd) => call('ctx:edit', cmd),
    feedbackReport: (kind, text, withLog) => call('log:report', kind, text, withLog),
    feedbackOpen: (kind, text, withLog) => call('feedback:open', kind, text, withLog),
    replaceMisspelling: (w) => call('ctx:replaceMisspelling', w),
    spellLearn: async () => false,
    toggleFullscreen: async () => false,
    menuPeek: async () => false,
    webSearch: (text, engine) => call('ctx:webSearch', text, engine),
    listRecents: () => call('recents:list'),
    removeRecent: (p) => call('recents:remove', p),
    createProject: (name, mode) => call('project:create', name, mode),
    createSampleProject: () => call('project:createSample'),
    listConflicts: () => call('conflicts:list'),
    readConflict: (name) => call('conflicts:read', name),
    deleteConflict: (name) => call('conflicts:delete', name),
    restoreConflict: (name) => call('conflicts:restore', name),
    setProjectMode: (mode) => call('project:setMode', mode),
    setGoalUnit: (unit) => call('project:setGoalUnit', unit),
    setCharLimit: (limit) => call('project:setCharLimit', limit),
    openProjectDialog: () => call('project:openDialog'),
    openRecent: (p) => call('project:openRecent', p),
    closeProject: () => call('project:close'),
    addChapter: (afterId) => call('chapter:add', afterId),
    renameChapter: (id, title) => call('chapter:rename', id, title),
    renameProject: (name) => call('project:rename', name),
    moveChapter: (id, index) => call('chapter:move', id, index),
    setChapterGoal: (id, goal) => call('chapter:setGoal', id, goal),
    setDefaultGoal: (goal) => call('project:setDefaultGoal', goal),
    deleteChapter: (id) => call('chapter:delete', id),
    readChapter: (id) => call('chapter:read', id),
    writeChapter: (id, text) => call('chapter:write', id, text),
    setChapterMarker: (id, marker) => call('chapter:setMarker', id, marker),
    addItem: (kind, afterId, group) => call('item:add', kind, afterId, group),
    renameItem: (kind, id, title) => call('item:rename', kind, id, title),
    moveItem: (kind, id, index) => call('item:move', kind, id, index),
    setItemIcon: (kind, id, icon) => call('item:setIcon', kind, id, icon),
    setItemGroup: (kind, id, group) => call('item:setGroup', kind, id, group),
    addNoteGroup: (name) => call('noteGroups:add', name),
    renameNoteGroup: (oldName, newName) => call('noteGroups:rename', oldName, newName),
    deleteNoteGroup: (name) => call('noteGroups:delete', name),
    setCustomIcons: (list) => call('project:setCustomIcons', list),
    deleteItem: (kind, id) => call('item:delete', kind, id),
    restoreTrash: (tid) => call('trash:restore', tid),
    purgeTrash: (tid) => call('trash:purge', tid),
    emptyTrash: () => call('trash:empty'),
    readItem: (kind, id) => call('item:read', kind, id),
    writeItem: (kind, id, text) => call('item:write', kind, id, text),
    readChapterMeta: (id) => call('chapter:readMeta', id),
    writeChapterMeta: (id, data) => call('chapter:writeMeta', id, data),
    searchProject: (q) => call('project:search', q),
    replaceProject: (find, repl, dry) => call('project:replace', find, repl, dry),
    exportProject: (opts) => call('project:export', opts),
    exportChapter: (id, opts) => call('chapter:export', id, opts),
    importFiles: () => call('project:import'),
    projectStats: () => call('project:stats'),
    backupNow: () => call('backup:now'),
    restoreBackupInteractive: async () => null,
    openBackupFolder: () => call('backup:openFolder'),
    appVersion: () => call('app:version'),
    checkUpdates: () => call('app:checkUpdates'),
    openReleaseUrl: (url) => call('app:openReleaseUrl', url),
    setProjectGoal: (goal) => call('project:setProjectGoal', goal),
    setAnalysisSkip: (skip) => call('project:setAnalysisSkip', skip),
    styleParse: null,
    styleCancel: null,
    styleStatus: () => Promise.resolve({ supported: false, ready: false }),
    kvGet: (name) => call('kv:get', name),
    kvSet: (name, text) => call('kv:set', name, text),
    soundNativeInit: () => Promise.resolve({ ok: false }),
    soundNativeBank: () => Promise.resolve({ ok: false }),
    soundNativePlay: () => Promise.resolve({ ok: false }),
    soundNativeReset: () => Promise.resolve(false),
    setProjectDeadline: (date) => call('project:setDeadline', date),
    setDayWords: (date, words) => call('stats:setDay', date, words),
    statsSummary: (today, todayWords) => call('stats:summary', today, todayWords),
    projectBoard: () => call('project:board'),
    readSound: (slot, file) => call('sounds:read', slot, file),
    addSounds: (slot) => call('sounds:add', slot),
    removeSound: (slot, file) => call('sounds:remove', slot, file),
    cardIndex: () => call('cards:index'),
    cardMentions: (kind, id) => call('cards:mentions', kind, id),
    readImage: (file) => call('image:read', file),
    pickImage: () => call('image:pick'),
    pickIcons: () => call('icon:pick'),
    setTemplate: (kind, names) => call('project:setTemplate', kind, names),
    writeDocSync: (kind, id, text) => writeDocSync(kind, id, text),
    onToggleSidebar: on('ui:toggleSidebar'),
    onNewProject: on('ui:newProject'),
    onOpenProject: on('ui:openProject'),
    onCloseProject: on('ui:closeProject'),
    onToggleTypewriter: on('ui:toggleTypewriter'),
    onToggleParaFocus: on('ui:toggleParaFocus'),
    onToggleMarks: on('ui:toggleMarks'),
    onToggleFocus: on('ui:toggleFocus'),
    onOpenSettings: on('ui:openSettings'),
    onOpenThemes: on('ui:openThemes'),
    onPickTheme: on('ui:pickTheme'),
    onOpenSearch: on('ui:openSearch'),
    onSaveNow: on('ui:saveNow'),
    onOpenBoard: on('ui:openBoard'),
    onOpenStyle: on('ui:openStyle'),
    onOpenChallenge: on('ui:openChallenge'),
    onCheckUpdates: on('ui:checkUpdates'),
    onOpenAbout: on('ui:openAbout'),
    onExport: on('ui:export'),
    onExportChapter: on('ui:exportChapter'),
    onImportFiles: on('ui:importFiles'),
    onMenuBar: on('ui:menuBar'),
    popupMenu: (x, y) => call('app:popupMenu', x, y),
    onExternalChange: on('sync:changed'),
    reloadProject: () => call('project:reload'),
    onOpenTemplates: on('ui:openTemplates'),
    onOpenFeedback: on('ui:feedback'),
    onRenameProject: on('ui:renameProject'),
    onBackupNow: on('ui:backupNow'),
    onRestoreBackup: on('ui:restoreBackup'),
    onOpenBackups: on('ui:openBackups'),
    onOpenSync: on('ui:openSync'),
    onDavEvent: () => {},
    dav: () => Promise.reject(new Error('Сетевая папка на телефоне подключается через меню.')),
    onToggleSound: on('ui:toggleSound'),
    onToggleAmbient: on('ui:toggleAmbient'),
    setTheme: (theme) => call('ui:setTheme', theme),
    listFonts: () => call('fonts:list'),
    addFonts: () => call('fonts:add'),
    removeFont: (file) => call('fonts:remove', file),
    listSounds: () => call('sounds:list'),
    openSoundsFolder: () => call('sounds:openFolder'),
  };

  return {
    api,
    emit,
    call,
    autoBackup,
    exportZip,
    resume,
    folderStatus,
    flushFolder,
    syncSoon,
    pauseFolderLock,
    resumeFolderLock,
    listCopies,
    restoreCopy,
    hasProject: () => !!currentDir,
    handlers,
    PATHS: { ROOT, PROJECTS, APP, COPIES },
  };
}

module.exports = { createBackend, safeFolderName };
