// Запуск Кабинета на Android: загружает файлы из хранилища, поднимает «главный процесс» (backend.js)
// и только потом подключает окно (dist/app.js), которое ждёт готовый window.kabinet.
import './polyfill.js';
import fs from 'fs';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { zipSync, unzipSync } from 'fflate';
import { createIdbStore } from './shim/idbstore.js';
import { confirmBox, chooseBox, menuBox, toast, pickFiles } from './ui.js';
import { createBackend } from './backend.js';
import { createSafAdapter, chooseFolder, forgetFolder, safAvailable } from './saf.js';
import { createDavAdapter, chooseDavFolder, forgetDav, isDavUri } from './dav.js';
import i18n from '../src/i18n.js';
import { clipboardPlain } from '../src/clip.js';

const VERSION = __APP_VERSION__;
const native = Capacitor.isNativePlatform();
const HwKeyboard = registerPlugin('HwKeyboard');

// Имя этого устройства для замка «проект открыт на другом устройстве» (src/cloud.js).
// Модель телефона может повторяться, поэтому к ней добавляем короткий случайный знак.
function deviceName() {
  try {
    const key = 'kabinet.mobile.device';
    let name = localStorage.getItem(key);
    if (name) return name;
    const model = String(navigator.userAgent || '').match(/\(Android[^;]*;\s*([^;)]+?)\s*(?:Build\/[^)]*)?\)/);
    const base = (model && model[1] ? model[1].trim() : 'Телефон').slice(0, 24);
    const rnd = [...crypto.getRandomValues(new Uint8Array(2))].map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
    name = `${base} (${rnd})`;
    localStorage.setItem(key, name);
    return name;
  } catch {
    return 'Android';
  }
}

// ---------- физическая клавиатура ----------
// Основной источник — маленький плагин на Java (HwKeyboardPlugin): он видит подключённые устройства ввода.
// Если его нет (запуск в браузере), клавиатура считается подключённой после первой настоящей клавиши.
function createHw() {
  const subs = new Set();
  let viaNative = null;
  let seen = false;
  let cur = false;
  const update = () => {
    const v = viaNative !== null ? viaNative : seen;
    if (v === cur) return;
    cur = v;
    subs.forEach((cb) => { try { cb(v); } catch (e) { console.error(e); } });
  };
  async function poll() {
    try { viaNative = !!(await HwKeyboard.status()).connected; } catch { viaNative = null; }
    update();
  }
  if (native) {
    poll();
    setInterval(poll, 1500);
    window.addEventListener('focus', poll);
    window.addEventListener('resize', poll);
    document.addEventListener('visibilitychange', poll);
  }
  window.addEventListener('keydown', (e) => {
    if (viaNative === null && !seen && e.code && e.key !== 'Unidentified' && e.keyCode !== 229 && !e.isComposing) { seen = true; update(); }
  }, true);
  return { connected: () => cur, onChange: (cb) => { subs.add(cb); } };
}

// ---------- выдача файлов ----------
function toBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function createNativeMediaStore() {
  const mediaPath = (rel) => `kabinet_media/${String(rel).replace(/^\/+/, '')}`;
  return {
    async list(relDir) {
      try {
        const res = await Filesystem.readdir({ path: mediaPath(relDir), directory: Directory.Data });
        return (res.files || []).map((e) => (typeof e === 'string' ? e : e.name)).filter(Boolean).sort();
      } catch {
        return [];
      }
    },
    async read(relPath) {
      try {
        const res = await Filesystem.readFile({ path: mediaPath(relPath), directory: Directory.Data });
        return fromBase64(res.data);
      } catch {
        return null;
      }
    },
    async write(relPath, bytes) {
      await Filesystem.writeFile({
        path: mediaPath(relPath),
        data: toBase64(new Uint8Array(bytes)),
        directory: Directory.Data,
        recursive: true,
      });
    },
    async remove(relPath) {
      await Filesystem.deleteFile({ path: mediaPath(relPath), directory: Directory.Data }).catch(() => {});
    },
  };
}

function createNativeBlobStore() {
  const blobPath = (posixPath) => `kabinet_blobs/${String(posixPath).split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;
  return {
    async read(posixPath) {
      try {
        const res = await Filesystem.readFile({ path: blobPath(posixPath), directory: Directory.Data });
        return fromBase64(res.data);
      } catch {
        return null;
      }
    },
    async write(posixPath, bytes) {
      await Filesystem.writeFile({
        path: blobPath(posixPath),
        data: toBase64(new Uint8Array(bytes)),
        directory: Directory.Data,
        recursive: true,
      });
    },
    async remove(posixPath) {
      await Filesystem.deleteFile({ path: blobPath(posixPath), directory: Directory.Data }).catch(() => {});
    },
  };
}

async function migrateAppMedia(mediaStore) {
  let migrated = false;
  const moveDir = async (srcDir, dstPrefix) => {
    if (!fs.existsSync(srcDir)) return;
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const full = `${srcDir}/${entry.name}`;
      const dst = `${dstPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await moveDir(full, dst);
        continue;
      }
      try {
        const bytes = new Uint8Array(fs.readFileSync(full));
        await mediaStore.write(dst, bytes);
        fs.unlinkSync(full);
        migrated = true;
      } catch (e) {
        console.error('app media migrate failed:', full, e);
      }
    }
  };
  await moveDir('/Кабинет/_app/fonts', 'fonts');
  await moveDir('/Кабинет/_app/sounds', 'sounds');
  if (migrated) await fs.flush();
}

async function deliver({ name, mime, data }) {
  const safe = String(name).replace(/[\\/:*?"<>|]/g, '-');
  if (native) {
    const res = await Filesystem.writeFile({ path: `export/${safe}`, data: toBase64(data), directory: Directory.Cache, recursive: true });
    try {
      await Share.share({ title: safe, dialogTitle: safe, files: [res.uri] });
    } catch (e) {
      if (!/cancel/i.test(String((e && e.message) || e))) throw e;
    }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: mime }));
  a.download = safe;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

const host = {
  version: VERSION,
  platform: 'android',
  device: deviceName(),
  confirm: confirmBox,
  choose: chooseBox,
  pickFiles,
  deliver,
  mediaStore: native ? createNativeMediaStore() : null,
  openUrl: (url) => { if (native) Browser.open({ url }); else window.open(url, '_blank'); },
  zip: (entries) => {
    const o = {};
    for (const e of entries) o[e.path] = e.data;
    return zipSync(o, { level: 6 });
  },
  unzip: (bytes) => Object.entries(unzipSync(new Uint8Array(bytes))).map(([path, data]) => ({ path, data })),
  // Обычная папка (своя или облачная): выбор системным окном и доступ к файлам.
  folder: safAvailable() ? {
    // Сначала вопрос «куда»: сетевая папка (WebDAV) или папка на телефоне; дальше мастер выбранного способа.
    async choose(ctx) {
      const where = await chooseBox({
        title: i18n.t('Где хранить проект?'),
        message: i18n.t('Яндекс Диск подключается через вход в браузере. Папка на телефоне подходит, если синхронизацию ведёт другая программа.'),
        options: [
          { label: i18n.t('Яндекс Диск'), value: 'dav' },
          { label: i18n.t('Папка на телефоне'), value: 'saf' },
        ],
        cancel: i18n.t('Отмена'),
      });
      if (!where) return null;
      return where === 'dav' ? chooseDavFolder(ctx) : chooseFolder();
    },
    forget: (uri) => (isDavUri(uri) ? forgetDav(uri) : forgetFolder(uri)),
    adapter: (uri) => (isDavUri(uri) ? createDavAdapter(uri) : createSafAdapter(uri)),
  } : null,
};

// ---------- меню («☰») ----------
const GITHUB = 'https://github.com/shavkynov/kabinet';

function buildMenu(be, hw) {
  const t = i18n.t;
  const has = be.hasProject();
  const go = (ch) => () => be.emit(ch);
  const run = (fn) => async () => {
    try { await fn(); } catch (e) { toast(String((e && e.message) || e)); }
  };

  // Раздел «Папка»: проект в обычной или облачной папке, чтобы работать на двух устройствах.
  const ago = (ts) => {
    if (!ts) return t('ещё не синхронизировалась');
    const min = Math.floor((Date.now() - ts) / 60000);
    if (min < 1) return t('только что');
    if (min < 60) return t('{0} мин. назад', min);
    return t('{0} ч. назад', Math.floor(min / 60));
  };
  const mob = () => (typeof window !== 'undefined' && window.kabinetMobile) || null;
  const folderMenu = () => {
    if (!host.folder) return [];
    const st = be.folderStatus();
    if (!st.linked) {
      return [
        { sep: true },
        { head: t('Синхронизация между устройствами') },
        { label: t('Открыть проект из папки синхронизации…'), run: run(() => (mob()?.openSyncProject ? mob().openSyncProject() : be.call('folder:open'))) },
        { label: t('Включить синхронизацию этого проекта…'), run: run(() => (mob()?.chooseSyncFolder ? mob().chooseSyncFolder() : be.call('folder:choose'))), disabled: !has },
        { label: t('Конфликты синхронизации…'), run: run(() => openConflictsMenu(be)), disabled: !has },
      ];
    }
    const label = t('Синхронизация с папкой «{0}»', st.name || '');
    return [
      { sep: true },
      { head: label },
      { label: st.error ? t('Ошибка папки: {0}', st.error) : t('Обновлено: {0}', ago(st.lastSync)), disabled: true },
      { label: t('Синхронизировать сейчас'), run: run(() => (mob()?.syncNow ? mob().syncNow() : be.call('folder:syncNow'))) },
      { label: t('Выбрать другую папку…'), run: run(() => (mob()?.chooseSyncFolder ? mob().chooseSyncFolder() : be.call('folder:choose'))) },
      { label: t('Конфликты синхронизации…'), run: run(() => openConflictsMenu(be)), disabled: !has },
      { label: t('Больше не синхронизировать с этой папкой'), run: run(async () => { await (mob()?.detachFolder ? mob().detachFolder() : be.call('folder:detach')); toast(t('Связь с папкой убрана. Файлы в папке остались.')); }) },
      { label: t('Открыть другой проект из папки…'), run: run(() => (mob()?.openSyncProject ? mob().openSyncProject() : be.call('folder:open'))) },
    ];
  };

  return [
    { head: t('Файл') },
    { label: t('Новый проект…'), run: go('ui:newProject') },
    { label: t('Открыть проект…'), run: go('ui:openProject') },
    { label: t('Сохранить сейчас'), run: go('ui:saveNow'), disabled: !has },
    { label: t('Импорт глав…'), run: go('ui:importFiles'), disabled: !has },
    { label: t('Экспорт проекта…'), run: go('ui:export'), disabled: !has },
    { label: t('Экспортировать главу…'), run: go('ui:exportChapter'), disabled: !has },
    { label: t('Сохранить проект в ZIP'), run: () => be.exportZip().catch((e) => toast(e.message)), disabled: !has },
    { label: t('Шаблоны карточек…'), run: go('ui:openTemplates'), disabled: !has },
    { label: t('Переименовать проект…'), run: go('ui:renameProject'), disabled: !has },
    { label: t('Сообщить об ошибке или идее…'), run: go('ui:feedback') },
    { label: t('Сделать копию сейчас'), run: go('ui:backupNow'), disabled: !has },
    { label: t('До 30 автоматических копий на проект. Хранятся внутри приложения на этом устройстве.'), disabled: true },
    { label: t('Копии проекта…'), run: run(async () => {
      const list = be.listCopies();
      if (!list.length) { toast(t('Копий пока нет.')); return; }
      const pick = await chooseBox({
        title: t('Копии проекта'),
        message: t('Выберите копию. Она откроется как отдельный проект, текущий не изменится.'),
        options: list.map((n) => ({ label: n.replace(/-(\d\d)-(\d\d)$/, ':$1:$2'), value: n })),
        cancel: t('Отмена'),
      });
      if (!pick) return;
      const name = be.restoreCopy(pick);
      toast(t('Создан проект «{0}». Он в списке «Открыть проект…».', name));
    }), disabled: !has },
    { label: t('Поделиться текстом главы…'), run: run(async () => {
      const el = document.querySelector('#editor .ProseMirror');
      let text = '';
      if (el) {
        const blocks = [];
        for (const child of el.children) {
          const tag = child.tagName;
          if (tag === 'HR') blocks.push({ kind: 'rule' });
          else if (/^H[1-6]$/.test(tag)) blocks.push({ kind: 'heading', text: child.innerText });
          else if (tag === 'BLOCKQUOTE') blocks.push({ kind: 'quote', text: child.innerText });
          else if (tag === 'UL' || tag === 'OL') {
            for (const li of child.querySelectorAll(':scope > li')) blocks.push({ kind: 'paragraph', text: `— ${li.innerText}` });
          } else {
            blocks.push({ kind: 'paragraph', text: child.innerText });
          }
        }
        text = clipboardPlain(blocks, { indent: document.documentElement.dataset.para === 'indent' }).trim();
      }
      if (!text) { toast(t('Откройте главу с текстом.')); return; }
      if (native) {
        try { await Share.share({ text, dialogTitle: t('Поделиться текстом') }); } catch (e) { if (!/cancel/i.test(String((e && e.message) || e))) throw e; }
      } else if (navigator.clipboard) { await navigator.clipboard.writeText(text); toast(t('Текст скопирован.')); }
    }), disabled: !has },
    { label: t('Закрыть проект'), run: go('ui:closeProject'), disabled: !has },
    ...folderMenu(),
    { sep: true },
    { head: t('Вид') },
    { label: t('Поиск и замена…'), run: go('ui:openSearch'), disabled: !has },
    { label: t('Доска глав…'), run: go('ui:openBoard'), disabled: !has },
    { label: t('Показать / скрыть панель глав'), run: go('ui:toggleSidebar'), disabled: !has },
    { label: t('Только лист'), run: go('ui:toggleFocus'), disabled: !has },
    { label: t('Режим вызова…'), run: go('ui:openChallenge'), disabled: !has },
    { label: t('Режим «печатная машинка»'), run: go('ui:toggleTypewriter'), disabled: !has },
    { label: t('Фокус на абзаце'), run: go('ui:toggleParaFocus'), disabled: !has },
    { label: t('Скрытые символы'), run: go('ui:toggleMarks'), disabled: !has },
    { label: t('Звук и эмбиент…'), run: () => document.querySelector('#btnSound').click(), disabled: !has },
    { label: t('Фоновый эмбиент вкл / выкл'), run: go('ui:toggleAmbient'), disabled: !has },
    ...(hw.connected() ? [{ label: t('Звуки клавиш вкл / выкл'), run: go('ui:toggleSound'), disabled: !has }] : []),
    { label: t('Текст и оформление…'), run: go('ui:openSettings'), disabled: !has },
    { label: t('Темы и бумага…'), run: go('ui:openThemes') },
    { sep: true },
    { head: t('Правка') },
    { label: t('Цель по словам…'), run: () => {
      const q = (x) => document.querySelector(x);
      if (q('#goal').hidden && q('#barStats')) q('#barStats').click();
      setTimeout(() => { if (!q('#goal').hidden) q('#goalBtn').click(); }, 60);
    }, disabled: !has },
    { label: t('Стиль текста…'), run: go('ui:openStyle'), disabled: !has },
    { label: t('Привести типографику главы в порядок'), run: () => document.querySelector('#btnFixTypo').click(), disabled: !has },
    { label: t('При наборе…'), run: () => document.querySelector('#btnTyping').click(), disabled: !has },
    { label: t('Проверить текст главы…'), run: go('ui:openCheck'), disabled: !has },
    { label: t('Орфография при наборе вкл / выкл'), run: go('ui:toggleSpell') },
    { sep: true },
    { head: t('Язык интерфейса') },
    { label: 'Русский', run: () => be.emit('ui:setLang', 'ru') },
    { label: 'English', run: () => be.emit('ui:setLang', 'en') },
    { sep: true },
    { label: t('О программе «Кабинет»'), run: go('ui:openAbout') },
    { label: t('Проверить обновления…'), run: go('ui:checkUpdates') },
    { label: t('Где взять новые версии…'), run: () => host.openUrl(GITHUB) },
  ];
}

// ---------- горячие клавиши (как в меню на компьютере; Ctrl, а не ⌘) ----------
function wireShortcuts(be) {
  const map = {
    KeyN: ['ui:newProject'], KeyO: ['ui:openProject'], KeyE: ['ui:export', 'ui:exportChapter'], KeyF: ['ui:openSearch', 'ui:toggleFocus'],
    Comma: ['ui:openSettings'], Backslash: ['ui:toggleSidebar'], KeyT: [null, 'ui:toggleTypewriter'],
    Digit8: [null, 'ui:toggleMarks'], KeyM: [null, 'ui:toggleSound'], KeyA: [null, 'ui:toggleAmbient'],
    KeyL: [null, 'ui:openCheck'], KeyW: [null, 'ui:closeProject'],
  };
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const entry = map[e.code];
    const ch = entry && entry[e.shiftKey ? 1 : 0];
    if (!ch) return;
    e.preventDefault();
    e.stopPropagation();
    be.emit(ch);
  }, true);
}

// Правая кнопка мыши (планшет с мышью): то же контекстное меню, что и на компьютере. Долгое нажатие пальцем не трогаем:
// там работает системное меню выделения.
function wireContextMenu(be) {
  let lastType = 'touch';
  window.addEventListener('pointerdown', (e) => { lastType = e.pointerType; }, true);
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented || (e.pointerType || lastType) !== 'mouse') return;
    const sel = String(window.getSelection() || '');
    const a = document.activeElement;
    const editable = !!(e.target.closest && e.target.closest('.ProseMirror[contenteditable="true"], textarea, input'));
    if (!editable && !sel) return;
    e.preventDefault();
    const isEditable = editable || !!(a && a.isContentEditable);
    // В Chromium эти флаги даёт сам браузер; в WebView их нет, и без них все пункты, кроме «Выделить всё», серые.
    const editFlags = { canCut: isEditable && !!sel, canCopy: !!sel, canPaste: isEditable, canSelectAll: isEditable };
    be.emit('ui:contextMenu', { x: e.clientX, y: e.clientY, misspelledWord: '', suggestions: [], selectionText: sel.slice(0, 2000), isEditable, editFlags });
  });
}

async function openConflictsMenu(be) {
  if (typeof window !== 'undefined' && window.kabinetMobile && typeof window.kabinetMobile.openConflicts === 'function') {
    await window.kabinetMobile.openConflicts();
    return;
  }
  const files = await be.call('conflicts:list');
  if (!files || !files.length) {
    toast(i18n.t('В папке «Конфликты» пока пусто.'));
    return;
  }
  const pick = await chooseBox({
    title: i18n.t('Конфликты синхронизации'),
    message: i18n.t('Выберите сохранённую версию, чтобы добавить её в проект отдельной главой или сохранить файлом.'),
    options: files.map((f) => ({ label: f, value: f })),
    cancel: i18n.t('Отмена'),
  });
  if (!pick) return;
  const res = await be.call('conflicts:restore', pick);
  if (res && res.project) {
    if (window.kabinetMobile && window.kabinetMobile.enterProject) {
      window.kabinetMobile.enterProject(res.project);
    }
    toast(i18n.t('Версия добавлена отдельной главой в конец проекта.'));
  }
}

function showFatal(err) {
  const d = document.createElement('div');
  d.style.cssText = 'padding:24px;font:16px/1.5 sans-serif;color:#b00020;white-space:pre-wrap';
  d.textContent = i18n.t('Не удалось запустить Кабинет.\n\n{0}', (err && err.stack) || String(err));
  document.body.replaceChildren(d);
}

(async () => {
  try {
    const store = createIdbStore();
    let persistent = true;
    let loadErr = null;
    try {
      if (native && typeof fs.setBlobStore === 'function') fs.setBlobStore(createNativeBlobStore());
      fs.setStore(store);
      await fs.loadAll();
    } catch (e) {
      loadErr = e;
      persistent = false;
      fs.setStore(null);
      console.error('storage unavailable:', e);
    }
    if (persistent && host.mediaStore) {
      try { await migrateAppMedia(host.mediaStore); } catch (e) { console.error('media migration:', e); }
    }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch { /* не критично */ }

    // Имя устройства храним и в хранилище приложения, чтобы сброс localStorage WebView
    // не превращал свой собственный kabinet.lock в «чужое устройство».
    try {
      const appDir = '/Кабинет/_app';
      const devFile = `${appDir}/device.json`;
      fs.mkdirSync(appDir, { recursive: true });
      let savedDevice = null;
      try {
        const raw = JSON.parse(fs.readFileSync(devFile, 'utf8'));
        if (raw && typeof raw.device === 'string' && raw.device.trim()) savedDevice = raw.device.trim();
      } catch { /* файла ещё нет */ }
      if (savedDevice) {
        host.device = savedDevice;
        try { localStorage.setItem('kabinet.mobile.device', savedDevice); } catch { /* не критично */ }
      } else {
        fs.writeFileSync(devFile, JSON.stringify({ device: host.device }), 'utf8');
        await fs.flush();
      }
    } catch { /* хранилище недоступно */ }

    // Восстанавливаем список облачных подключений из ФС приложения, если localStorage WebView сбросился.
    try {
      const davFile = '/Кабинет/_app/kv/dav-accounts.json';
      const lsRaw = localStorage.getItem('kabinet.dav');
      if ((!lsRaw || lsRaw === '{}') && fs.existsSync(davFile)) {
        const savedDav = fs.readFileSync(davFile, 'utf8');
        if (savedDav && savedDav.trim().startsWith('{')) localStorage.setItem('kabinet.dav', savedDav);
      } else if (lsRaw && lsRaw !== '{}' && !fs.existsSync(davFile)) {
        fs.mkdirSync('/Кабинет/_app/kv', { recursive: true });
        fs.writeFileSync(davFile, lsRaw, 'utf8');
        await fs.flush();
      }
    } catch { /* хранилище недоступно */ }

    const hw = createHw();
    const be = createBackend(host, {
      session: {
        get: (k) => { try { return sessionStorage.getItem(`kabinet.mobile.${k}`) || null; } catch { return null; } },
        set: (k, v) => { try { if (v) sessionStorage.setItem(`kabinet.mobile.${k}`, v); else sessionStorage.removeItem(`kabinet.mobile.${k}`); } catch { /* не критично */ } },
      },
    });
    host.notify = (message) => toast(message);
    host.popupMenu = () => { menuBox(i18n.t('Кабинет'), buildMenu(be, hw)); };
    window.kabinet = Object.assign({}, be.api, { hw });
    window.kabinetBackend = be;

    // Точка состояния синхронизации: серая — всё выгружено, мигает — идёт обмен, красная — ошибка, жёлтая — был конфликт.
    const dot = document.createElement('button');
    dot.id = 'syncDot';
    dot.type = 'button';
    dot.hidden = true;
    document.body.append(dot);
    const paintDot = () => {
      const st = be.folderStatus();
      dot.hidden = !st.linked || !be.hasProject();
      if (dot.hidden) return;
      const state = st.error ? 'err' : st.busy ? 'busy' : st.conflict ? 'conflict' : 'ok';
      dot.className = state;
      const text = {
        err: `${i18n.t('Ошибка папки: {0}', st.error)} ${i18n.t('Попробуем снова сами. Нажмите, чтобы повторить сейчас.')}`,
        busy: i18n.t('Идёт синхронизация…'),
        conflict: i18n.t('Был конфликт: чужая версия лежит в папке «Конфликты». Нажмите, чтобы синхронизировать.'),
        ok: i18n.t('Синхронизировано'),
      }[state];
      dot.setAttribute('aria-label', text);
      dot.dataset.text = text;
    };
    setInterval(paintDot, 1500);
    dot.addEventListener('click', async () => {
      const st = be.folderStatus();
      if (st.conflict && be.hasProject()) {
        try { await openConflictsMenu(be); } catch (e) { toast(String((e && e.message) || e)); }
        paintDot();
        return;
      }
      toast(dot.dataset.text || '');
      try {
        await (window.kabinetMobile && window.kabinetMobile.syncNow ? window.kabinetMobile.syncNow() : be.call('folder:syncNow'));
      } catch (e) { toast(String((e && e.message) || e)); }
      paintDot();
    });

    // Вернулись в приложение или появилась сеть: не ждём очередного обхода, обмениваемся сразу.
    window.addEventListener('online', () => be.syncSoon());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) be.syncSoon(); });

    wireShortcuts(be);
    wireContextMenu(be);

    // Открытый проект мог быть связан с обычной папкой: возобновляем синхронизацию.
    if (be.folderStatus().available) be.resume().catch((e) => console.error('folder resume:', e));

    // Всё, что ещё не записано, уходит на диск и в облако при любом уходе из приложения.
    // Вызовы идут строго по очереди, а финальный fs.flush() фиксирует обновлённый folder-state-*.json.
    let saveChain = Promise.resolve();
    const save = ({ pauseLock = false } = {}) => {
      const run = async () => {
        if (typeof window.kabinetFlushAll === 'function') {
          try { await window.kabinetFlushAll(); } catch { /* сохранится позже */ }
        }
        try { await fs.flush(); } catch { /* сохранится позже */ }
        try { await be.flushFolder(); } catch { /* папка не подключена */ }
        if (pauseLock) {
          try { await be.pauseFolderLock(); } catch { /* папка не подключена */ }
        }
        try { await fs.flush(); } catch { /* сохранится позже */ }
      };
      saveChain = saveChain.then(run, run);
      return saveChain;
    };
    window.addEventListener('pagehide', () => { save({ pauseLock: true }); });
    window.addEventListener('beforeunload', () => { fs.flush(); save({ pauseLock: true }); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { save({ pauseLock: true }); be.autoBackup(); } else be.resumeFolderLock();
    });
    setInterval(() => be.autoBackup(), 20 * 60 * 1000);

    if (native) {
      App.addListener('pause', () => { save({ pauseLock: true }); });
      App.addListener('resume', () => { be.resumeFolderLock(); be.syncSoon(); });
      App.addListener('backButton', () => {
        const handled = window.kabinetMobile && window.kabinetMobile.back();
        if (!handled) App.minimizeApp();
      });
    }

    const s = document.createElement('script');
    s.src = 'dist/app.js';
    s.onerror = () => showFatal(new Error('Не загрузился dist/app.js'));
    document.body.append(s);
    if (!persistent) {
      const reason = loadErr ? String((loadErr && loadErr.message) || loadErr) : '';
      setTimeout(() => toast(reason
        ? i18n.t('Хранилище недоступно ({0}): проекты не сохранятся после закрытия. Сохраните ZIP.', reason)
        : i18n.t('Хранилище недоступно: проекты не сохранятся после закрытия. Сохраните ZIP.')), 800);
    }
  } catch (err) {
    showFatal(err);
  }
})();
