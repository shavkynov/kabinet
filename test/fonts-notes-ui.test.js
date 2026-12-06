'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'renderer', 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
const fontsJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '22-fonts.js'), 'utf8');
const lookJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '21-look.js'), 'utf8');
const numJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '23-numeric.js'), 'utf8');
const notesJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '16-notes.js'), 'utf8');
const listsJs = fs.readFileSync(path.join(ROOT, 'renderer', 'lists.js'), 'utf8');
const cardsJs = fs.readFileSync(path.join(ROOT, 'renderer', 'cards.js'), 'utf8');
const boardJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '09-board.js'), 'utf8');
const dialogsJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '17-dialogs.js'), 'utf8');
const commentsJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app', '34-comments.js'), 'utf8');

test('шрифты на Android: чистое ASCII-имя для FontFace, отдельные Android-гарнитуры и change-обработчик', () => {
  assert.match(fontsJs, /KabinetCustom_\$\{\+\+idx\}/);
  assert.ok(!fontsJs.includes('new FontFace(`Кабинет:'), 'имя семейства для FontFace не должно содержать двоеточие');
  assert.ok(fontsJs.includes('toFontArrayBuffer'));
  assert.ok(fontsJs.includes('isAndroidUi()'));
  assert.ok(lookJs.includes('robotoLight'));
  assert.ok(lookJs.includes('robotoMedium'));
  assert.ok(lookJs.includes('condensed'));
  assert.ok(numJs.includes("addEventListener('change'"));
  assert.match(html, /font-src 'self' data:/);
});

test('высота цифры 1 в №1: подмена минускульных цифр Georgia и lining-nums', () => {
  assert.match(css, /@font-face\s*\{[\s\S]*font-family:\s*"KabinetGeorgiaDigits"[\s\S]*unicode-range:\s*U\+0030-0039,\s*U\+2116/);
  assert.ok(css.includes('font-variant-numeric: lining-nums;'));
  assert.match(css, /\.cf textarea\s*\{[^}]*font-variant-numeric:\s*lining-nums;/);
});

test('отдельные настройки шрифта заметок и редактор заметок editorNote', () => {
  assert.ok(lookJs.includes("noteFont: 'same'"));
  assert.ok(lookJs.includes('noteSize: 15'));
  assert.ok(lookJs.includes('noteLine: 1.55'));
  assert.ok(lookJs.includes('noteFontStack'));
  assert.ok(css.includes('--font-note'));
  assert.ok(css.includes('--note-size'));
  assert.ok(css.includes('--note-line'));
  assert.ok(notesJs.includes('initNoteEditor'));
  assert.ok(notesJs.includes('#noteFmtBar'));
  assert.ok(notesJs.includes('#btnNoteFont'));
  assert.ok(!html.includes('noteEmpty') && !notesJs.includes('noteEmpty'));
  assert.ok(css.includes('[data-sec="notetext"]:not(.has-note) { display: none; }'));
  assert.match(html, /id="noteStyleBox"[\s\S]*id="noteFmtBar"[\s\S]*id="quickNoteFont"/);
});

test('двойной клик для редактирования: списки, заголовок заметки, проект, стикеры, поля и комментарии', () => {
  assert.ok(dialogsJs.includes('function startInlineEdit'));
  assert.ok(dialogsJs.includes('function bindDoubleActivate'));
  assert.ok(listsJs.includes('snapshotActiveRename'));
  assert.ok(listsJs.includes('restoreActiveRename'));
  assert.ok(listsJs.includes('e.detail >= 2'));
  assert.ok(notesJs.includes("bindDoubleActivate(titleEl"));
  assert.ok(boardJs.includes("bindDoubleActivate(projBtn"));
  assert.ok(boardJs.includes("bindDoubleActivate(title"));
  assert.ok(boardJs.includes("bindDoubleActivate(syn"));
  assert.ok(cardsJs.includes('startFieldRename'));
  assert.ok(commentsJs.includes("commentAction(c.id, 'edit')"));
});
