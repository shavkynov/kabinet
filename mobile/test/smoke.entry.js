// Запускается в Node через esbuild (build-smoke.js): модули проекта работают поверх виртуальной ФС.
const assert = require('assert');
const fs = require('fs');
const { createBackend } = require('../backend');

const sent = [];
const host = {
  version: 'test', platform: 'android',
  confirm: async () => 0,
  choose: async ({ options }) => options[0].value,
  pickFiles: async () => [],
  deliver: async (f) => { sent.push(f); },
  openUrl: () => {},
  zip: (entries) => Buffer.from(JSON.stringify(entries.map((e) => e.path))),
};

(async () => {
  const mem = new Map();
  fs.setStore({
    loadAll: async () => [...mem.values()],
    apply: async (puts, dels) => { for (const r of puts) mem.set(r.p, r); for (const p of dels) mem.delete(p); },
  }, { delay: 1 });
  const be = createBackend(host);
  const api = be.api;

  let proj = await api.createProject('Мой роман', 'novel');
  assert.equal(proj.name, 'Мой роман');
  const id = proj.chapters[0].id;
  await api.writeChapter(id, 'Анна пришла домой. Анна улыбнулась.\n\n— Привет, — сказала она.');
  assert.match(await api.readChapter(id), /Анна пришла/);
  const added = await api.addChapter(id);
  assert.equal(added.project.chapters.length, 2);

  const card = await api.addItem('character', null);
  assert.ok(card);
  host.pickFiles = async () => [{ name: 'My Serif.ttf', data: new Uint8Array([0, 1, 2, 3]) }];
  assert.deepEqual(await api.addFonts(), ['My Serif.ttf']);
  const listedFonts = await api.listFonts();
  assert.equal(listedFonts.length, 1);
  assert.equal(listedFonts[0].family, 'My Serif');
  assert.ok(listedFonts[0].data instanceof Uint8Array);
  await api.removeFont('My Serif.ttf');
  assert.deepEqual(await api.listFonts(), []);
  await api.addNoteGroup('Идеи');
  const n1 = await api.addItem('note', null, 'Идеи');
  assert.equal(n1.project.notes[0].group, 'Идеи');
  await api.renameNoteGroup('Идеи', 'Сюжет');
  const nAfter = await api.setItemGroup('note', n1.id, null);
  assert.equal(nAfter.notes[0].group, null);
  await api.deleteNoteGroup('Сюжет');
  const hits = await api.searchProject('Анна');
  assert.ok(JSON.stringify(hits).includes('Анна'));
  const dry = await api.replaceProject('Анна', 'Мария', true);
  assert.ok(dry);
  await api.replaceProject('Анна', 'Мария', false);
  assert.match(await api.readChapter(id), /Мария пришла/);

  for (const fmt of ['docx', 'rtf', 'md', 'txt', 'html']) {
    host.choose = async () => fmt;
    const name = await api.exportProject({});
    assert.equal(name, `Мой роман.${fmt}`);
  }
  assert.equal(sent.length, 5);
  assert.ok(sent[0].data.length > 200, 'docx не пустой');
  assert.equal(String(Buffer.from(sent[0].data.slice(0, 2))), 'PK');

  host.choose = async () => 'docx';
  const chName = await api.exportChapter(id, {});
  assert.equal(chName, 'Глава 1.docx');
  assert.equal(sent.length, 6);
  assert.equal(String(Buffer.from(sent[5].data.slice(0, 2))), 'PK');

  assert.ok(await api.backupNow() !== undefined);
  const copies = be.listCopies();
  assert.ok(copies.length >= 1, 'копия есть в списке');
  const restored = be.restoreCopy(copies[0]);
  assert.match(restored, /копия/);
  assert.equal(be.flushFolder() instanceof Promise, true);
  assert.equal(be.folderStatus().busy, false);
  const zipName = await api.openBackupFolder();
  assert.equal(zipName, 'Мой роман.zip');

  await api.setDayWords('2026-10-30', 120);
  const sum = await api.statsSummary('2026-10-30', 120);
  assert.ok(sum);
  const board = await api.projectBoard();
  assert.ok(board);

  // импорт глав
  host.pickFiles = async () => [{ name: 'a.txt', data: new Uint8Array(Buffer.from('Глава 1\n\nТекст первый.\n\nГлава 2\n\nТекст второй.')) }];
  const imp = await api.importFiles();
  assert.ok(imp.ids.length >= 1);

  // корзина
  const cur = await api.currentProject();
  const last = cur.chapters[cur.chapters.length - 1];
  await api.deleteChapter(last.id);
  assert.ok(await api.currentProject());

  // запись на «диск» и загрузка в чистую ФС
  await fs.flush();
  const before = [...fs._files.keys()].sort();
  fs.reset();
  assert.equal(fs._files.size, 0);
  fs.setStore({ loadAll: async () => [...mem.values()], apply: async () => {} });
  await fs.loadAll();
  assert.deepEqual([...fs._files.keys()].sort(), before);
  const be2 = createBackend(host);
  const list = await be2.api.listRecents();
  assert.equal(list.length, 2); // проект и восстановленная из копии версия
  const reopened = await be2.api.openRecent(list.find((r) => r.name === 'Мой роман').path);
  assert.equal(reopened.name, 'Мой роман');

  // синхронизация с обычной папкой: два устройства работают в одной папке
  const nodes = new Map(); // файлы «внешней папки»: путь → байты
  const folders = new Set(); // пустые папки: SAF их тоже показывает
  const rel = (p) => String(p).split('/').filter(Boolean).join('/');
  const URI = 'content://fake/tree';
  // Папка на каждый uri: у разных проектов могут быть разные папки, и подставной адаптер
  // обязан это учитывать, иначе тест не заметит, что проект пишет в чужую папку.
  const stores = new Map([[URI, { nodes, folders }]]);
  const storeOf = (uri) => {
    if (!stores.has(uri)) stores.set(uri, { nodes: new Map(), folders: new Set() });
    return stores.get(uri);
  };
  host.folder = {
    choose: async () => ({ uri: URI, name: 'Яндекс.Диск' }),
    forget: async () => {},
    adapter: (uri) => {
      const s = storeOf(uri || URI);
      return {
        async list(p) {
          const base = rel(p);
          const out = new Map();
          const add = (key) => {
            if (base && !key.startsWith(`${base}/`)) return;
            const rest = base ? key.slice(base.length + 1) : key;
            const name = rest.split('/')[0];
            if (name && !out.get(name)) out.set(name, rest.includes('/'));
          };
          for (const key of s.nodes.keys()) add(key);
          for (const key of s.folders) add(key);
          return [...out].map(([name, dir]) => ({ name, dir }));
        },
        async read(p) { const v = s.nodes.get(rel(p)); return v ? new Uint8Array(v) : null; },
        async write(p, data) { s.nodes.set(rel(p), new Uint8Array(data)); },
        async remove(p) { s.nodes.delete(rel(p)); },
        async mkdir(p) { if (rel(p)) s.folders.add(rel(p)); },
      };
    },
  };
  let failRead = false;
  let failWriteUri = null;
  const baseAdapter = host.folder.adapter;
  host.folder.adapter = (uri) => {
    const inner = baseAdapter(uri);
    return {
      ...inner,
      async read(p) { if (failRead) throw new Error('Нет связи с Яндекс Диском.'); return inner.read(p); },
      async write(p, d) { if (uri === failWriteUri) throw new Error('Сбой первой выгрузки'); return inner.write(p, d); },
    };
  };
  await be2.call('folder:choose'); // папка пуста → проект выгружается целиком
  assert.ok(nodes.has('project.json'), 'project.json ушёл в папку');
  assert.equal(be2.folderStatus().linked, true);
  assert.ok(be2.folderStatus().lastSync > 0, 'после первой выгрузки lastSync обновлён');
  const chapterRel = [...nodes.keys()].find((k) => k.startsWith('Главы/'));
  assert.ok(chapterRel, 'глава ушла в папку');

  // ошибка сети при flushFolder сохраняет очередь и статус ошибки, а после возврата сети доставляет правку
  const chapterIdPre = chapterRel.slice('Главы/'.length, -3);
  failRead = true;
  await be2.api.writeChapter(chapterIdPre, 'Правка перед фоном.\n');
  await be2.flushFolder();
  assert.match(be2.folderStatus().error, /Нет связи/);
  assert.notEqual(Buffer.from(nodes.get(chapterRel)).toString('utf8'), 'Правка перед фоном.\n');
  failRead = false;
  await be2.flushFolder();
  assert.equal(be2.folderStatus().error, '');
  assert.equal(Buffer.from(nodes.get(chapterRel)).toString('utf8'), 'Правка перед фоном.\n');

  // смена проекта через createProject выгружает накопленные правки и снимает kabinet.lock
  await be2.api.writeChapter(chapterIdPre, 'Правка перед сменой.\n');
  const tmpSwitched = await be2.api.createProject('Промежуточный', 'novel');
  assert.equal(tmpSwitched.name, 'Промежуточный');
  assert.equal(Buffer.from(nodes.get(chapterRel)).toString('utf8'), 'Правка перед сменой.\n', 'смена проекта выгрузила правку');
  assert.ok(!nodes.has('kabinet.lock'), 'смена проекта сняла kabinet.lock');
  await be2.api.openRecent((await be2.api.listRecents()).find((r) => r.name === 'Мой роман').path);

  // сбой первой выгрузки в folder:choose фиксирует ошибку в folderStatus()
  const URI_FAIL = 'content://fake/fail-init';
  host.folder.choose = async () => ({ uri: URI_FAIL, name: 'Облако-сбой' });
  failWriteUri = URI_FAIL;
  const failProj = await be2.api.createProject('Сбой выгрузки', 'novel');
  await assert.rejects(() => be2.call('folder:choose'), /Сбой первой выгрузки/);
  assert.match(be2.folderStatus().error, /Сбой первой выгрузки/);
  await be2.api.closeProject();
  host.folder.choose = async () => ({ uri: URI, name: 'Яндекс.Диск' });
  failWriteUri = null;
  host.folder.adapter = baseAdapter;
  await be2.api.openRecent((await be2.api.listRecents()).find((r) => r.name === 'Мой роман').path);
  assert.ok(failProj);

  // правка с другого устройства приходит в открытые списки
  const incoming = [];
  be2.api.onExternalChange((files) => incoming.push(...files));
  nodes.set(chapterRel, new Uint8Array(Buffer.from('Правка с компьютера.\n')));
  await be2.call('folder:syncNow');
  assert.ok(incoming.includes(chapterRel), 'о пришедшей правке сообщено интерфейсу');
  const chapterId = chapterRel.slice('Главы/'.length, -3);
  assert.equal(await be2.api.readChapter(chapterId), 'Правка с компьютера.\n');

  // спорная правка: своя остаётся, чужая уходит в «Конфликты», и на телефоне её можно вернуть главой
  await be2.api.writeChapter(chapterId, 'Своя правка.\n');
  nodes.set(chapterRel, new Uint8Array(Buffer.from('Чужая правка.\n')));
  await be2.call('folder:syncNow');
  assert.match(await be2.api.readChapter(chapterId), /Своя правка/);
  assert.ok([...nodes.keys()].some((k) => k.startsWith('Конфликты/')), 'чужая версия видна и в папке');
  const conflictsList = await be2.call('conflicts:list');
  assert.ok(conflictsList.length >= 1, 'список конфликтов доступен на телефоне');
  const restoredConflict = await be2.call('conflicts:restore', conflictsList[0]);
  assert.equal(restoredConflict.kind, 'chapter');
  assert.match(await be2.api.readChapter(restoredConflict.id), /Чужая правка/);

  // обрыв связи: ошибка видна, правка не теряется, после возвращения сети синхронизация восстанавливается сама
  let offline = true;
  const realAdapter = host.folder.adapter;
  host.folder.adapter = (uri) => {
    const inner = realAdapter(uri);
    return new Proxy(inner, { get: (o, k) => (typeof o[k] === 'function' ? (...args) => (offline ? Promise.reject(new Error('Нет связи с Яндекс Диском.')) : o[k](...args)) : o[k]) });
  };
  await be2.api.closeProject(); // пересоздаём связь уже с «плохой» сетью: сначала откроем проект заново
  assert.equal(be2.folderStatus().linked, false);
  offline = false;
  const reopened2 = await be2.api.openRecent((await be2.api.listRecents()).find((r) => r.name === 'Мой роман').path);
  assert.ok(reopened2);
  await be2.resume();
  assert.equal(be2.folderStatus().linked, true);
  await be2.api.writeChapter(chapterId, 'Правка без связи.\n');
  offline = true;
  await be2.call('folder:syncNow');
  assert.match(be2.folderStatus().error, /Нет связи/);
  assert.ok((await be2.api.listRecents()).find((r) => r.name === 'Мой роман').sync.error, 'ошибка видна на стартовой странице');
  offline = false;
  be2.syncSoon();
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal(be2.folderStatus().error, '');
  assert.match(Buffer.from(nodes.get(chapterRel)).toString(), /Правка без связи/);
  assert.ok((await be2.api.listRecents()).find((r) => r.name === 'Мой роман').sync.lastSync > 0, 'время синхронизации видно на стартовой странице');

  await be2.api.closeProject();
  assert.equal(be2.folderStatus().linked, false);
  assert.ok(!nodes.has('kabinet.lock'), 'замок снят');

  // Второй проект — своя папка. Плагин помнит последнюю выбранную папку, поэтому адаптер
  // обязан работать с папкой именно этого проекта, иначе второй проект уедет в первую папку.
  const URI2 = 'content://fake/tree2';
  const nodes2 = storeOf(URI2).nodes;
  host.folder.choose = async () => ({ uri: URI2, name: 'Google Drive' });
  const second = await be2.api.createProject('Второй роман', 'novel');
  await be2.call('folder:choose');
  assert.ok(nodes2.has('project.json'), 'второй проект лёг в свою папку');
  assert.match(Buffer.from(nodes2.get('project.json')).toString('utf8'), /Второй роман/);
  assert.match(Buffer.from(nodes.get('project.json')).toString('utf8'), /Мой роман/, 'в первой папке остался первый проект');
  assert.equal(be2.folderStatus().uri, URI2);
  await be2.api.closeProject();

  // «Заменить папку»: в папке уже лежит чужой проект, выбираем замену — чужие главы не должны
  // попасть в открытый проект, а их версии сохраняются в «Конфликты».
  const URI3 = 'content://fake/tree3';
  const store3 = storeOf(URI3);
  store3.nodes.set('project.json', new Uint8Array(Buffer.from('{"name":"Чужой роман","chapters":[]}')));
  store3.nodes.set('Главы/чужой1.md', new Uint8Array(Buffer.from('Чужой текст.')));
  const third = await be2.api.createProject('Третий роман', 'novel');
  const thirdId = third.chapters[0].id;
  await be2.api.writeChapter(thirdId, 'Свой текст.\n');
  host.folder.choose = async () => ({ uri: URI3, name: 'Облако' });
  host.confirm = async () => 1; // «Заменить папку»
  await be2.call('folder:choose');
  await new Promise((r) => setTimeout(r, 30)); // вычитка из папки идёт следом за выбором
  const after = await be2.api.currentProject();
  assert.equal(after.name, 'Третий роман');
  assert.ok(!after.chapters.some((c) => c.id === 'чужой1'), 'чужие главы не влились');
  assert.equal(await be2.api.readChapter(thirdId), 'Свой текст.\n');
  assert.match(Buffer.from(store3.nodes.get('project.json')).toString('utf8'), /Третий роман/);
  assert.ok([...store3.nodes.keys()].some((k) => k.startsWith('Конфликты/')), 'чужой текст сохранён в «Конфликты»');
  const stray = [...fs._files.keys()].filter((k) => k.endsWith('чужой1.md'));
  assert.deepEqual(stray, [], 'чужие файлы глав не появились в проекте');
  host.confirm = async () => 0;
  await be2.api.closeProject();

  // kv:get / kv:set хранят личные данные в /Кабинет/_app/kv/ и проверяют имя ключа
  assert.equal(await be2.api.kvGet('streak'), null);
  assert.equal(await be2.api.kvSet('streak', '{"goal":1200}'), true);
  assert.equal(await be2.api.kvGet('streak'), '{"goal":1200}');
  await assert.rejects(() => be2.api.kvSet('../evil', '{}'), /Недопустимое имя/);

  // resume() проверяет чужой kabinet.lock ДО записи своего и при «Отмене» не затирает его
  const URI4 = 'content://fake/tree4';
  const store4 = storeOf(URI4);
  const foreignLock = JSON.stringify({ device: 'MacBook Pro', time: Date.now() });
  store4.nodes.set('project.json', new Uint8Array(Buffer.from('{"name":"С чужим замком","chapters":[]}')));
  store4.nodes.set('kabinet.lock', new Uint8Array(Buffer.from(foreignLock)));
  const fourth = await be2.api.createProject('С чужим замком', 'novel');
  host.folder.choose = async () => ({ uri: URI4, name: 'Облако 4' });
  host.confirm = async () => 0; // «Соединить»
  await be2.call('folder:choose');
  store4.nodes.set('kabinet.lock', new Uint8Array(Buffer.from(foreignLock)));
  let askedLock = false;
  host.confirm = async (opts) => {
    askedLock = true;
    assert.match(opts.message, /MacBook Pro/);
    assert.equal(Buffer.from(store4.nodes.get('kabinet.lock')).toString('utf8'), foreignLock, 'чужой замок ещё не перезаписан до ответа пользователя');
    return 1; // «Отмена»
  };
  await be2.resume();
  assert.equal(askedLock, true, 'resume должен спросить про чужой замок');
  assert.equal(Buffer.from(store4.nodes.get('kabinet.lock')).toString('utf8'), foreignLock, 'после Отмены чужой замок не тронут');
  assert.equal(be2.hasProject(), false, 'после Отмены проект не остаётся открытым');
  assert.ok(fourth && fourth.name === 'С чужим замком');
  host.confirm = async () => 0;

  // Stage 3: mediaStore (шрифты/звуки вне memfs) и blobStore (картинки проекта вне IndexedDB и выгружаются при закрытии)
  const mediaMap = new Map();
  host.mediaStore = {
    async list(relDir) {
      const pre = `${relDir.replace(/\/+$/, '')}/`;
      return [...mediaMap.keys()].filter((k) => k.startsWith(pre) && !k.slice(pre.length).includes('/')).map((k) => k.slice(pre.length)).sort();
    },
    async read(relPath) { const v = mediaMap.get(relPath); return v ? new Uint8Array(v) : null; },
    async write(relPath, bytes) { mediaMap.set(relPath, new Uint8Array(bytes)); },
    async remove(relPath) { mediaMap.delete(relPath); },
  };
  const blobsMap = new Map();
  fs.setStore({
    loadAll: async () => [...mem.values()],
    apply: async (puts, dels) => { for (const r of puts) mem.set(r.p, r); for (const p of dels) mem.delete(p); },
  }, { delay: 1 });
  fs.setBlobStore({
    async read(p) { const v = blobsMap.get(p); return v ? new Uint8Array(v) : null; },
    async write(p, bytes) { blobsMap.set(p, new Uint8Array(bytes)); },
    async remove(p) { blobsMap.delete(p); },
  });
  host.pickFiles = async () => [{ name: 'External.ttf', data: new Uint8Array([9, 8, 7]) }];
  assert.deepEqual(await be2.api.addFonts(), ['External.ttf']);
  assert.ok(mediaMap.has('fonts/External.ttf'), 'шрифт сохранён в mediaStore');
  assert.ok(![...fs._files.keys()].some((k) => k.endsWith('External.ttf')), 'шрифт не лежит в memfs');
  const extFonts = await be2.api.listFonts();
  assert.equal(extFonts.length, 1);
  await be2.api.removeFont('External.ttf');
  assert.equal(mediaMap.has('fonts/External.ttf'), false);

  const imgProj = await be2.api.createProject('С картинкой', 'novel');
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  host.pickFiles = async () => [{ name: 'pic.png', data: pngBytes }];
  const imgName = await be2.api.pickImage();
  assert.ok(imgName && imgName.endsWith('.png'));
  await fs.flush();
  const imgPath = [...fs._files.keys()].find((k) => k.endsWith(`/${imgName}`));
  assert.ok(imgPath && blobsMap.has(imgPath), 'картинка записана в blobStore');
  assert.equal(mem.get(imgPath).ext, true, 'в IndexedDB лежит только stub без data');
  await be2.api.closeProject();
  assert.equal(fs._files.get(imgPath).data, null, 'после закрытия проекта буфер картинки выгружен из RAM');
  const recentsAfterImg = await be2.api.listRecents();
  await be2.api.openRecent(recentsAfterImg.find((r) => r.name === 'С картинкой').path);
  const readBackImg = await be2.api.readImage(imgName);
  assert.ok(readBackImg && readBackImg.length > 0, 'при повторном открытии картинка подгрузилась из blobStore');
  await be2.api.closeProject();
  fs.setBlobStore(null);
  host.mediaStore = null;

  // каждый вызов call('канал') в api телефона имеет обработчик, а каждый api.метод(), который зовёт окно, в api есть
  const channels = [...BACKEND_SRC.matchAll(/call\('([a-zA-Z:]+)'/g)].map((m) => m[1]);
  const missing = channels.filter((c) => !be2.handlers[c]);
  assert.deepEqual(missing, [], `нет обработчиков: ${missing}`);
  const apiNames = [...new Set([...RENDERER_SRC.matchAll(/\bapi\.([A-Za-z]+)\(/g)].map((m) => m[1]))];
  const lack = apiNames.filter((n) => !(n in be2.api));
  assert.deepEqual(lack, [], `нет в api: ${lack}`);
  console.log('OK: каналов', channels.length, ', методов', apiNames.length, ', файлов в ФС', before.length);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
