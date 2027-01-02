'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
test('numbering preference defaults off, loads booleans, ignores invalid values', () => {
  for (const value of [undefined, false, true, 'true', 1]) {
    const context = { LANG: 'ru', DEFAULT_FILLERS: { ru: [] }, cleanFillerList: (v) => v, AN_CATS: [], AMBIENTS: {}, isEngine: () => false, isStart: () => false, isTheme: () => false, localStorage: { getItem: () => JSON.stringify({ exportNumbers: value }) } };
    vm.runInNewContext(read('renderer/app/21-look.js') + '\nresult = loadSettings().exportNumbers;', context);
    assert.equal(context.result, value === true);
  }
});
test('numbering checkbox, binding and renderer export option are connected', () => {
  assert.equal((read('renderer/index.html').match(/id="setExportNumbers"/g) || []).length, 1);
  assert.match(read('renderer/app/25-sound.js'), /bindSetting\('#setExportNumbers', 'exportNumbers', \(el\) => el.checked\)/);
  const parts = fs.readdirSync(path.join(__dirname, '../renderer/app')).filter((p) => p.endsWith('.js')).map((p) => read('renderer/app/' + p)).join('\n');
  assert.match(parts, /api\.exportProject\(\{ indent: settings\.para === 'indent', chapterNumbers: settings\.exportNumbers === true \}\)/);
});
for (const backend of ['mobile/backend.js']) {
  test(`${backend}: every export format receives the explicit numbering option`, async () => {
    const text = read(backend);
    const start = text.indexOf("handle('project:export',");
    const end = text.indexOf("handle('project:import',", start);
    assert.ok(start >= 0 && end > start);
    const block = text.slice(start, end);
    for (const enabled of [false, true]) {
      for (const format of ['docx', 'rtf', 'md', 'txt', 'html']) {
        let run;
        const calls = [];
        const context = {
          handle: (_channel, fn) => { run = fn; }, requireDir: () => '/test/Book', path,
          t: (s) => s, win: null, TextEncoder, Uint8Array,
          app: { getPath: () => '/test' }, i18n: { getLang: () => 'ru' },
          exportTarget: { defaultPath: () => '/test/Book.' + format, remember() {}, filters: () => [] },
          dialog: { showSaveDialog: async () => ({ filePath: '/test/Book.' + format }), showErrorBox() {} },
          fs: { writeFileSync() {}, unlinkSync() {} }, shell: { showItemInFolder() {} },
          crypto: { randomBytes: () => Buffer.from('123456') },
          BrowserWindow: class { constructor() { this.webContents = { printToPDF: async () => Buffer.from('pdf') }; } async loadFile() {} destroy() {} },
          exporter: { buildExport: (...args) => { calls.push(args); return 'document'; } },
          EXPORT_FORMATS: [{ value: format, label: format, mime: 'test' }],
          host: { choose: async () => format, deliver: async () => {} }, console,
        };
        vm.runInNewContext(block, context);
        await run({ chapterNumbers: enabled });
        assert.equal(calls.length, 1);
        assert.equal(calls[0][3].chapterNumbers, enabled, backend + ':' + format);
      }
    }
  });
}

test('buildChapterExport exports a single chapter cleanly across all formats', () => {
  const os = require('node:os');
  const { buildChapterExport } = require('../src/export');
  const importer = require('../src/import');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kabinet-ch-exp-'));
  try {
    fs.mkdirSync(path.join(tmp, 'Главы'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'project.json'), JSON.stringify({
      app: 'kabinet', version: 1, name: 'Книга целиком',
      chapters: [{ id: 'ch1111', title: 'Первая' }, { id: 'ch2222', title: 'Вторая' }],
      characters: [], places: [], items: [], notes: [], trash: [],
    }));
    fs.writeFileSync(path.join(tmp, 'Главы', 'ch1111.md'), 'Текст первой главы.\n');
    fs.writeFileSync(path.join(tmp, 'Главы', 'ch2222.md'), 'Абзац **жирный** и *курсив*.\n\n* * *\n\nФинал второй главы.\n');

    const docxBuf = buildChapterExport(tmp, 'ch2222', 'docx', 'ru', {});
    assert.ok(Buffer.isBuffer(docxBuf) && docxBuf.slice(0, 2).toString() === 'PK');
    const entries = importer.readZip(docxBuf);
    const docXml = entries.get('word/document.xml').toString('utf8');
    assert.ok(docXml.includes('Вторая'), 'title present');
    assert.ok(!docXml.includes('Книга целиком'), 'book title omitted');
    assert.ok(!docXml.includes('w:val="Title"'), 'no Title paragraph');
    assert.ok(!docXml.includes('w:pageBreakBefore'), 'no leading page break');
    assert.ok(!docXml.includes('Текст первой главы'), 'chapter 1 omitted');
    const roundTrip = importer.docxToMarkdown(docxBuf);
    assert.match(roundTrip, /жирный/);
    assert.match(roundTrip, /курсив/);
    assert.match(roundTrip, /Финал второй главы/);

    const docxNum = buildChapterExport(tmp, 'ch2222', 'docx', 'ru', { chapterNumbers: true });
    const docNumXml = importer.readZip(docxNum).get('word/document.xml').toString('utf8');
    assert.ok(docNumXml.includes('2. Вторая'), 'chapter number applied');

    const rtf = buildChapterExport(tmp, 'ch2222', 'rtf', 'ru', {});
    assert.ok(!rtf.includes('\\pagebb'), 'rtf has no leading page break');
    assert.ok(!rtf.includes('\\u1055?\\u1077?\\u1088?\\u1074?\\u1072?\\u1103?'), 'rtf omits chapter 1');

    const md = buildChapterExport(tmp, 'ch2222', 'md', 'ru', {});
    assert.ok(md.startsWith('# Вторая\n\n') && !md.includes('Первая'));

    const txt = buildChapterExport(tmp, 'ch2222', 'txt', 'ru', { indent: true });
    assert.ok(txt.startsWith('Вторая\n\n') && !txt.includes('Первая'));

    const html = buildChapterExport(tmp, 'ch2222', 'html', 'ru', {});
    assert.ok(html.includes('<section class="chapter"><h2 class="title">Вторая</h2>'));
    assert.ok(!html.includes('<h1 class="book">'));

    assert.throws(() => buildChapterExport(tmp, 'missing', 'docx', 'ru', {}), /Глава не найдена в проекте\./);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
