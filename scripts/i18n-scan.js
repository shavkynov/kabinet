'use strict';

// Ищет русские строки в коде и разметке и показывает те, которых нет в словаре src/i18n-en.js.
// npm run i18n          показать недостающие
// npm run i18n -- --json  то же в виде JSON (для заполнения словаря)
// Из шаблонных строк `${...}` превращается в {0}, {1}: так их понимает словарь.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const CYR = /[А-Яа-яЁё]/;
// Технические имена (папки на диске, имена шрифтов, службы): не переводятся.
const IGNORE = new Set(['Корзина', 'Версии', 'Главы', 'Изображения', 'Картинки', 'Конфликты', 'общее описание', 'Мой диск', 'Яндекс.Диск', '"Кабинет:', 'Кабинет:', 'Кабинет: {0}',
  // имена файлов и путей, которые создаёт программа, и части путей для сравнения
  'Копии', 'Персонажи/', 'Места/', 'Главы/', 'Картинки/', 'Изображения/', '/яндекс.диск', '/Кабинет', '/Кабинет/_app', '/Кабинет/_app/kv', '/Кабинет/_app/kv/dav-accounts.json', '/Кабинет/_app/fonts', '/Кабинет/_app/sounds', '/Кабинет/{0}', 'облако {0}', 'без названия', '{0}/Проекты', '{0}/Копии', 'Обычный', '{0} {1} (с другого устройства){2}', '{0} {1} (было в папке){2}',
  '{0} {1} (было на этом устройстве){2}', '(с другого устройства) {0}{1}', 'Главы/{0}.md',
  // части имён копий в «Конфликтах» (суффиксы), не интерфейс
  'с другого устройства', 'было на этом устройстве', '(было на этом устройстве)', 'было в папке']);

/** Достаёт литералы строк из JS: [{text, tpl}] (комментарии и регулярные выражения пропускаются). */
function jsStrings(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  let prev = ''; // последний значимый символ, чтобы отличить деление от регулярки

  function skipRegex() { // i стоит на открывающем '/'
    i += 1;
    let cls = false;
    while (i < n && (src[i] !== '/' || cls) && src[i] !== '\n') {
      if (src[i] === '\\') i += 1;
      else if (src[i] === '[') cls = true;
      else if (src[i] === ']') cls = false;
      i += 1;
    }
    i += 1;
  }

  function readTemplate() { // i стоит после открывающей `
    let text = '';
    let k = 0;
    while (i < n) {
      const c = src[i];
      if (c === '\\') { text += src[i + 1] === 'n' ? '\n' : src[i + 1]; i += 2; continue; }
      if (c === '`') { i += 1; break; }
      if (c === '$' && src[i + 1] === '{') {
        i += 2;
        let depth = 1;
        const start = i;
        let p = ';';
        while (i < n && depth > 0) {
          const d = src[i];
          if (d === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i += 1; continue; }
          if (d === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); i = i < 0 ? n : i + 2; continue; }
          if (d === '/' && /[(,=:[!&|?{};]/.test(p || ';')) { skipRegex(); p = '/'; continue; }
          if (d === '{') { depth += 1; p = '{'; }
          else if (d === '}') { depth -= 1; p = '}'; }
          else if (d === '`') { i += 1; readTemplate(); p = '`'; continue; }
          else if (d === "'" || d === '"') { const q = d; i += 1; while (i < n && src[i] !== q) { if (src[i] === '\\') i += 1; i += 1; } p = q; }
          else if (!/\s/.test(d)) p = d;
          i += 1;
        }
        for (const inner of jsStrings(src.slice(start, i - 1))) out.push(inner); // строки внутри ${ ... }
        text += `{${k}}`;
        k += 1;
        continue;
      }
      text += c;
      i += 1;
    }
    out.push(text);
    return text;
  }

  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i += 1; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); i = i < 0 ? n : i + 2; continue; }
    if (c === "'" || c === '"') {
      const q = c;
      i += 1;
      let text = '';
      while (i < n && src[i] !== q && src[i] !== '\n') {
        if (src[i] === '\\') {
          const e = src[i + 1];
          text += e === 'n' ? '\n' : e === 't' ? '\t' : e;
          i += 2;
        } else { text += src[i]; i += 1; }
      }
      i += 1;
      out.push(text);
      prev = q;
      continue;
    }
    if (c === '`') { i += 1; readTemplate(); prev = '`'; continue; }
    if (c === '/' && /[(,=:[!&|?{};]/.test(prev || ';')) { skipRegex(); prev = '/'; continue; }
    if (!/\s/.test(c)) prev = c;
    i += 1;
  }
  return out;
}

function htmlStrings(src) {
  const out = [];
  const body = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
  for (const m of body.matchAll(/>([^<>]+)</g)) out.push(m[1]);
  for (const m of body.matchAll(/\b(?:title|placeholder|aria-label|label)="([^"]*)"/g)) out.push(m[1]);
  return out;
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();

function collect() {
  require('./concat').buildApp();
  const found = new Map(); // ключ -> файлы
  const add = (file, s) => {
    const k = file.endsWith('.html') ? norm(s) : s.trim();
    if (!k || !CYR.test(k) || IGNORE.has(k)) return;
    if (!found.has(k)) found.set(k, new Set());
    found.get(k).add(path.basename(file));
  };
  const files = [];
  const skipSrc = new Set(['i18n-en.js', 'sample-project.js', 'typo.js', 'morph.js', 'rhythm.js', 'adverbs-ru.js', 'editing.js', 'tense.js', 'import.js', 'terms.js', 'stem.js', 'declension.js', 'style.js']);
  function walkSrc(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'style-engine') walkSrc(p); // словари и внутренние инварианты
      } else if (ent.name.endsWith('.js') && !skipSrc.has(ent.name)) {
        files.push(p);
      }
    }
  }
  for (const f of fs.readdirSync(path.join(root, 'renderer'))) {
    const p = path.join(root, 'renderer', f);
    if (fs.statSync(p).isFile() && /\.(js|html)$/.test(f)) files.push(p);
  }
  walkSrc(path.join(root, 'src'));
  for (const f of ['backend.js', 'boot.js', 'dav.js', 'ui.js', 'saf.js', 'yandex-auth.js', 'modal-focus.js', 'wait-box.js']) {
    const p = path.join(root, 'mobile', f);
    if (fs.existsSync(p)) files.push(p);
  }
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const list = f.endsWith('.html') ? htmlStrings(src) : jsStrings(src);
    list.forEach((s) => add(f, s));
  }
  return found;
}

if (require.main === module) {
  const dict = require('../src/i18n-dictionary');
  const found = collect();
  const missing = [...found.keys()].filter((k) => dict[k] === undefined);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(Object.fromEntries(missing.map((k) => [k, ''])), null, 1));
  } else if (missing.length) {
    for (const k of missing) console.log(`${[...found.get(k)].join(',').padEnd(18)} ${JSON.stringify(k)}`);
    console.log(`\nНе переведено: ${missing.length} из ${found.size}`);
  } else {
    console.log(`Все строки переведены (${found.size}).`);
  }
  process.exitCode = missing.length && process.argv.includes('--strict') ? 1 : 0;
}

module.exports = { collect, jsStrings, htmlStrings };
