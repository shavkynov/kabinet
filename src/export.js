'use strict';

const { exportLines } = require('./export-spacing');

// Экспорт глав проекта одним файлом: Markdown, обычный текст, RTF, HTML (из него же печатается PDF).

const project = require('./project');
const { buildDocx } = require('./docx');
const { buildRtf } = require('./rtf');
const { t: tr } = require('./i18n');
const { INDENT } = require('./clip');
const { splitAlign, stripAlign } = require('./align');

// Порядковый номер нужен программе для учёта порядка глав. В готовый файл он попадает только по настройке
// «Нумеровать главы при экспорте» (opts.chapterNumbers); в режиме «Рассказы» номеров нет.
const chapterTitle = (title, i, numbered = false) => (numbered ? `${i + 1}. ${title}` : title);

const escapeHtml = (s) => s
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(text) {
  let t = escapeHtml(text);
  t = t.replace(/(?<!\\)\*\*([^*\n]+?)(?<!\\)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w\\])\*([^*\n]+?)(?<!\\)\*(?!\*)/g, '$1<em>$2</em>');
  t = t.replace(/(^|[^\w])_([^_\n]+?)_(?!\w)/g, '$1<em>$2</em>');
  // экранирование Markdown (редактор пишет \~ \[ \] \` \* \_ \\ …); &, <, > и " уже превращены в сущности
  return t.replace(/\\(&(?:amp|lt|gt|quot);|[!#$%'()*+,\-./:;=?@[\\\]^_`{|}~])/g, '$1');
}

/** Небольшой преобразователь Markdown редактора (абзацы, заголовки, цитаты, списки, разделитель). */
function mdToHtml(md) {
  const lines = exportLines(md);
  const out = [];
  let para = [];
  let list = null; // 'ul' | 'ol'
  let quote = [];

  const flushPara = () => {
    if (para.length) {
      const al = splitAlign(para);
      if (al) out.push(`<p class="${al.align}" style="text-align:${al.align === 'center' ? 'center' : 'right'};text-indent:0">${al.lines.map(inline).join('<br>')}</p>`);
      else out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    }
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) out.push(`<blockquote><p>${quote.map(inline).join('<br>')}</p></blockquote>`);
    quote = [];
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const line of lines) {
    if (line === null) { flushAll(); out.push('<p class="empty-line" style="margin:0;text-indent:0"><br></p>'); continue; }
    let m;
    if (/^\s*$/.test(line)) {
      flushAll();
    } else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      flushAll();
      out.push(`<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushAll();
      out.push('<hr>');
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      flushPara(); flushList();
      quote.push(m[1]);
    } else if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
      flushPara(); flushQuote();
      if (list !== 'ul') { flushList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara(); flushQuote();
      if (list !== 'ol') { flushList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else {
      flushList(); flushQuote();
      para.push(line.trim());
    }
  }
  flushAll();
  return out.join('\n');
}

/** Markdown без разметки: внутренние пустые строки сохраняются; края главы очищаются как прежде. */
function mdToText(md, o = {}) {
  let start = true; // строка начинает новый блок
  let skip = false; // предыдущий блок: заголовок или цитата, красной строки после них нет
  return stripAlign(String(md).replace(/\r\n?/g, '\n').split('\n')).map((line) => {
    if (/^\s*$/.test(line)) { start = true; return line; }
    const first = start;
    start = false;

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { skip = false; return '***'; }
    const heading = /^#{1,6}\s/.test(line);
    const quote = /^>/.test(line);
    const list = /^\s*[-*+]\s+/.test(line);
    let text = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '    ')
      .replace(/^\s*[-*+]\s+/, '— ')
      .replace(/(?<!\\)\*\*([^*\n]+?)(?<!\\)\*\*/g, '$1')
      .replace(/(^|[^*\w\\])\*([^*\n]+?)(?<!\\)\*(?!\*)/g, '$1$2')
      .replace(/(^|[^\w])_([^_\n]+?)_(?!\w)/g, '$1$2')
      .replace(/\\([!-\/:-@[-`{-~])/g, '$1'); // экранирование Markdown: \~ \[ \] \` и т.п.
    if (first && !heading && !quote && !list) {
      if (o.indent && !skip && /^\S/.test(text)) text = INDENT + text; // красная строка при режиме «Красная строка»
      skip = false;
    } else if (first) {
      skip = heading || quote;
    }
    return text;
  }).join('\n').replace(/^[ \t\n]+/, '').replace(/\s+$/, ''); // не trim(): он съел бы красную строку первого абзаца
}

const CSS = `
  @page { margin: 22mm 20mm; }
  body { font-family: Georgia, "Times New Roman", serif; font-size: 12pt; line-height: 1.55; color: #111; }
  h1.book { font-size: 26pt; text-align: center; margin: 30vh 0 0; page-break-after: always; }
  section.chapter { page-break-before: always; }
  section.chapter:first-of-type { page-break-before: auto; }
  h2.title { font-size: 18pt; margin: 0 0 1.2em; }
  body.stories h2.title { text-align: center; font-size: 20pt; margin: 2.5em 0 1.6em; }
  nav.toc { page-break-after: always; }
  nav.toc h2 { text-align: center; font-size: 18pt; margin: 0 0 1em; }
  nav.toc ol { list-style: none; padding: 0; line-height: 1.9; text-align: center; }
  p { margin: 0 0 .7em; text-align: justify; }
  blockquote { margin: 0 0 .7em 1.2em; padding-left: .8em; border-left: 2px solid #999; color: #444; }
  hr { border: none; text-align: center; margin: 1.2em 0; }
  hr::after { content: "* * *"; }
`;
const INDENT_CSS = `
  p { margin: 0; text-indent: 1.5em; }
  h2 + p, h3 + p, blockquote + p { text-indent: 0; }
`;

/**
 * Собирает документ из всех глав. format: 'md' | 'txt' | 'html' | 'rtf' | 'docx' (Buffer). PDF печатается из html.
 * Заголовок главы: название; с opts.chapterNumbers перед ним ставится номер по порядку.
 */
function buildExport(dir, format, lang, opts = {}) {
  const view = project.openProject(dir);
  const stories = view.mode === 'stories';
  // Рассказы: название без номера; в сборнике из двух и более рассказов после титула идёт «Содержание».
  const chapters = view.chapters.map((c, i) => ({
    title: stories ? c.title : chapterTitle(c.title, i, !!opts.chapterNumbers),
    text: project.readChapter(dir, c.id, { track: false }).trim(),
  }));
  const tocHeading = tr('Содержание');
  const toc = stories && chapters.length > 1 ? chapters.map((c) => c.title) : null;

  if (format === 'docx') {
    return buildDocx(view.name, chapters, { stories, lang, toc: toc ? { heading: tocHeading, items: toc } : null });
  }
  if (format === 'rtf') {
    return buildRtf(view.name, chapters, { stories, toc: toc ? { heading: tocHeading, items: toc } : null });
  }
  if (format === 'md') {
    const contents = toc ? `## ${tocHeading}\n\n${toc.map((x) => `- ${x}`).join('\n')}\n\n---\n\n` : '';
    return `# ${view.name}\n\n${contents}${chapters.map((c) => `## ${c.title}\n\n${c.text}`).join('\n\n---\n\n')}\n`.replace(/\u00a0/g, ' '); // для публикации: обычные пробелы
  }
  if (format === 'txt') {
    const contents = toc ? `${tocHeading}\n\n${toc.join('\n')}\n\n\n` : '';
    return `${view.name}\n\n\n${contents}${chapters.map((c) => `${c.title}\n\n${mdToText(c.text, { indent: !!opts.indent })}`).join('\n\n\n')}\n`.replace(/\u00a0/g, ' ');
  }
  if (format === 'html') {
    const body = chapters.map((c) => (
      `<section class="chapter"><h2 class="title">${escapeHtml(c.title)}</h2>\n${mdToHtml(c.text)}</section>`
    )).join('\n');
    const nav = toc
      ? `<nav class="toc"><h2>${escapeHtml(tocHeading)}</h2><ol>${toc.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ol></nav>\n`
      : '';
    return `<!doctype html>\n<html lang="${lang === 'en' ? 'en' : 'ru'}"><head><meta charset="utf-8"><title>${escapeHtml(view.name)}</title>` +
      `<style>${CSS}${opts.indent ? INDENT_CSS : ''}</style></head><body${stories ? ' class="stories"' : ''}>\n<h1 class="book">${escapeHtml(view.name)}</h1>\n${nav}${body}\n</body></html>\n`;
  }
  throw new Error('Неизвестный формат экспорта.');
}

/**
 * Собирает одну главу проекта отдельным документом (без титульной страницы книги и оглавления).
 */
function buildChapterExport(dir, chapterId, format, lang, opts = {}) {
  const view = project.openProject(dir);
  const stories = view.mode === 'stories';
  const idx = view.chapters.findIndex((c) => c.id === chapterId);
  if (idx < 0) throw new Error('Глава не найдена в проекте.');
  const entry = view.chapters[idx];
  const title = stories ? entry.title : chapterTitle(entry.title, idx, !!opts.chapterNumbers);
  const text = project.readChapter(dir, entry.id, { track: false }).trim();
  const chapters = [{ title, text }];

  if (format === 'docx') return buildDocx(title, chapters, { stories, lang, noTitlePage: true });
  if (format === 'rtf') return buildRtf(title, chapters, { stories, noTitlePage: true });
  if (format === 'md') return `# ${title}\n\n${text}\n`.replace(/\u00a0/g, ' ');
  if (format === 'txt') return `${title}\n\n${mdToText(text, { indent: !!opts.indent })}\n`.replace(/\u00a0/g, ' ');
  if (format === 'html') {
    const body = `<section class="chapter"><h2 class="title">${escapeHtml(title)}</h2>\n${mdToHtml(text)}</section>`;
    return `<!doctype html>\n<html lang="${lang === 'en' ? 'en' : 'ru'}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
      `<style>${CSS}${opts.indent ? INDENT_CSS : ''}</style></head><body${stories ? ' class="stories"' : ''}>\n${body}\n</body></html>\n`;
  }
  throw new Error('Неизвестный формат экспорта.');
}

module.exports = { buildExport, buildChapterExport, mdToHtml, mdToText, chapterTitle };
